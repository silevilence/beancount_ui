import { Fragment, useState, type ReactNode } from "react";
import { Icon } from "./shared";
import {
  calculations,
  fields,
  groups,
  type Activity,
  type Field,
  type Group,
  type ReportTurn,
  type Step,
  type ToolDetail,
} from "./types";

function elapsed(ms: number) {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return [
    minutes ? minutes + " 分钟" : "",
    seconds % 60 ? (seconds % 60) + " 秒" : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function heading({ busy, turn }: ProgressProps) {
  if (!turn) return busy ? "正在分析" : "执行记录";
  if (turn.elapsed_ms === undefined) return "分析完成";
  return turn.elapsed_ms < 1000
    ? "用时不到 1 秒"
    : "用时 " + elapsed(turn.elapsed_ms);
}

function toolTitle(label: string, detail: ToolDetail) {
  const args = detail.arguments;
  if (detail.name === "get_statistics") {
    const group = groups[args.group as Group];
    const account = args.account?.startsWith("Expenses")
      ? "支出"
      : args.account?.startsWith("Income")
        ? "收入"
        : "收支";
    if (group) return (args.month ? args.month + " · " : "") + group + account;
  }
  if (detail.name === "calculate") {
    const field =
      args.field === "net" &&
      String(detail.result.observation).startsWith("匹配净收支")
        ? "匹配净收支"
        : fields[(args.field || "expenses") as Field];
    const operation =
      args.operation === "share" ? "占比" : calculations[args.operation];
    if (field && operation) return "计算" + field + operation;
  }
  if (detail.name === "add_chart") {
    if (detail.result.added === "table") return "图表不适用，改用表格";
    const kind = { line: "折线图", pie: "饼图", bar: "柱状图" }[args.chart];
    if (kind) return "绘制" + kind;
  }
  return label;
}

function resultCount(result: ToolDetail["result"]) {
  if (Array.isArray(result.accounts)) return result.accounts.length + " 个科目";
  if (Array.isArray(result.rows))
    return (
      (result.sample_only || result.truncated ? "部分结果 · " : "") +
      result.rows.length +
      " 行"
    );
  if (Array.isArray(result.breakdown))
    return result.breakdown.length + " 项占比";
}

function Tool({ step, detail }: { step: Step; detail: ToolDetail }) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="ar-tool"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>
        <Icon name="terminal" />
        <span>{toolTitle(step.label, detail)}</span>
        {step.duration_ms !== undefined && (
          <small>
            {step.duration_ms < 1000
              ? (step.duration_ms || "<1") + " ms"
              : elapsed(step.duration_ms)}
          </small>
        )}
        <Icon name="right" />
      </summary>
      {open && (
        <div className="ar-tool-output">
          <div>
            <code>{detail.name}</code>
            <small>{resultCount(detail.result)}</small>
          </div>
          <pre tabIndex={0} aria-label="工具参数和返回结果">
            <b>调用参数</b>
            {"\n"}
            {JSON.stringify(detail.arguments, null, 2)}
            {"\n\n"}
            <b>返回结果（模型可见格式）</b>
            {"\n"}
            {JSON.stringify(detail.result, null, 2)}
          </pre>
        </div>
      )}
    </details>
  );
}

function stepText(step: Step, retried: boolean) {
  if (step.ok) return step.label === "直接回答" ? "已生成回答" : step.label;
  if (step.label !== "直接回答") return step.label + " · 未通过校验";
  return (step.reason || "初稿未通过核验") + (retried ? "，已请模型修正" : "");
}

interface ProgressProps {
  steps: Step[];
  busy?: boolean;
  turn?: ReportTurn;
  activity?: Activity;
}

function Timeline({ steps, activity = {}, busy, turn }: ProgressProps) {
  const items: ReactNode[] = [];
  for (let i = 0; i < steps.length;) {
    const step = steps[i];
    const detail = activity[i];
    if (!detail) {
      items.push(
        <div key={i} className={step.ok ? "ar-step" : "ar-step ar-failed"}>
          <Icon name={step.ok ? "check" : "warn"} />
          {stepText(step, i < steps.length - 1 || !!busy)}
        </div>,
      );
      i++;
      continue;
    }
    const start = i;
    const calls: ReactNode[] = [];
    // While running, a later response must not reparent an open tool.
    // Once complete, group adjacent calls between public messages.
    do {
      calls.push(<Tool key={i} step={steps[i]} detail={activity[i]} />);
      i++;
    } while (
      i < steps.length &&
      activity[i] &&
      !activity[i].message &&
      (turn || activity[i].batch === detail.batch)
    );
    items.push(
      <Fragment key={start}>
        {detail.message && <p>{detail.message}</p>}
        {calls.length === 1 ? (
          calls[0]
        ) : (
          <details className="ar-tool-group">
            <summary>
              <Icon name="db" />
              已调用 {calls.length} 次工具
              <Icon name="right" />
            </summary>
            <div>{calls}</div>
          </details>
        )}
      </Fragment>,
    );
  }
  return items;
}

export function Progress(props: ProgressProps) {
  const { steps, busy, turn } = props;
  if (!busy && !steps.length && turn?.elapsed_ms === undefined) return null;
  const compact =
    !!turn &&
    turn.elapsed_ms === undefined &&
    !turn.answer &&
    steps.length > 5 &&
    steps.every((step) => step.ok) &&
    !turn.empty;
  const overview: string[] = [];
  if (compact) {
    const kinds = Array.from(
      new Set(Object.values(turn.sources).map((d) => groups[d.spec.group])),
    );
    const charts = turn.blocks.filter((b) => "field" in b);
    const facts = turn.blocks.filter((b) => b.kind === "section");
    overview.push("整理" + kinds.join("、") + "数据");
    if (facts.length) overview.push("核对 " + facts.length + " 项计算结果");
    if (charts.length) overview.push("生成 " + charts.length + " 张图表");
    overview.push("汇总报告与数据来源");
  }

  return (
    <div className="ar-steps">
      <details open={!turn}>
        <summary>
          {heading(props)}
          {!!steps.length && <small>{steps.length} 个步骤</small>}
          <Icon name="right" />
        </summary>
        <div className="ar-process">
          <Timeline {...props} />
          {busy && (
            <div className="ar-step">
              <Icon name="dots" />
              等待模型响应…
            </div>
          )}
          {!steps.length && turn && <p>模型直接回答，未调用工具。</p>}
        </div>
      </details>
      {compact && (
        <ol className="ar-brief">
          {overview.map((label) => (
            <li key={label} className="ar-step">
              <Icon name="check" />
              {label}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
