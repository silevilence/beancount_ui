import { Fragment, useEffect, useRef, useState } from "react";
import { Notice, Segmented } from "../ui";
import { Icon } from "./shared";
import { PreviewDialog, Records, SettingsDialog } from "./Privacy";
import {
  guardName,
  duration,
  interval,
  modeName,
  groups,
  type ReportTurn,
  type Step,
  type Archive,
} from "./types";
import { ArchiveView, SaveDialog, HistoryDialog } from "./History";
import { useAnalysis } from "./useAnalysis";
import { DirectAnswer, ReportPaper, summary } from "./ReportPaper";
import "./analysis.css";

const prompts = [
  "哪些支出增长最快？有没有异常消费？",
  "月度收支和结余有什么变化？",
  "分析支出构成，给出节省开支的建议",
];
function Progress({
  steps,
  busy,
  finished,
  turn,
}: {
  steps: Step[];
  busy: boolean;
  finished: boolean;
  turn?: ReportTurn;
}) {
  const compact =
    !!turn &&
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
      <details open={!compact && !turn?.answer}>
        <summary>
          <Icon name="spark" />
          {busy ? "正在分析" : finished ? "分析完成" : "执行记录"}
          <small>{steps.length} 个步骤</small>
          <Icon name="down" />
        </summary>
        <ol>
          {steps.map((step, i) => (
            <li key={i}>
              <Icon name={step.ok ? "check" : "warn"} />
              {step.label}
              {!step.ok && " · 已拒绝"}
            </li>
          ))}
          {busy && (
            <li>
              <Icon name="dots" />
              等待模型响应…
            </li>
          )}
        </ol>
      </details>
      {compact && (
        <ol className="ar-brief">
          {overview.map((label) => (
            <li key={label}>
              <Icon name="check" />
              {label}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
export default function AnalysisPage({
  onModel,
  revision,
}: {
  onModel?: () => void;
  revision: string;
}) {
  const [mode, setMode] = useState("chat");
  const [dialog, setDialog] = useState<
    "settings" | "requests" | "save" | "history"
  >();
  const [archive, setArchive] = useState<Archive>();
  const state = useAnalysis((direct) => setMode(direct ? "chat" : "report"));
  const {
    options,
    scope,
    busy,
    question,
    preview,
    report,
    steps,
    requests,
    error,
    notice,
  } = state;
  const input = useRef<HTMLTextAreaElement>(null);
  const header = useRef<HTMLDivElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  const ready = !!options?.model.configured && !!scope?.currency;
  const running = busy === "running";
  const submit = ready && !busy && !!question.trim();
  const finished = !!report && !state.partial;
  const chatOnly = !!report && report.turns.every((t) => t.answer);
  const direct = !!report?.turns.at(-1)?.answer;
  const suggestions = finished
    ? [
        scope?.mode === "deep"
          ? "餐饮增长主要来自哪些商家？"
          : "哪些分类对支出增长贡献最大？",
        direct ? "把这些结果整理成报告" : "根据上面的发现，给我一些具体建议",
      ]
    : prompts;
  useEffect(() => {
    const head = header.current;
    if (options && head && head.parentElement!.clientWidth <= 800)
      head.scrollIntoView?.({ block: "start" });
  }, [options, mode, archive]);
  useEffect(() => {
    const el = thread.current;
    if (!el) return;
    const answer =
      direct &&
      !state.sent &&
      !notice &&
      !error &&
      el.querySelector<HTMLElement>(".ar-answer:last-of-type");
    el.scrollTop = answer
      ? el.scrollTop +
        answer.getBoundingClientRect().top -
        el.getBoundingClientRect().top -
        16
      : el.scrollHeight;
  }, [steps, notice, error, report, state.sent, direct]);
  useEffect(() => {
    const el = paper.current;
    if (!el || !report || direct) return;
    const last = el.querySelector<HTMLElement>(".ar-turn:last-of-type");
    el.scrollTop =
      report.turns.filter((turn) => !turn.answer).length > 1 && last
        ? el.scrollTop +
          last.getBoundingClientRect().top -
          el.getBoundingClientRect().top -
          16
        : 0;
  }, [report, direct]);
  const edit = () => setDialog("settings");
  const close = () => setDialog(undefined);
  function fill(value: string) {
    state.setQuestion(value);
    setMode("chat");
    input.current?.focus();
  }
  function start() {
    setArchive(undefined);
    state.reset();
    if (!options) void state.load();
    setMode("chat");
    input.current?.focus();
  }

  return (
    <section className="ai-report" aria-label="AI 分析工作区">
      <div ref={header} className="ar-head">
        <h1>
          <Icon name="spark" />
          AI 分析
        </h1>
        <div className="ar-spacer" />
        <button
          className="ar-quiet"
          disabled={!!busy}
          onClick={() => setDialog("history")}
          aria-label="历史报告"
        >
          <Icon name="history" />
          历史报告
        </button>
        <button disabled={!!busy} onClick={start}>
          <Icon name="plus" />
          新分析
        </button>
      </div>
      {dialog === "history" && (
        <HistoryDialog
          close={close}
          open={(entry) => {
            setArchive(entry);
            close();
          }}
          removed={(id) => {
            if (archive?.id === id) setArchive(undefined);
            state.forget(id);
          }}
        />
      )}
      {archive ? (
        <ArchiveView
          key={archive.id}
          entry={archive}
          revision={revision}
          back={() => setArchive(undefined)}
          again={() => {
            setArchive(undefined);
            setMode("chat");
            void state.restart(archive.report.turns[0].question);
          }}
        />
      ) : !options || !scope ? (
        error ? (
          <Notice
            tone="error"
            action={
              <button className="ghost" onClick={state.load}>
                重试
              </button>
            }
          >
            {error}
          </Notice>
        ) : (
          <p role="status">正在读取账本范围…</p>
        )
      ) : (
        <>
          {!chatOnly && (
            <div className="ar-mobile">
              <Segmented
                label="分析工作区"
                options={[
                  { value: "chat", label: "分析对话" },
                  { value: "report", label: "分析报告" },
                ]}
                value={mode}
                onChange={setMode}
              />
            </div>
          )}
          <div
            className={chatOnly ? "ar-workspace ar-chat-only" : "ar-workspace"}
            data-view={mode}
          >
            <aside className="ar-assistant">
              <div className="ar-row">
                <h2>
                  <Icon name="spark" />
                  分析助手
                </h2>
                {chatOnly && (
                  <button
                    className="ar-quiet ar-save-chat"
                    disabled={!!busy || !!state.saved}
                    onClick={() => setDialog("save")}
                  >
                    <Icon name={state.saved ? "check" : "save"} />
                    {state.saved ? "已保存" : "保存对话"}
                  </button>
                )}
                <button
                  disabled={!!busy}
                  className="ar-quiet"
                  title="分析设置"
                  aria-label="分析设置"
                  onClick={edit}
                >
                  <Icon name="sliders" />
                </button>
              </div>
              <button
                disabled={!!busy}
                className="ar-range ar-quiet"
                onClick={edit}
              >
                <Icon name="calendar" />
                {interval(scope)}
                <Icon name="down" />
              </button>
              <div
                className="ar-thread"
                ref={thread}
                role="log"
                tabIndex={0}
                aria-label="对话记录"
              >
                {!ready ? (
                  <Notice tone="warn">
                    {!options.model.configured
                      ? "请先配置支持工具调用的查询模型。"
                      : "账本暂无可用收支币种。"}
                    {onModel && !options.model.configured && (
                      <button className="ghost" onClick={onModel}>
                        配置查询模型
                      </button>
                    )}
                  </Notice>
                ) : (
                  !report &&
                  !running &&
                  !steps.length &&
                  !notice && (
                    <div className="ar-intro">
                      <h3>想了解什么？</h3>
                      <p>
                        可以直接问问题、要建议，或让助手生成图表和报告。发送前可以检查模型可见的数据。
                      </p>
                    </div>
                  )
                )}
                {((!report && options.stale) || (chatOnly && report.stale)) && (
                  <Notice tone="warn">账本有错误，将使用上次有效快照。</Notice>
                )}
                {chatOnly && revision && report.revision !== revision && (
                  <Notice tone="warn">账本已更新，对话仍使用原快照。</Notice>
                )}
                {finished &&
                  report.turns.map((turn, i) => (
                    <Fragment key={i}>
                      <div className="ar-bubble">{turn.question}</div>
                      {!!turn.steps.length && (
                        <Progress
                          steps={turn.steps}
                          busy={false}
                          finished
                          turn={turn}
                        />
                      )}
                      {turn.answer ? (
                        <DirectAnswer turn={turn} />
                      ) : (
                        <p>{summary(turn)}</p>
                      )}
                    </Fragment>
                  ))}
                {finished && !chatOnly && (
                  <button
                    className="ar-quiet ar-link"
                    onClick={() => setMode("report")}
                  >
                    <Icon name="file" />
                    查看报告
                  </button>
                )}
                {state.sent && (
                  <>
                    <div className="ar-bubble">{state.sent}</div>
                    <Progress steps={steps} busy={running} finished={false} />
                  </>
                )}
                {notice && <Notice>{notice}</Notice>}
                {error && <Notice tone="error">{error}</Notice>}
                {error && onModel && (
                  <button className="ghost small" onClick={onModel}>
                    检查模型设置
                  </button>
                )}
                {!!requests.length && (
                  <button
                    className="ar-quiet ar-link"
                    onClick={() => setDialog("requests")}
                  >
                    <Icon name="eye" />
                    模型可见记录
                  </button>
                )}
              </div>
              <div className="ar-compose">
                {!busy && ready && !state.clarifying && !question && (
                  <div className="ar-prompts">
                    {suggestions.map((p) => (
                      <button
                        className="ar-quiet"
                        key={p}
                        onClick={() => fill(p)}
                      >
                        {p}
                        <Icon name="arrow" />
                      </button>
                    ))}
                  </div>
                )}
                {running && preview ? (
                  <div className="ar-running" role="status">
                    <p>
                      工具调用 {steps.length} / {preview.limit} · 最长{" "}
                      {duration(preview.time_limit)}
                    </p>
                    <button className="ghost" onClick={() => state.stop()}>
                      <Icon name="stop" />
                      停止分析
                    </button>
                  </div>
                ) : (
                  <>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (submit) void state.prepare();
                      }}
                    >
                      <textarea
                        ref={input}
                        aria-label="分析问题"
                        disabled={!ready || !!busy}
                        value={question}
                        maxLength={1000}
                        onChange={(e) => state.setQuestion(e.target.value)}
                        onKeyDown={(e) => {
                          if (
                            e.key === "Enter" &&
                            !e.shiftKey &&
                            !e.nativeEvent.isComposing
                          ) {
                            e.preventDefault();
                            e.currentTarget.form?.requestSubmit();
                          }
                        }}
                        placeholder={
                          state.clarifying
                            ? "补充分析条件…"
                            : direct
                              ? "继续追问或生成报告…"
                              : finished
                                ? "继续追问这份报告…"
                                : "输入要分析的问题…"
                        }
                        rows={2}
                      />
                      <div className="ar-row">
                        <button
                          type="button"
                          className="ar-quiet"
                          disabled={!!busy}
                          onClick={edit}
                        >
                          {modeName(scope)}
                          <Icon name="down" />
                        </button>
                        <button
                          disabled={!submit}
                          aria-label="发送问题"
                          title="预览并发送"
                          className="ar-send"
                        >
                          <Icon name="up" />
                        </button>
                      </div>
                    </form>
                    <div className="ar-row ar-foot">
                      <button
                        disabled={!!busy}
                        className={
                          "ar-quiet " + (scope.protect ? "ar-green" : "ar-red")
                        }
                        onClick={edit}
                      >
                        <Icon name={scope.protect ? "shield" : "warn"} />
                        {guardName(scope)}
                      </button>
                      <button
                        disabled={!submit}
                        className="ar-quiet"
                        onClick={state.prepare}
                      >
                        {busy === "preview"
                          ? "准备中…"
                          : error || (notice && !state.clarifying)
                            ? "重试"
                            : "发送预览"}
                        <Icon name="right" />
                      </button>
                    </div>
                  </>
                )}
              </div>
            </aside>
            {!chatOnly && (
              <div
                className="ar-paper"
                ref={paper}
                tabIndex={0}
                aria-label="分析报告"
              >
                {state.partial && (
                  <Notice tone="warn">
                    分析未完成，仅显示已核实的部分结果。请重试后再追问或保存。
                  </Notice>
                )}
                {report ? (
                  <ReportPaper
                    report={report}
                    revision={revision}
                    actions={
                      finished && (
                        <button
                          disabled={!!busy || !!state.saved}
                          className="ghost"
                          onClick={() => setDialog("save")}
                        >
                          <Icon name={state.saved ? "check" : "save"} />
                          {state.saved ? "已保存" : "保存报告"}
                        </button>
                      )
                    }
                  />
                ) : (
                  <div className="ar-empty">
                    <div className="ar-illustration">
                      <Icon name={running ? "spark" : "chart"} />
                    </div>
                    <h2>{running ? "正在分析问题" : "从一个问题开始"}</h2>
                    <p>
                      {running
                        ? "基于同一份账本快照进行查询与计算。"
                        : "按月查看收支、对比分类，找出变化最大的开支。"}
                    </p>
                    {running && preview ? (
                      <progress max={preview.limit} value={steps.length} />
                    ) : (
                      <>
                        {ready && (
                          <button
                            className="ghost"
                            onClick={() => fill(prompts[0])}
                          >
                            试试支出分析
                            <Icon name="arrow" />
                          </button>
                        )}
                        {options.model.configured && (
                          <small>
                            {options.model.model} · {options.model.base_url}
                          </small>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
          {dialog === "settings" && (
            <SettingsDialog
              options={options}
              scope={scope}
              close={close}
              hasReport={!!report}
              apply={(next) => {
                close();
                state.reset(next);
                setMode("chat");
              }}
            />
          )}
          {preview && !running && (
            <PreviewDialog
              options={options}
              scope={scope}
              preview={preview}
              close={state.closePreview}
              confirm={state.confirm}
              adjust={() => {
                state.closePreview();
                edit();
              }}
            />
          )}
          {dialog === "requests" && (
            <Records options={options} requests={requests} close={close} />
          )}
          {dialog === "save" && report && (
            <SaveDialog report={report} save={state.save} close={close} />
          )}
        </>
      )}
    </section>
  );
}
