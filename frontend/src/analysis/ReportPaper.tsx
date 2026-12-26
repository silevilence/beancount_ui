import { useState, type ReactNode } from "react";
import { money } from "../format";
import { Notice } from "../ui";
import { Chart, Metrics, amount } from "./Charts";
import {
  analysisSummary,
  analysisTitle,
  LocalDetails,
} from "./LocalCalculation";
import { Dialog, Icon } from "./shared";
import { Progress } from "./Progress";
import {
  calculations,
  fields,
  halfYear,
  labelText,
  groups,
  guardName,
  interval,
  modeName,
  type Block,
  type Report,
  type Scope,
  type ReportTurn,
  type Finding,
  type Source,
  type Row,
} from "./types";
import "./paper.css";

const rules: Record<string, string> = {
  anomaly:
    "至少四个时段。偏离中位数超过三倍中位绝对偏差，且超过中位数绝对值的 30%，才标为待核对。",
  recurring: "至少连续三个自然月有非零记录。重复出现不代表自动扣款。",
  volatility: "总体标准差大于平均值绝对值的一半，标为波动较大。",
  contribution:
    "末月减去首月。以首月金额算增幅，以全部分组的总增量算贡献。分母非正时不计算比例。",
  mom: "最后一个月与上月对比，基期非正时不计算增幅。",
  yoy: "最后一个月与去年同月对比，需要范围内有可用的正基数。",
  trend: "比较相邻时段，并用首末时段确定总体变化方向。",
};
function conditions(data: Source) {
  return [
    data.spec.account,
    data.spec.merchant,
    data.spec.month,
    data.spec.condition,
  ]
    .filter(Boolean)
    .join(" · ");
}
function table(headings: string[], rows: ReactNode[][]) {
  return (
    <div
      className="ar-scroll ar-table-scroll"
      tabIndex={0}
      aria-label="核对数据"
    >
      <table>
        <thead>
          <tr>
            {headings.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((cell, j) => (
                <td key={j}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function DataTable({
  matched,
  rows,
  group,
}: {
  matched: boolean;
  rows: Row[];
  group: Source["spec"]["group"];
}) {
  if (!rows.length) return <p>所选范围没有匹配的收支。</p>;
  const detail = group === "transactions";
  const memo = detail && rows[0].posting_memo !== undefined;
  const note = detail && rows[0].narration !== undefined;
  return table(
    [
      detail ? "日期" : groups[group],
      ...(detail
        ? [
            "科目",
            "商家",
            ...(note ? ["摘要"] : []),
            ...(memo ? ["交易备注", "分录备注"] : []),
          ]
        : []),
      "收入",
      "支出",
      matched ? "匹配净收支" : "结余",
    ],
    rows.map((row) => [
      row.label || "未填写",
      ...(detail
        ? [
            row.account,
            row.merchant || "未填写",
            ...(note ? [row.narration] : []),
            ...(memo ? [row.transaction_memo, row.posting_memo] : []),
          ]
        : []),
      money(row.income),
      money(row.expenses),
      money(row.net),
    ]),
  );
}
const percentage = (s: string | null) => (s === null ? "—" : s + "%");
function monthName(day: string, scope: Scope) {
  const year =
    scope.start.slice(0, 4) === scope.end.slice(0, 4)
      ? ""
      : day.slice(0, 4) + " 年 ";
  return year + Number(day.slice(5, 7)) + " 月";
}
function ChangeTable({ finding, scope }: { finding: Finding; scope: Scope }) {
  const max = Math.max(
    1,
    ...finding.rows.map((r) => Math.abs(Number(r.difference))),
  );
  return table(
    [
      "分组",
      monthName(scope.start, scope),
      monthName(scope.end, scope),
      "增量",
      "增幅",
      "贡献",
    ],
    finding.rows.map((r) => [
      r.label || "未填写",
      money(r.first),
      money(r.last),
      <>
        <span className="ar-change">
          <i
            style={{
              background: Number(r.difference) < 0 ? "var(--green)" : "#6ecec8",
              width: (Math.abs(Number(r.difference)) / max) * 100 + "%",
            }}
          />
        </span>
        {Number(r.difference) > 0 ? "+" : ""}
        {money(r.difference)}
      </>,
      percentage(r.growth),
      percentage(r.contribution),
    ]),
  );
}

function measureName(f: Finding) {
  return f.matched_net ? "匹配净收支" : fields[f.field];
}
function description(f: Finding) {
  if (analysisTitle(f)) return analysisSummary(f);
  const subject = measureName(f) + calculations[f.operation];
  const value =
    f.value === null
      ? ""
      : f.unit === "%"
        ? percentage(f.value)
        : amount(f.value, f.unit);
  const labels = f.labels
    .slice(0, 5)
    .map((v) => v || "未填写")
    .join("、");
  if (f.top_amount != null && f.top_currency) {
    return [
      labels,
      measureName(f) + " " + amount(f.top_amount, f.top_currency),
      "占比 " + value,
      f.operation === "concentration" ? f.observation : "",
    ]
      .filter(Boolean)
      .join(" · ");
  }
  return [subject, value, f.observation, labels].filter(Boolean).join(" · ");
}
export function DirectAnswer({ turn }: { turn: ReportTurn }) {
  return (
    <div className="ar-answer">
      {turn.local_only ? (
        <Notice tone="warn">{turn.answer}</Notice>
      ) : (
        <>
          <small>
            <Icon name="spark" /> AI 解读 · 仅供参考
          </small>
          <p>{turn.answer}</p>
        </>
      )}
      {!!turn.facts?.length && (
        <div className="ar-facts">
          <small>本地计算</small>
          {turn.facts.map((fact, i) => {
            const title = analysisTitle(fact);
            const label = [
              title,
              fact.month,
              fact.account,
              fact.merchant,
              fact.condition,
              description(fact),
            ]
              .filter(Boolean)
              .join(" · ");
            return title ? (
              <section key={i} aria-label={title}>
                <p>{label}</p>
                <LocalDetails finding={fact} />
              </section>
            ) : (
              <p key={i}>{label}</p>
            );
          })}
        </div>
      )}
      {turn.warnings.map((w) => (
        <Notice key={w} tone="warn">
          {w}
        </Notice>
      ))}
    </div>
  );
}
function growthLeader(finding: Finding, group: Source["spec"]["group"]) {
  const names = finding.fastest_growth;
  if (!names?.length) return "";
  const row = finding.rows.find((r) => r.label === names[0]);
  if (!row?.growth) return "";
  const labels = names
    .slice(0, 3)
    .map((name) => labelText(group, name))
    .join("、");
  return (
    labels +
    (names.length > 3 ? "等" : "") +
    " 增幅最高，增长 " +
    percentage(row.growth) +
    "。"
  );
}
function insight(turn: ReportTurn, scope: Scope) {
  const details = turn.blocks.filter((b) => b.kind === "section");
  const change = details.find(
    (b) =>
      b.finding.operation === "contribution" &&
      b.finding.value !== null &&
      Number(b.finding.value) > 0 &&
      b.finding.rows[0]?.contribution !== null &&
      b.finding.rows.length,
  );
  const sentences: string[] = [];
  if (change) {
    const fact = change.finding,
      top = fact.rows[0],
      spec = turn.sources[change.dataset].spec;
    const item = labelText(spec.group, top.label);
    const target = [
      spec.account && !["Income", "Expenses"].includes(spec.account)
        ? labelText("account", spec.account)
        : "",
      spec.merchant,
    ]
      .filter(Boolean)
      .join(" · ");
    const measure = (target ? " " + target + " " : "") + measureName(fact);
    const comparison =
      monthName(scope.end, scope) +
      measure +
      "比 " +
      monthName(scope.start, scope);
    sentences.push(
      comparison +
        "增加 " +
        amount(fact.value!, fact.unit) +
        "，其中 " +
        item +
        " 占 " +
        percentage(top.contribution) +
        "。",
    );
  }
  const unusual = details.find(
    (b) =>
      b.finding.operation === "anomaly" &&
      b.finding.labels.length &&
      turn.sources[b.dataset].spec.group === "month",
  );
  if (unusual) {
    const data = turn.sources[unusual.dataset],
      fact = unusual.finding;
    const row = data.rows.find((r) => r.label === fact.labels[0]);
    if (row && !conditions(data))
      sentences.push(
        monthName(row.label, scope) +
          measureName(fact) +
          " " +
          amount(row[fact.field], scope.currency) +
          "，偏离中位数，建议核对。",
      );
  }
  return sentences.join("");
}
export function summary(turn: ReportTurn) {
  if (turn.empty) return "所选范围没有匹配的收支。";
  const changes = turn.blocks.find(
    (b) =>
      b.kind === "section" &&
      b.finding.operation === "contribution" &&
      b.finding.labels.length,
  );
  if (changes?.kind === "section") {
    const f = changes.finding,
      label = labelText(turn.sources[changes.dataset].spec.group, f.labels[0]);
    const focus = turn.blocks.find(
      (b) =>
        b.kind === "section" &&
        b.finding.operation === "anomaly" &&
        b.finding.labels.length,
    );
    const check =
      focus?.kind === "section"
        ? "建议核对 " +
          focus.finding.labels.slice(0, 3).join("、") +
          " 的" +
          measureName(focus.finding) +
          "。"
        : "";
    return label + " 的" + measureName(f) + "增量最大。" + check;
  }
  const section = turn.blocks.find((b) => b.kind === "section");
  return section?.kind === "section"
    ? description(section.finding)
    : "已按账本快照生成报告，可逐项核对查询结果。";
}
function labelFor(block: Block, data: Source) {
  const group = groups[data.spec.group];
  if (block.kind === "metric") return "收支汇总";
  if (block.kind === "section")
    return (
      analysisTitle(block.finding) ||
      measureName(block.finding) + calculations[block.finding.operation]
    );
  if (block.kind === "table") return group + "明细";
  const series =
    block.field === "both"
      ? "收支"
      : block.field === "net" && (data.spec.condition || data.spec.merchant)
        ? "匹配净收支"
        : fields[block.field];
  return block.kind === "pie"
    ? series + "构成"
    : group + series + (block.kind === "line" ? "趋势" : "对比");
}
function Panel({
  block,
  data,
  report,
}: {
  block: Block;
  data: Source;
  report: Report;
}) {
  const [show, setShow] = useState(false);
  const [detail, setDetail] = useState(false);
  const title = labelFor(block, data);
  const chart = "field" in block;
  const finding = block.kind === "section" ? block.finding : null;
  const unit = report.scope.currency;
  const filter = conditions(data);
  const simple =
    (filter === "Expenses" && "field" in block && block.field === "expenses") ||
    (filter === "Income" && "field" in block && block.field === "income");
  const source = (
    <button
      type="button"
      className="ar-quiet"
      aria-label="数据来源"
      title="数据来源"
      onClick={() => setDetail(true)}
    >
      <Icon name="db" />
    </button>
  );
  return (
    <section className={`ar-block ar-${block.kind}`} aria-label={title}>
      {block.kind === "metric" ? (
        <>
          <div className="ar-row">
            <small>{filter || "收支汇总"}</small>
            {source}
          </div>
          <Metrics data={data} currency={unit} />
        </>
      ) : block.kind === "section" ? (
        <>
          <div className="ar-fact">
            <Icon name="spark" />
            <div>
              <strong>
                {analysisTitle(block.finding) ||
                  (block.finding.operation === "contribution"
                    ? "增长排行"
                    : "关键发现")}
              </strong>{" "}
              {block.finding.operation === "contribution" &&
              block.finding.rows.length
                ? block.finding.observation
                : description(block.finding)}
              {filter && <small> · {filter}</small>}
            </div>
            {source}
          </div>
          <LocalDetails finding={block.finding} />
          {block.finding.rows.length > 0 && (
            <>
              {!!block.finding.fastest_growth?.length && (
                <p>{growthLeader(block.finding, data.spec.group)}</p>
              )}
              <ChangeTable finding={block.finding} scope={report.scope} />
            </>
          )}
          {block.advice && (
            <p className="ar-advice">
              <Icon name="rise" />
              {block.advice}
            </p>
          )}
        </>
      ) : (
        <>
          <div className="ar-row">
            <h3>{title}</h3>
            <div className="ar-spacer" />
            {chart && (
              <button
                type="button"
                className="ar-quiet"
                aria-pressed={show}
                aria-label={show ? "切换图表" : "切换表格"}
                title={show ? "切换图表" : "切换表格"}
                onClick={() => setShow(!show)}
              >
                <Icon name={show ? "chart" : "table"} />
              </button>
            )}
            {source}
          </div>
          {filter && !simple && <small>{filter}</small>}
          {chart && !show ? (
            <Chart data={data} block={block} unit={unit} />
          ) : (
            <DataTable
              matched={!!(data.spec.condition || data.spec.merchant)}
              rows={data.rows}
              group={data.spec.group}
            />
          )}
        </>
      )}
      {data.truncated && <p className="ar-red">仅前 1000 行，未计算合计。</p>}
      {detail && (
        <Dialog title="数据来源" close={() => setDetail(false)}>
          <h3>{title}</h3>
          <p>
            {interval(report.scope)} · {groups[data.spec.group]} {filter}
          </p>
          <p>
            快照 {report.revision.slice(0, 12)} ·
            收入取反，退款冲减支出。转账与还款本金不计入收支。
          </p>
          {finding && (
            <p>
              {rules[finding.operation] ||
                "按原币种计算，比例和平均值保留两位小数。"}
            </p>
          )}
          {data.query && <pre>{data.query}</pre>}
          <DataTable
            matched={!!(data.spec.condition || data.spec.merchant)}
            rows={data.rows}
            group={data.spec.group}
          />
          {data.details.length > 0 && (
            <details>
              <summary>
                核对来源流水{data.more_details ? "（仅前 100 条）" : ""}
              </summary>
              <DataTable
                matched={!!(data.spec.condition || data.spec.merchant)}
                rows={data.details}
                group="transactions"
              />
            </details>
          )}
          <small>使用生成时的本地数据，不会调用模型。</small>
        </Dialog>
      )}
    </section>
  );
}

function renderBlocks(turn: ReportTurn, report: Report) {
  const children: ReactNode[] = [];
  const lead = insight(turn, report.scope);
  const index = turn.blocks[0]?.kind === "metric" ? 1 : 0;
  const panel = (block: Block, index: number) => (
    <Panel
      key={index}
      block={block}
      data={turn.sources[block.dataset]}
      report={report}
    />
  );
  for (let i = 0; i < turn.blocks.length; i++) {
    const current = turn.blocks[i],
      next = turn.blocks[i + 1];
    if (i === index && lead)
      children.push(
        <aside key="lead" className="ar-lead" role="note" aria-label="关键发现">
          <Icon name="spark" />
          <strong>关键发现</strong>
          <span>{lead}</span>
        </aside>,
      );
    if (current.kind === "line" && next?.kind === "pie") {
      children.push(
        <div className="ar-pair" key={i}>
          {panel(current, i)}
          {panel(next, i + 1)}
        </div>,
      );
      i++;
    } else children.push(panel(current, i));
  }
  return children;
}
export function ReportPaper({
  report,
  revision,
  actions,
  includeAnswers = false,
}: {
  report: Report;
  revision: string;
  actions?: ReactNode;
  includeAnswers?: boolean;
}) {
  const recent = halfYear(report.today);
  const turns = includeAnswers
    ? report.turns
    : report.turns.filter((t) => !t.answer);
  return (
    <article className="ar-content">
      <header className="ar-row">
        <div>
          <h2>
            {turns.every((t) => t.answer)
              ? "分析对话"
              : recent.start === report.scope.start &&
                  recent.end === report.scope.end
                ? "近半年收支分析"
                : "收支分析报告"}
          </h2>
          <small>
            <Icon name="calendar" />
            {interval(report.scope)}
          </small>
        </div>
        {actions}
      </header>
      {report.stale && (
        <Notice tone="warn">生成时账本校验未通过，使用上次有效快照。</Notice>
      )}
      {revision && report.revision !== revision && (
        <Notice tone="warn">账本已更新，此报告仍使用生成时的数据。</Notice>
      )}
      {turns.map((turn, i) => (
        <section className="ar-turn" key={i}>
          {i > 0 && (
            <h3>
              追问 {i} · {turn.question}
            </h3>
          )}
          {includeAnswers && <Progress steps={turn.steps} turn={turn} />}
          {!turn.answer &&
            turn.warnings.map((w) => (
              <Notice key={w} tone="warn">
                {w}
              </Notice>
            ))}
          {turn.answer ? (
            <DirectAnswer turn={turn} />
          ) : turn.empty ? (
            <p>所选范围没有匹配的收支。</p>
          ) : (
            renderBlocks(turn, report)
          )}
        </section>
      ))}
      <footer>
        {modeName(report.scope)} · {guardName(report.scope)} · {report.today}{" "}
        快照 {report.revision.slice(0, 8)}
      </footer>
    </article>
  );
}
