import { useEffect, useRef, useState } from "react";
import { api, reasonOf } from "./api";
import { Empty, Notice } from "./ui";
import type { ReportStatus } from "./statisticsData";
import BqlEditor, { type BqlEditorHandle } from "./BqlEditor";
import BqlReference from "./BqlReference";
import { bqlExamples as examples } from "./bql";
import AiQuery, { type Previous } from "./AiQuery";
import { CopyButton } from "./QueryControls";
import { QueryChart, seriesFor } from "./QueryChart";
import "./bql.css";

interface QueryResult extends ReportStatus {
  columns: string[];
  rows: (string | null)[][];
  truncated: boolean;
  limit: number;
}
export default function AdvancedQuery({
  revision,
  crossDay,
  onModel,
}: {
  revision: string;
  crossDay?: boolean;
  onModel?: () => void;
}) {
  const [query, setQuery] = useState(
    crossDay
      ? "SELECT date, payee, narration, account, number, currency ORDER BY date DESC"
      : examples[0].query,
  );
  const [result, setResult] = useState<{
    data: QueryResult;
    query: string;
    elapsed: number;
  }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showReference, setShowReference] = useState(false);
  const editor = useRef<BqlEditorHandle>(null);
  const tooLong = query.length > 20000;
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const [history, setHistory] = useState<Previous[]>([]);
  const [generating, setGenerating] = useState(false);
  const [table, setTable] = useState(false);
  const [clarify, setClarify] = useState("");
  const [caption, setCaption] = useState("");
  const series =
    result && !result.data.truncated && result.data.rows.length
      ? seriesFor(result.data.columns, result.data.rows)
      : undefined;
  async function run(question?: string, version?: string) {
    if (busy || (!question && (!query.trim() || tooLong))) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    setResult(undefined);
    setClarify("");
    setCaption("");
    let statement = query;
    try {
      if (question) {
        setGenerating(true);
        const generated = await api<{ query?: string; clarification?: string }>(
          "/ai/generate",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ question, version }),
            signal: controller.signal,
          },
        );
        if (controller.signal.aborted) return;
        setGenerating(false);
        if (!generated.query) {
          setClarify(generated.clarification || "请补充查询条件");
          return;
        }
        statement = generated.query;
        setQuery(statement);
        setHistory((items) =>
          [{ question, query: statement }, ...items].slice(0, 20),
        );
        setCaption(question);
      }
      const started = performance.now();
      const data = await api<QueryResult>("/query", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: statement }),
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        setResult({
          data,
          query: statement,
          elapsed: Math.round(performance.now() - started),
        });
        setTable(false);
      }
    } catch (e) {
      if (!controller.signal.aborted) setError(reasonOf(e));
    } finally {
      if (!controller.signal.aborted) {
        setGenerating(false);
        setBusy(false);
      }
    }
  }
  return (
    <section className="panel advanced-query" aria-label="bean-query 高级查询">
      {onModel && (
        <AiQuery
          onModel={onModel}
          onAsk={(question, version) => void run(question, version)}
          caption={result ? caption : ""}
          history={history}
          busy={busy}
          generating={generating}
          onLoad={(item) => {
            setQuery(item.query);
            setError("");
            setClarify("");
          }}
        />
      )}
      {clarify && <Notice tone="warn">{clarify}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      <div className={series && !showReference ? "split-query" : ""}>
        <div className="query-editor-side" inert={generating}>
          <h2>bean-query 高级查询</h2>
          <p className="muted">
            查询当前账本。支持 SELECT、BALANCES、JOURNAL，只读执行；最多显示
            1000 行，超过 10 秒会停止。金额保留原始精度。
          </p>
          <p className="muted">
            载入示例后可修改，再点击运行。日期示例中的年份也可自行调整。
          </p>
          <div className="actions" aria-label="查询示例">
            {examples.map((example) => (
              <button
                className="ghost small"
                disabled={busy}
                key={example.label}
                onClick={() => setQuery(example.query)}
              >
                {example.label}
              </button>
            ))}
          </div>
          <div
            className={`bql-workspace${showReference ? " with-reference" : ""}`}
          >
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void run();
              }}
            >
              <div className="bql-toolbar">
                <strong>BQL 查询</strong>
                <CopyButton label="复制 BQL" value={query} key={query} />
                <div className="actions">
                  <button
                    type="button"
                    className="ghost small"
                    onClick={() => editor.current?.complete()}
                  >
                    显示补全
                  </button>
                  <button
                    type="button"
                    className="ghost small"
                    aria-expanded={showReference}
                    aria-controls="bql-reference"
                    onClick={() => setShowReference(!showReference)}
                  >
                    {showReference ? "收起手册" : "手册速查"}
                  </button>
                </div>
              </div>
              <BqlEditor
                ref={editor}
                value={query}
                onChange={setQuery}
                onRun={() => void run()}
              />
              <p id="bql-editor-help" className="muted bql-help">
                Ctrl / ⌘ + Enter 运行 · Ctrl + Space 补全 · ↑↓ 选择，Enter
                插入，Esc 关闭 · Tab 离开编辑器（片段内切换参数）
              </p>
              {tooLong && (
                <Notice tone="error">
                  查询超过 20,000 字符，请缩短后再运行（当前{" "}
                  {query.length.toLocaleString()} 字符）。
                </Notice>
              )}
              <button type="submit" disabled={busy || !query.trim() || tooLong}>
                {generating ? "生成中…" : busy ? "正在查询…" : "运行查询"}
              </button>
            </form>
            {showReference && (
              <BqlReference onInsert={(text) => editor.current?.insert(text)} />
            )}
          </div>
        </div>
        {result && (
          <div className="query-output">
            {caption && <h3>{caption}</h3>}
            {(result.data.stale ||
              (revision && revision !== result.data.revision)) && (
              <Notice tone="warn">
                账本已变化或校验失败；以下结果来自上一次有效快照，请修正账本后重新查询。
              </Notice>
            )}
            {result.query !== query && (
              <Notice tone="warn">
                查询文字已修改，以下仍为上次运行结果。
              </Notice>
            )}
            <div className="query-heading">
              <p>
                {result.data.rows.length} 行
                {result.data.truncated
                  ? ` · 仅显示前 ${result.data.limit} 行，请缩小查询范围`
                  : ""}
              </p>
              <small>只读查询 · {result.elapsed} ms</small>
            </div>
            {series && (
              <div className="actions">
                <button
                  className={table ? "ghost small" : "small"}
                  aria-pressed={!table}
                  onClick={() => setTable(false)}
                >
                  图表
                </button>
                <button
                  className={!table ? "ghost small" : "small"}
                  aria-pressed={table}
                  onClick={() => setTable(true)}
                >
                  表格
                </button>
              </div>
            )}
            {series && !table ? (
              Array.from(series.groups, ([unit, points]) => (
                <QueryChart
                  key={unit}
                  unit={unit}
                  points={points}
                  trend={series.trend}
                  monthly={series.monthly}
                />
              ))
            ) : !result.data.rows.length ? (
              <Empty>查询没有返回数据。</Empty>
            ) : (
              <div
                className="data-table-scroll"
                tabIndex={0}
                aria-label="高级查询结果，可横向滚动"
              >
                <table>
                  <thead>
                    <tr>
                      {result.data.columns.map((column, i) => (
                        <th key={i}>
                          {result.query.trim().toUpperCase() === "BALANCES" &&
                          ["account", "sum((position))"].includes(
                            column.toLowerCase(),
                          )
                            ? `${column.toLowerCase() === "account" ? "账户" : "余额"}（${column}）`
                            : column}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.data.rows.map((row, i) => (
                      <tr key={i}>
                        {row.map((cell, j) => (
                          <td key={j}>{cell ?? "—"}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {series && (
              <details className="query-help">
                <summary>这条语句查了什么？</summary>
                <p>
                  结果按{" "}
                  {series.dimensions
                    .map(
                      (k) =>
                        ({
                          year: "年",
                          month: "月",
                          date: "日期",
                          account: "科目",
                          payee: "商家",
                          narration: "摘要",
                        })[k] || k,
                    )
                    .join("、")}{" "}
                  和币种分组，不做汇率换算。图中只显示查询返回的分组，未返回的月份不补零。
                </p>
                <p>
                  请在 BQL 中核对 WHERE
                  筛选的科目和日期。修改语句后点「运行查询」只会重新查询账本。
                </p>
              </details>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
