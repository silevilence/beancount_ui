import { useActionDialog } from "./useActionDialog";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, reasonOf, type Journal } from "./api";
import Orders, { type Order } from "./Orders";
import OperationStatus, {
  needsSyncReview,
  orderSyncLabel,
  updateStockOperation,
  type StockOperation,
} from "./OperationStatus";
import ReceiptEditor from "./ReceiptEditor";
import ReceiptBatch from "./ReceiptBatch";
import type { ReceiptDraft } from "./receiptDraft";
import OrderCorrections, { receiptGoods } from "./OrderCorrections";
import type { DraftItem } from "./BatchEditor";
import PurchaseItems, {
  PurchaseSummary,
  blankItem,
  type PurchaseItem,
} from "./PurchaseItems";
import { post } from "./api";
import { requestId } from "./requestId";
import { shanghaiToday } from "./format";
import { presetRange } from "./statisticsData";
import { confirmEntryDates } from "./confirmEntryDates";
import Diff from "./Diff";
import { Chip, Empty, Notice, Segmented } from "./ui";
import { grocyLabel, receiptLabel } from "./orderStatus";

export interface Receipt {
  request_id: string;
  received_date: string;
  lines: { item_id: string; quantity: string; location_id?: number | null }[];
  voided?: boolean;
  item_snapshots?: Record<
    string,
    { name: string; unit: string; product_id?: number | null }
  >;
}
export interface ManagedOrder {
  items_version?: string;
  corrections?: { action: string; reason: string }[];
  id: string;
  source: Order;
  items: (PurchaseItem & {
    received: string;
    remaining: string;
    cancelled: string;
  })[];
  receipts: Receipt[];
  receipt_state: string;
  payment_state: string;
  source_changed: boolean;
  operations?: StockOperation[];
}
interface Preview {
  request_id: string;
  status: string;
  items: { raw: string }[];
  diffs: Record<string, string>;
}
interface Pending {
  path: string;
  body: Record<string, unknown>;
  preview?: Preview;
  uncertain?: boolean;
  claimKey?: string;
}
const paymentLabel: Record<string, string> = {
  paid: "已付款",
  partial: "部分结算",
  unpaid: "待结算",
};
export default function OrderPage({
  journal,
  onChanged,
  initialOrder,
  onCreateOrder,
  onInventory,
}: {
  journal: Journal;
  onChanged: () => Promise<void>;
  initialOrder?: string;
  onCreateOrder?: () => void;
  onInventory?: (
    productId: number,
    stockId?: string,
    locationId?: number,
  ) => void;
}) {
  const key = `beancount-ui.orders.pending.${journal.identity ?? "default"}`;
  const [pending, setPending] = useState<Pending>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) || "null");
    } catch {
      return null;
    }
  });
  const [rows, setRows] = useState<ManagedOrder[]>([]);
  const draftKey = `beancount-ui.receipt-drafts.${journal.identity ?? "default"}`;
  const [receiptDrafts, setReceiptDrafts] = useState<ReceiptDraft[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(draftKey) || "[]");
    } catch {
      return [];
    }
  });
  const [batchLocked, setBatchLocked] = useState(false);
  function saveReceiptDrafts(drafts: ReceiptDraft[]) {
    localStorage.setItem(draftKey, JSON.stringify(drafts));
    setReceiptDrafts(drafts);
  }
  const [candidates, setCandidates] = useState<Order[]>([]);
  const [selected, setSelected] = useState(initialOrder || "");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState(initialOrder ? "all" : "pending");
  const [from, setFrom] = useState(() =>
    initialOrder ? "" : presetRange("recent", shanghaiToday()).start,
  );
  const [to, setTo] = useState(() => (initialOrder ? "" : shanghaiToday()));
  const [tab, setTab] = useState("receipts");
  const [date, setDate] = useState(shanghaiToday);
  const [claim, setClaim] = useState("");
  const [claimQuery, setClaimQuery] = useState("");
  const [claimFrom, setClaimFrom] = useState("");
  const [claimTo, setClaimTo] = useState("");
  const [claimPage, setClaimPage] = useState(0);
  const [mode, setMode] = useState("paid");
  const [items, setItems] = useState<PurchaseItem[]>([blankItem()]);
  const [error, setError] = useState("");
  const [listError, setListError] = useState("");
  const [message, setMessage] = useState("");
  const [claimedOrder, setClaimedOrder] = useState("");
  const [keepSelection, setKeepSelection] = useState("");
  useEffect(() => setKeepSelection(""), [query, filter, from, to, selected]);
  const { confirm, actionDialog } = useActionDialog();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const refreshId = useRef(0);
  const running = useRef(false);
  const pendingRef = useRef<HTMLElement>(null);
  const detailRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLElement>(null);
  const batchRef = useRef<HTMLDivElement>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const selectedButton = useRef<HTMLButtonElement>(null);
  const continueButton = useRef<HTMLButtonElement>(null);
  const stagePosition = useRef<{
    top: number;
    list: number;
    detail: number;
  } | null>(null);
  function stageReceipt(draft: ReceiptDraft) {
    const existing = receiptDrafts.some((d) => d.order.id === draft.order.id);
    const position = workspaceRef.current && {
      top: workspaceRef.current.getBoundingClientRect().top,
      list: listRef.current?.scrollTop ?? 0,
      detail: detailRef.current?.scrollTop ?? 0,
    };
    saveReceiptDrafts(
      existing
        ? receiptDrafts.map((d) => (d.order.id === draft.order.id ? draft : d))
        : [...receiptDrafts, draft],
    );
    stagePosition.current = position;
  }
  useLayoutEffect(() => {
    const position = stagePosition.current;
    stagePosition.current = null;
    if (!position || !workspaceRef.current) return;
    // 上方草稿变高时，浏览器可能已经自动滚动过，只补偿剩余的位移。
    const delta =
      workspaceRef.current.getBoundingClientRect().top - position.top;
    if (delta) window.scrollBy(0, delta);
    if (listRef.current) listRef.current.scrollTop = position.list;
    if (detailRef.current) detailRef.current.scrollTop = position.detail;
    continueButton.current?.focus({ preventScroll: true });
  }, [receiptDrafts]);
  function returnToList() {
    const target = selectedButton.current ?? listRef.current;
    target?.scrollIntoView?.({
      block: window.matchMedia?.("(max-width: 760px)").matches
        ? "start"
        : "center",
    });
    target?.focus({ preventScroll: true });
  }
  const candidate = candidates.find((c) => c.id === claim);
  const claimCandidates = useMemo(() => {
    const managed = new Set(rows.map((r) => r.id));
    return candidates
      .filter((c) => !managed.has(c.key ?? c.id))
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [candidates, rows]);
  const matchingCandidates = useMemo(() => {
    const query = claimQuery.trim().toLocaleLowerCase();
    return claimCandidates.filter(
      (c) =>
        (!claimFrom || c.date >= claimFrom) &&
        (!claimTo || c.date <= claimTo) &&
        `${c.date} ${c.payee} ${c.narration} ${c.total} ${c.currency}`
          .toLocaleLowerCase()
          .includes(query),
    );
  }, [claimCandidates, claimQuery, claimFrom, claimTo]);
  const claimPageSize = 50;
  const claimPageCount = Math.max(
    1,
    Math.ceil(matchingCandidates.length / claimPageSize),
  );
  const currentClaimPage = Math.min(claimPage, claimPageCount - 1);
  const pagedCandidates = matchingCandidates.slice(
    currentClaimPage * claimPageSize,
    (currentClaimPage + 1) * claimPageSize,
  );
  const visibleOrders = rows
    .filter(
      (r) =>
        (!from || r.source.date >= from) &&
        (!to || r.source.date <= to) &&
        `${r.source.payee} ${r.source.narration} ${r.source.note ?? ""} ${r.id} ${r.items.map((i) => i.name).join(" ")}`
          .toLocaleLowerCase()
          .includes(query.trim().toLocaleLowerCase()) &&
        (filter === "all" ||
          (filter === "pending"
            ? ["pending", "partial"].includes(r.receipt_state)
            : filter === "sync"
              ? r.operations?.some((o) => needsSyncReview(o.status))
              : r.receipt_state === filter)),
    )
    .sort(
      (a, b) =>
        b.source.date.localeCompare(a.source.date) || a.id.localeCompare(b.id),
    );
  const detail =
    visibleOrders.find((r) => r.id === selected) ??
    (keepSelection === selected
      ? rows.find((r) => r.id === selected)
      : undefined);
  const selectedDraft = receiptDrafts.find((d) => d.order.id === selected);
  const invalidDates = !!from && !!to && from > to;
  const olderPending = rows.filter(
    (r) =>
      from &&
      r.source.date < from &&
      ["pending", "partial"].includes(r.receipt_state),
  ).length;
  function openReceipt(id: string) {
    setQuery("");
    setFilter("all");
    setFrom("");
    setTo("");
    setSelected(id);
    setTab("receipts");
    if (id === selected && tab === "receipts") revealDetail();
  }
  function revealDetail() {
    if (detailRef.current) detailRef.current.scrollTop = 0;
    if (window.matchMedia?.("(max-width: 760px)").matches) {
      detailRef.current?.scrollIntoView?.({ block: "start" });
      detailRef.current?.focus({ preventScroll: true });
    }
  }
  useEffect(() => {
    if (tab !== "receipts" || !detail) return;
    revealDetail();
  }, [selected, tab, !!detail]);
  function persist(p: Pending | null) {
    if (p) localStorage.setItem(key, JSON.stringify(p));
    else localStorage.removeItem(key);
    setPending(p as Pending);
  }
  async function refresh(operation?: StockOperation) {
    const id = ++refreshId.current;
    if (operation) {
      setRows((current) =>
        current.map((row) =>
          row.operations?.some((o) => o.id === operation.id)
            ? {
                ...row,
                operations: updateStockOperation(row.operations, operation),
              }
            : row,
        ),
      );
    }
    setLoading(true);
    try {
      const [r, c] = await Promise.all([
        api<ManagedOrder[]>("/fulfillment/orders"),
        api<Order[]>("/orders"),
      ]);
      if (id !== refreshId.current) return;
      setRows(r);
      setCandidates(c);
      setListError("");
    } catch (e) {
      if (id === refreshId.current) setListError(reasonOf(e));
    } finally {
      if (id === refreshId.current) setLoading(false);
    }
  }
  useEffect(() => {
    void refresh();
  }, [journal.revision]);
  async function receiptChanged(operation?: StockOperation) {
    setKeepSelection(selected);
    await refresh(operation);
    await onChanged();
  }
  const listFailure = listError && (
    <Notice tone="error">订单列表刷新失败，请刷新重试。{listError}</Notice>
  );
  async function work(fn: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    setClaimedOrder("");
    try {
      await fn();
    } catch (e) {
      setError(reasonOf(e));
    } finally {
      setBusy(false);
      running.current = false;
    }
  }
  async function preview(path: string, body: Record<string, unknown>) {
    await work(async () => {
      const p = pending || {
        path,
        claimKey:
          path === "/fulfillment/claim/preview"
            ? (candidate?.key ?? candidate?.id)
            : undefined,
        body: {
          ...body,
          request_id: requestId(),
          revision: (await api<{ revision: string }>("/ledger")).revision,
        },
      };
      persist(p);
      const result = await post<Preview>(p.path, p.body);
      persist({ ...p, preview: result });
    });
  }
  function financial(item: DraftItem) {
    void preview("/preview", { ...item, operation: "create" });
    return false;
  }
  // 预览面板固定在页首，而触发按钮在下方表单里；预览完成后滚回面板给出反馈。
  useEffect(() => {
    if (pending?.preview && pendingRef.current)
      pendingRef.current.scrollIntoView?.({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "auto"
          : "smooth",
        block: "start",
      });
  }, [pending?.preview]);
  const claiming = pending?.path === "/fulfillment/claim/preview";
  const createOrder = (
    <button disabled={!onCreateOrder} onClick={onCreateOrder}>
      记购物订单
    </button>
  );
  return (
    <section className="settings-page orders-page">
      {actionDialog}
      <header className="page-heading">
        <p className="eyebrow">ORDERS / 购买与到货</p>
        <h1>订单与收货</h1>
        <p className="muted">
          确认收货一次完成：先用后付先记账再入库，已付款直接入库，不重复记账。
        </p>
        <div className="toolbar">
          {createOrder}
          <Segmented
            label="订单页区块"
            value={tab}
            options={[
              { value: "receipts", label: "确认收货" },
              { value: "finance", label: "单独付款 / 退款" },
              { value: "claim", label: "认领历史购买" },
            ]}
            onChange={setTab}
          />
          <button
            className="ghost"
            disabled={busy || loading}
            onClick={() => void refresh()}
          >
            {loading ? "正在读取订单…" : "刷新订单"}
          </button>
        </div>
      </header>
      {error && <Notice tone="error">{error}</Notice>}
      {tab !== "receipts" && listFailure}
      {message && (
        <Notice>
          {message}{" "}
          {claimedOrder && (
            <button
              disabled={!rows.some((row) => row.id === claimedOrder)}
              onClick={() => {
                openReceipt(claimedOrder);
                setClaimedOrder("");
              }}
            >
              查看这笔订单
            </button>
          )}
        </Notice>
      )}
      <div ref={batchRef}>
        <ReceiptBatch
          journal={journal}
          drafts={receiptDrafts}
          onDraftsChange={saveReceiptDrafts}
          onEdit={openReceipt}
          onChanged={receiptChanged}
          onLockChange={setBatchLocked}
        />
      </div>
      {pending && (
        <section className="panel card" ref={pendingRef}>
          <h2>{claiming ? "核对历史购买与商品" : "确认账务处理"}</h2>
          {claiming && (
            <PurchaseSummary
              items={(pending.body.items as PurchaseItem[]) ?? []}
            />
          )}
          {pending.preview ? (
            <>
              {Object.entries(pending.preview.diffs).map(([file, diff]) => (
                <div key={file}>
                  <h3>{file}</h3>
                  <Diff diff={diff} />
                </div>
              ))}
            </>
          ) : (
            <p>预览请求已保留，可恢复原请求。</p>
          )}
          {pending.uncertain && (
            <Notice tone="warn">
              保存结果待确认，请恢复原请求；不要重复新增。
            </Notice>
          )}
          <div className="toolbar">
            {pending.uncertain && pending.preview && (
              <button
                disabled={busy}
                className="ghost"
                onClick={() =>
                  void work(async () => {
                    if (
                      !(await confirm(
                        "先由后端核对原写入：已保存的保持不变，尚未写入的预览将取消。结束后可重新预览账务。",
                      ))
                    )
                      return;
                    const closed = await post<{ status: string }>(
                      "/preview/cancel",
                      { request_id: pending.preview!.request_id },
                    );
                    persist(null);
                    if (claiming && closed.status === "done") {
                      setMessage("已开始跟踪这笔购买，可继续确认收货。");
                      setClaimedOrder(
                        pending.claimKey ?? String(pending.body.source_id),
                      );
                    } else
                      setMessage(
                        closed.status === "done"
                          ? "原账务已经保存"
                          : "原预览已取消，可重新处理账务",
                      );
                    await onChanged();
                    await refresh();
                  })
                }
              >
                核对并结束原账务请求
              </button>
            )}
            <button
              disabled={busy}
              className="ghost"
              onClick={() => void preview(pending.path, pending.body)}
            >
              恢复 / 重新读取预览
            </button>
            {pending.preview && (
              <button
                disabled={busy}
                onClick={() =>
                  void work(async () => {
                    if (
                      !pending.uncertain &&
                      !(await confirmEntryDates(
                        pending.preview!.items,
                        confirm,
                      ))
                    )
                      return;
                    persist({ ...pending, uncertain: true });
                    await post("/commit", {
                      request_id: pending.preview!.request_id,
                    });
                    persist(null);
                    setMessage(
                      claiming
                        ? "已开始跟踪这笔购买，可继续确认收货。"
                        : "账务处理已保存",
                    );
                    setClaimedOrder(
                      claiming
                        ? (pending.claimKey ??
                            candidates.find(
                              (c) => c.id === pending.body.source_id,
                            )?.key ??
                            String(pending.body.source_id))
                        : "",
                    );
                    if (claiming) setClaim("");
                    await onChanged();
                    await refresh();
                  })
                }
              >
                {claiming ? "确认认领" : "确认保存账务"}
              </button>
            )}
            {!pending.uncertain && (
              <button
                disabled={busy}
                className="ghost"
                onClick={() => persist(null)}
              >
                取消预览
              </button>
            )}
          </div>
        </section>
      )}
      <fieldset disabled={busy || !!pending} className="order-work">
        {tab === "finance" && (
          <Orders
            key={journal.revision}
            date={date}
            onDateChange={setDate}
            accounts={journal.accounts}
            onAdd={financial}
            actionLabel="预览账务处理"
            receiptOrders={rows}
            onReceive={openReceipt}
            onOrderChanged={() => refresh()}
          />
        )}
        {tab === "claim" && (
          <section className="panel card">
            <h2>明确认领后管理收货</h2>
            <p className="muted">
              仅选择确需跟踪实物的购买。认领不会再次记消费，也不会将历史结算认作已收货。
            </p>
            <div className="form-grid">
              <label className="field">
                搜索历史购买
                <input
                  value={claimQuery}
                  placeholder="商户、摘要、金额"
                  onChange={(e) => {
                    setClaimQuery(e.target.value);
                    setClaimPage(0);
                  }}
                />
              </label>
              <label className="field">
                历史购买起始日期
                <input
                  type="date"
                  value={claimFrom}
                  onChange={(e) => {
                    setClaimFrom(e.target.value);
                    setClaimPage(0);
                  }}
                />
              </label>
              <label className="field">
                历史购买结束日期
                <input
                  type="date"
                  value={claimTo}
                  onChange={(e) => {
                    setClaimTo(e.target.value);
                    setClaimPage(0);
                  }}
                />
              </label>
            </div>
            <p className="muted small">
              匹配 {matchingCandidates.length} / {claimCandidates.length} 笔 ·
              按日期从新到旧 · 每页 {claimPageSize} 笔
            </p>
            <label className="field">
              历史购买
              <select
                value={claim}
                onChange={(e) => {
                  setClaim(e.target.value);
                  const c = candidates.find((c) => c.id === e.target.value);
                  setMode(c?.mode === "deferred" ? "deferred" : "paid");
                  setItems([{ ...blankItem(), name: c?.narration || "商品" }]);
                }}
              >
                <option value="">请选择</option>
                {candidate && !pagedCandidates.some((c) => c.id === claim) && (
                  <option value={candidate.id}>
                    当前选择：{candidate.date} · {candidate.payee} ·{" "}
                    {candidate.narration} · {candidate.total}{" "}
                    {candidate.currency}
                  </option>
                )}
                {pagedCandidates.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.date} · {c.payee} · {c.narration} · {c.total}{" "}
                    {c.currency}
                  </option>
                ))}
              </select>
            </label>
            <div className="toolbar">
              <button
                className="ghost"
                aria-label="上一页历史购买"
                disabled={currentClaimPage === 0}
                onClick={() => setClaimPage(currentClaimPage - 1)}
              >
                上一页
              </button>
              <span className="muted small">
                第 {currentClaimPage + 1} / {claimPageCount} 页
              </span>
              <button
                className="ghost"
                aria-label="下一页历史购买"
                disabled={currentClaimPage + 1 >= claimPageCount}
                onClick={() => setClaimPage(currentClaimPage + 1)}
              >
                下一页
              </button>
            </div>
            {matchingCandidates.length === 0 && (
              <p className="muted">没有匹配的历史购买，请调整搜索或日期。</p>
            )}
            {candidate && (
              <>
                <pre className="changes">{candidate.raw}</pre>
                <label className="field">
                  原购买付款方式
                  <select
                    value={mode}
                    onChange={(e) => setMode(e.target.value)}
                  >
                    <option value="paid">已直接付款</option>
                    <option value="deferred">先用后付</option>
                  </select>
                </label>
                <PurchaseItems
                  items={items}
                  autoCalculate={!pending}
                  onChange={setItems}
                  amount={candidate.total}
                  currency={candidate.currency}
                />
                <button
                  disabled={!items.length}
                  onClick={() =>
                    void preview("/fulfillment/claim/preview", {
                      source_id: claim,
                      mode,
                      items,
                    })
                  }
                >
                  预览认领
                </button>
              </>
            )}
          </section>
        )}
        {tab === "receipts" && (
          <>
            <div className="order-filters">
              <label>
                搜索订单
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              <label>
                收货状态
                <select
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                >
                  <optgroup label="收货状态">
                    <option value="all">全部</option>
                    {Object.entries(receiptLabel).map(([v, l]) => (
                      <option value={v} key={v}>
                        {l}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="库存同步">
                    <option value="sync">同步异常</option>
                  </optgroup>
                </select>
              </label>
              <label>
                购买起始日期
                <input
                  type="date"
                  value={from}
                  onChange={(e) => setFrom(e.target.value)}
                />
              </label>
              <label>
                购买结束日期
                <input
                  type="date"
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                />
              </label>
            </div>
            <div className="toolbar">
              <button
                className="ghost small"
                onClick={() => {
                  const range = presetRange("recent", shanghaiToday());
                  setFrom(range.start);
                  setTo(range.end);
                }}
              >
                近 30 天
              </button>
              <button
                className="ghost small"
                onClick={() => {
                  const range = presetRange("lastMonth", shanghaiToday());
                  setFrom(range.start);
                  setTo(range.end);
                }}
              >
                上月
              </button>
              <button
                className="ghost small"
                onClick={() => {
                  setFrom("");
                  setTo("");
                }}
              >
                全部日期
              </button>
              <button
                className="ghost small"
                onClick={() => {
                  setQuery("");
                  setFilter("pending");
                  const range = presetRange("recent", shanghaiToday());
                  setFrom(range.start);
                  setTo(range.end);
                }}
              >
                重置筛选
              </button>
              <span className="muted small">
                匹配 {visibleOrders.length} / {rows.length} 个订单
              </span>
            </div>
            {invalidDates && (
              <Notice tone="error">购买起始日期不能晚于结束日期。</Notice>
            )}
            {olderPending > 0 && (
              <Notice
                action={
                  <button
                    className="ghost small"
                    onClick={() => {
                      setFrom("");
                      setTo("");
                      setQuery("");
                      setFilter("pending");
                    }}
                  >
                    查看全部待收货
                  </button>
                }
              >
                所选日期之前还有 {olderPending} 个待收货订单。
              </Notice>
            )}
            <div
              className="inventory-grid receipt-workspace"
              ref={workspaceRef}
            >
              <section
                className="panel card receipt-list"
                ref={listRef}
                aria-label="订单列表"
                tabIndex={0}
              >
                <h2>订单列表</h2>
                {listFailure}
                {loading && !rows.length ? (
                  <Empty>正在读取订单…</Empty>
                ) : listError && !rows.length ? null : !rows.length ? (
                  <Empty>
                    尚无收货订单。可新建购物订单，或在「认领历史购买」中选择已有消费。
                    {createOrder}
                  </Empty>
                ) : !visibleOrders.length ? (
                  <p className="muted">
                    没有匹配的订单。可调整收货状态、搜索文字，或点击「全部日期」查找较早订单。
                  </p>
                ) : (
                  visibleOrders.map((r) => (
                    <article className="inventory-row" key={r.id}>
                      <button
                        className="ghost"
                        ref={selected === r.id ? selectedButton : null}
                        aria-pressed={selected === r.id}
                        onClick={() => {
                          setSelected(r.id);
                          if (selected === r.id) revealDetail();
                        }}
                      >
                        {r.source.payee || "购买"} · {r.source.narration}
                      </button>
                      <small>
                        {r.source.date} · {r.source.total} {r.source.currency}
                      </small>
                      <small>
                        {r.items
                          .slice(0, 2)
                          .map((i) => i.name)
                          .join("、")}
                        {r.items.length > 2 && " 等"}
                      </small>
                      {r.source.note && (
                        <p className="order-note">备注：{r.source.note}</p>
                      )}
                      <div className="inventory-alerts">
                        {receiptDrafts.some((d) => d.order.id === r.id) && (
                          <Chip tone="ok">已加入本批</Chip>
                        )}
                        <Chip>{receiptLabel[r.receipt_state]}</Chip>
                        <Chip>
                          {grocyLabel(r.items.map((i) => i.product_id))}
                        </Chip>
                        <Chip>{orderSyncLabel(r.operations)}</Chip>
                        <Chip>{paymentLabel[r.payment_state]}</Chip>
                      </div>
                      {r.source_changed && (
                        <Notice tone="warn">
                          原购买发生变化，请核对账本。
                        </Notice>
                      )}
                    </article>
                  ))
                )}
              </section>
              <section
                className="panel card receipt-detail"
                ref={detailRef}
                aria-label="订单详情"
                tabIndex={0}
              >
                <h2>订单详情</h2>
                <button
                  className="ghost small receipt-back"
                  onClick={returnToList}
                >
                  返回订单列表
                </button>
                {!detail ? (
                  <p className="muted">选择订单查看商品、实收数量和历史。</p>
                ) : (
                  <>
                    <p>
                      {detail.source.payee} · {detail.source.narration}
                    </p>
                    <p className="muted small">
                      原购买：{detail.source.date} · {detail.source.total}{" "}
                      {detail.source.currency}
                    </p>
                    <div className="inventory-alerts">
                      <Chip>{receiptLabel[detail.receipt_state]}</Chip>
                      <Chip>{paymentLabel[detail.payment_state]}</Chip>
                      {detail.source.mode === "deferred" && (
                        <span>
                          订单待付 {detail.source.unpaid}{" "}
                          {detail.source.currency}
                        </span>
                      )}
                    </div>
                    {detail.receipt_state === "cancelled" &&
                      filter !== "cancelled" && (
                        <button
                          onClick={() => {
                            setFilter("cancelled");
                            setFrom("");
                            setTo("");
                            setQuery("");
                          }}
                        >
                          查看已取消订单
                        </button>
                      )}
                    <details>
                      <summary>查看原始购买记录</summary>
                      {detail.source.file && (
                        <span className="src">
                          {detail.source.file}:{detail.source.line}
                        </span>
                      )}
                      <pre className="changes">{detail.source.raw}</pre>
                    </details>
                    {detail.items.map((i) => (
                      <article className="inventory-row" key={i.id}>
                        <strong>{i.name}</strong>
                        <span>
                          购买 {i.quantity} {i.unit} · 已收 {i.received} · 待收{" "}
                          {i.remaining} · 取消 {i.cancelled}
                        </span>
                        <small>
                          {i.product_id
                            ? `Grocy #${i.product_id} · 每${i.stock_unit} ${i.unit_price} ${i.currency}`
                            : "未关联 Grocy"}
                        </small>
                      </article>
                    ))}
                    <ReceiptEditor
                      key={`${detail.id}:${selectedDraft?.body.request_id ?? "new"}`}
                      order={detail}
                      journal={journal}
                      draft={selectedDraft}
                      locked={batchLocked}
                      onStage={stageReceipt}
                      draftAction={
                        <button ref={continueButton} onClick={returnToList}>
                          继续选择订单
                        </button>
                      }
                      onChanged={receiptChanged}
                    />
                    {selectedDraft && (
                      <Notice
                        action={
                          <button
                            className="ghost small"
                            onClick={() =>
                              batchRef.current?.scrollIntoView?.({
                                block: "start",
                              })
                            }
                          >
                            查看本批并预览
                          </button>
                        }
                      >
                        本单已加入收货草稿，本批共 {receiptDrafts.length}{" "}
                        单，尚未提交。
                      </Notice>
                    )}
                    <h3>收货历史</h3>
                    <OrderCorrections
                      key={detail.id}
                      order={detail}
                      onChanged={async (released) => {
                        setKeepSelection(selected);
                        if (released) {
                          setClaimedOrder("");
                          setMessage(
                            `「${detail.source.payee} · ${detail.source.narration}」已解除收货管理，原购买及更正历史已保留。`,
                          );
                        }
                        await refresh();
                      }}
                      onInventory={onInventory}
                    />
                    <OperationStatus
                      operations={detail.operations || []}
                      onChanged={refresh}
                    />
                    {detail.receipts.length ? (
                      detail.receipts.map((r) => (
                        <p key={r.request_id}>
                          {r.received_date} · {r.voided && "已作废 · "}
                          {receiptGoods(detail, r)}
                        </p>
                      ))
                    ) : (
                      <p className="muted">尚未记录实物收货。</p>
                    )}
                    <h3>付款与退款记录</h3>
                    {detail.source.events?.map((e) => (
                      <pre className="changes" key={e.id}>
                        {e.raw}
                      </pre>
                    ))}
                  </>
                )}
              </section>
            </div>
          </>
        )}
      </fieldset>
    </section>
  );
}
