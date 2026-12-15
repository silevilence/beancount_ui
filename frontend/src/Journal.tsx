import { useEffect, useRef, useState, type RefObject } from "react";
import type { Journal as JournalView, Transaction } from "./api";
import { copyRestriction } from "./HistoryFill";
import { grocyLabel } from "./orderStatus";
import {
  kindMark,
  kindTone,
  transactionSummary,
  money,
  type AmountLine,
} from "./format";

export interface Filters {
  payee: string;
  narration: string;
  account: string;
}

const FILTER_FIELDS: {
  key: keyof Filters;
  label: string;
  placeholder: string;
}[] = [
  { key: "payee", label: "商户", placeholder: "筛选商户" },
  { key: "narration", label: "摘要", placeholder: "搜索摘要" },
  { key: "account", label: "账户", placeholder: "搜索账户" },
];

function Amounts({ lines, tone }: { lines: AmountLine[]; tone?: string }) {
  if (lines.length === 0) return <strong className="amount empty">0.00</strong>;
  return (
    <div className={`amounts ${tone ?? ""}`}>
      {lines.map((line) => (
        <strong className="amount" key={line.currency}>
          {money(line.amount, line.currency)}
        </strong>
      ))}
    </div>
  );
}

function EntryRow({
  row,
  sync,
  canEdit,
  onCopy,
  onEdit,
  onDelete,
}: {
  row: Transaction;
  sync: string;
  canEdit: boolean;
  onCopy: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">(
    "idle",
  );
  const rawText = useRef<HTMLPreElement>(null);
  useEffect(() => {
    setCopyState("idle");
  }, [row.raw]);
  function selectRaw() {
    if (!rawText.current) return;
    const range = document.createRange();
    range.selectNodeContents(rawText.current);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }
  const tone = kindTone(row.kind);
  const summary = transactionSummary(row.kind, row.postings);
  const restriction = copyRestriction(row);
  async function copyRaw() {
    setCopyState("idle");
    try {
      await navigator.clipboard.writeText(row.raw);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  }
  return (
    <article className={`entry ${tone}`}>
      <span className={`entry-chip ${tone}`} title={row.kind}>
        {kindMark(row.kind)}
      </span>
      <div className="entry-main">
        <h3 className="entry-title">{row.payee || row.narration}</h3>
        <p className="entry-sub">
          {row.payee ? row.narration : ""}
          {row.tags.map((tag) => (
            <span className="tag" key={tag}>
              #{tag}
            </span>
          ))}
        </p>
        <table className="postings">
          <tbody>
            {row.postings.map((posting, index) => (
              <tr key={index}>
                <td>{posting.account}</td>
                <td className="posting-amount">
                  {money(posting.amount, posting.currency)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {row.related_order ? (
          <div className="entry-origin">
            <p>
              原购买：{row.related_order.payee} · {row.related_order.narration}
            </p>
            <p className="muted small">
              {row.related_order.date} ·{" "}
              {money(row.related_order.total, row.related_order.currency)}
            </p>
            {row.related_order.note && (
              <p className="order-note">{row.related_order.note}</p>
            )}
            <details className="raw">
              <summary>查看原始购买记录</summary>
              <span className="src">
                {row.related_order.file}:{row.related_order.line}
              </span>
              <pre>{row.related_order.raw}</pre>
            </details>
          </div>
        ) : row.metadata?.["order-ref"] ? (
          <p className="muted small" role="status">
            无法唯一定位原购买记录，请核对关联编号：{row.metadata["order-ref"]}
          </p>
        ) : null}
        <div className="entry-meta">
          <span className="src">
            {row.file}:{row.line}
          </span>

          {row.grocy_product_ids && (
            <span>{grocyLabel(row.grocy_product_ids)}</span>
          )}
          {row.readonly && <span className="readonly">历史导入只读</span>}
          {!row.readonly && !row.simple && (
            <span>{row.posting_form ? "多行分录" : "复杂分录"}</span>
          )}
        </div>
        <details className="raw">
          <summary>查看原文</summary>
          <div className="raw-head">
            <span>Beancount 原文</span>
            <button className="ghost small" onClick={() => void copyRaw()}>
              {copyState === "copied" ? "已复制" : "复制原文"}
            </button>
          </div>
          {copyState === "failed" && (
            <div role="alert">
              复制失败，可以选中下方原文复制。{" "}
              <button className="ghost small" onClick={selectRaw}>
                选中原文
              </button>
            </div>
          )}
          <pre ref={rawText}>{row.raw}</pre>
          <small>{sync}</small>
        </details>
        <div className="row-actions">
          <button
            className="ghost small"
            disabled={!canEdit || !!restriction}
            onClick={onCopy}
          >
            复制记一笔
          </button>
          {!row.readonly && (
            <>
              <button
                className="ghost small"
                disabled={!canEdit}
                onClick={onEdit}
              >
                {row.simple || row.posting_form ? "修改" : "高级编辑"}
              </button>
              <button
                className="ghost small danger"
                disabled={!canEdit}
                onClick={onDelete}
              >
                删除
              </button>
            </>
          )}
        </div>
        {restriction && <small className="muted">{restriction}</small>}
      </div>
      <div className="entry-figure">
        <span className="figure-label">{summary.label}</span>
        <Amounts lines={summary.lines} tone={tone} />
      </div>
    </article>
  );
}

export default function Journal({
  journal,
  filters,
  onFilter,
  searchRef,
  onCrossDay,
  canEdit,
  onCopy,
  onEdit,
  onDelete,
}: {
  journal?: JournalView;
  filters: Filters;
  onFilter: (next: Filters) => void;
  searchRef?: RefObject<HTMLInputElement | null>;
  onCrossDay?: () => void;
  canEdit: boolean;
  onCopy: (row: Transaction) => void;
  onEdit: (row: Transaction) => void;
  onDelete: (row: Transaction) => void;
}) {
  const filtered =
    filters.payee !== "" || filters.narration !== "" || filters.account !== "";
  return (
    <section className="panel journal">
      <div className="panel-head">
        <h2>当日流水</h2>
        <span className="panel-meta">
          {journal
            ? filtered
              ? `匹配 ${journal.transactions.length} / 共 ${journal.day_count ?? journal.transactions.length} 笔`
              : `${journal.transactions.length} 笔`
            : "读取中"}
        </span>
      </div>
      <div className="toolbar">
        <small>仅查 {journal?.date ?? "当前日期"}</small>
        {onCrossDay && (
          <button className="ghost small" onClick={onCrossDay}>
            跨日查询流水
          </button>
        )}
      </div>
      <div className="filters">
        {FILTER_FIELDS.map(({ key, label, placeholder }, index) => (
          <label className="filter-field" key={key}>
            <span>{label}</span>
            <input
              ref={index === 0 ? searchRef : undefined}
              title={index === 0 ? "聚焦搜索（/）" : undefined}
              aria-label={label}
              value={filters[key]}
              placeholder={placeholder}
              onChange={(event) =>
                onFilter({ ...filters, [key]: event.target.value })
              }
            />
          </label>
        ))}
        <button
          className="ghost small"
          disabled={!filtered}
          onClick={() => onFilter({ payee: "", narration: "", account: "" })}
        >
          清空筛选
        </button>
      </div>
      {!journal && <p className="empty">正在读取账本…</p>}
      {journal?.transactions.length === 0 && (
        <div className="empty">
          <p>这一天还没有匹配的记录。</p>
          <small>可以切换日期、清空筛选，或直接记一笔。</small>
        </div>
      )}
      {journal?.transactions.map((row) => (
        <EntryRow
          key={row.id}
          row={row}
          sync={journal.sync}
          canEdit={canEdit}
          onCopy={() => onCopy(row)}
          onEdit={() => onEdit(row)}
          onDelete={() => onDelete(row)}
        />
      ))}
    </section>
  );
}
