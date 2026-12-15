import { normalizeAmount } from "./amounts";
import { useActionDialog } from "./useActionDialog";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Journal } from "./api";
import { api, ApiError, reasonOf } from "./api";
import { post } from "./api";
import type { ManagedOrder } from "./OrderPage";
import { requestId } from "./requestId";
import { shanghaiToday } from "./format";
import AccountSelect from "./AccountSelect";
import Diff from "./Diff";
import { Notice } from "./ui";
import { confirmEntryDates } from "./confirmEntryDates";
import OperationStatus, {
  updateStockOperation,
  type StockOperation,
} from "./OperationStatus";
import {
  expiryDate,
  type ReceiptDraft,
  type ReceiptOptions,
} from "./receiptDraft";

export interface ReceiptPreview {
  request_id: string;
  received_date: string;
  receipt_saved: boolean;
  settlement_status: string;
  settlement_summary?: {
    amount: string;
    currency: string;
    account: string;
    unpaid_after: string;
  } | null;
  settlement_error?: string;
  actions: {
    name: string;
    quantity: string;
    unit: string;
    stock_amount: string;
    stock_unit?: string | null;
    remaining_after?: string;
    product_id: number | null;
    unit_price: string;
    currency: string;
    location_id: number;
    location_name?: string;
    best_before_date: string;
  }[];
  financial: { items: { raw: string }[]; diffs: Record<string, string> } | null;
  operations: StockOperation[];
}
export function SettlementSummary({ receipt }: { receipt: ReceiptPreview }) {
  const summary = receipt.settlement_summary;
  return summary ? (
    <p>
      本次结算 {summary.amount} {summary.currency} · 付款账户 {summary.account}{" "}
      · 本次结算后待付 {summary.unpaid_after} {summary.currency}
    </p>
  ) : null;
}
export function receiptConfirmLabel(
  bill: boolean,
  stock: boolean,
  batch = false,
) {
  const action = batch ? "确认整批收货" : "确认本次收货";
  if (bill && stock) return `${action}、记账并入库`;
  return action + (bill ? "并记账" : stock ? "并入库" : "");
}
interface Pending {
  body: Record<string, unknown>;
  preview?: ReceiptPreview;
  uncertain?: boolean;
}
export default function ReceiptEditor({
  order,
  journal,
  onChanged,
  onStage,
  draft,
  draftAction,
  locked = false,
}: {
  order: ManagedOrder;
  journal: Journal;
  onChanged: (operation?: StockOperation) => Promise<void>;
  onStage?: (draft: ReceiptDraft) => void;
  draft?: ReceiptDraft;
  draftAction?: ReactNode;
  locked?: boolean;
}) {
  const key = `beancount-ui.receipt.${journal.identity ?? "default"}.${order.id}`;
  const [pending, setPending] = useState<Pending | null>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) || "null");
    } catch {
      return null;
    }
  });
  const [date, setDate] = useState(
    draft?.body.received_date ?? shanghaiToday(),
  );
  const [options, setOptions] = useState<ReceiptOptions>();
  const [optionsError, setOptionsError] = useState("");
  const [optionsLoading, setOptionsLoading] = useState(false);
  const manualExpiry = useRef(
    new Set(
      draft?.manualExpiry ?? draft?.body.lines.map((l) => l.item_id) ?? [],
    ),
  );
  const manualLocation = useRef(
    new Set(
      draft?.manualLocation ?? draft?.body.lines.map((l) => l.item_id) ?? [],
    ),
  );
  const [lines, setLines] = useState(() =>
    order.items.map((i) => ({
      item_id: i.id,
      quantity: draft
        ? (draft.body.lines.find((l) => l.item_id === i.id)?.quantity ?? "0")
        : i.remaining,
      location_id: String(
        draft?.body.lines.find((l) => l.item_id === i.id)?.location_id ??
          i.default_location_id ??
          "",
      ),
      best_before_date:
        draft?.body.lines.find((l) => l.item_id === i.id)?.best_before_date ??
        expiryDate(date, i.default_best_before_days),
      unit_price:
        draft?.body.lines.find((l) => l.item_id === i.id)?.unit_price ??
        i.unit_price ??
        "",
    })),
  );
  const settle =
    order.source.mode === "deferred" && Number(order.source.unpaid) > 0;
  const [settleDate, setSettleDate] = useState(
    draft?.body.settlement?.date ?? shanghaiToday(),
  );
  const [amount, setAmount] = useState(draft?.body.settlement?.amount ?? "");
  const [account, setAccount] = useState(draft?.body.settlement?.account ?? "");
  const { confirm, actionDialog } = useActionDialog();
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<ReceiptPreview>();
  const remainingKey = order.items
    .map((i) => `${i.id}:${i.remaining}`)
    .join("|");
  const previousRemaining = useRef(remainingKey);
  useEffect(() => {
    if (previousRemaining.current === remainingKey) return;
    previousRemaining.current = remainingKey;
    setAmount("");
    setLines((previous) =>
      previous.map((line) => ({
        ...line,
        quantity:
          order.items.find((i) => i.id === line.item_id)?.remaining ?? "0",
      })),
    );
  }, [remainingKey]);
  const linked = order.items.some((i) => i.product_id);
  async function loadOptions() {
    setOptionsLoading(true);
    setOptionsError("");
    try {
      const result = await api<ReceiptOptions>("/fulfillment/receipt/options");
      if (!Array.isArray(result.locations) || !Array.isArray(result.products))
        throw new Error("入库资料不可用");
      if (
        order.items.some(
          (i) => i.product_id && i.instance_id !== result.instance_id,
        )
      )
        throw new Error("Grocy 实例已变化，请核对商品关联");
      setOptions(result);
    } catch (e) {
      setOptionsError(reasonOf(e));
    } finally {
      setOptionsLoading(false);
    }
  }
  useEffect(() => {
    if (linked) void loadOptions();
  }, [order.id, linked]);
  useEffect(() => {
    setLines((previous) =>
      previous.map((line) => {
        const item = order.items.find((i) => i.id === line.item_id)!;
        const product = options?.products.find(
          (p) => String(p.id) === String(item.product_id),
        );
        return {
          ...line,
          location_id: manualLocation.current.has(item.id)
            ? line.location_id
            : String(
                product?.location_id ||
                  item.default_location_id ||
                  options?.default_location_id ||
                  "",
              ),
          best_before_date: manualExpiry.current.has(item.id)
            ? line.best_before_date
            : expiryDate(
                date,
                product?.default_best_before_days ??
                  item.default_best_before_days ??
                  options?.default_best_before_days,
              ),
        };
      }),
    );
  }, [date, options]);
  function persist(value: Pending | null) {
    if (value) localStorage.setItem(key, JSON.stringify(value));
    else localStorage.removeItem(key);
    setPending(value);
  }
  async function work(fn: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(reasonOf(e));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  const activeLines = lines.filter(
    (line) => Number(normalizeAmount(line.quantity)) > 0,
  );
  const willStock = activeLines.some((line) =>
    order.items.some((item) => item.id === line.item_id && item.product_id),
  );
  const needOptions =
    willStock && (!options || optionsLoading || !!optionsError);
  function submit(stage: boolean) {
    return work(async () => {
      for (const line of lines) {
        const item = order.items.find((i) => i.id === line.item_id)!;
        const quantity = normalizeAmount(line.quantity);
        if (
          !/^(?:\d+(?:\.\d{0,8})?|\.\d{1,8})$/.test(quantity) ||
          Number(quantity) > Number(item.remaining)
        )
          throw new Error(
            `${item.name}：本次实收「${line.quantity || "空"}」，请填写 0 至 ${item.remaining} ${item.unit}，最多 8 位小数。`,
          );
      }
      if (!activeLines.length) throw new Error("请填写本次收货数量");
      if (!date || (order.source.date && date < order.source.date))
        throw new Error(`到货日期应为购买日期 ${order.source.date} 或之后。`);
      const paid = normalizeAmount(amount);
      if (
        settle &&
        (!account ||
          !settleDate ||
          !/^(?:\d+(?:\.\d{0,8})?|\.\d{1,8})$/.test(paid) ||
          Number(paid) <= 0 ||
          Number(paid) > Number(order.source.unpaid))
      )
        throw new Error(
          `请填写账单金额与账户。本次实际扣款应大于 0 且不超过 ${order.source.unpaid} ${order.source.currency ?? ""}。`,
        );
      const body = {
        request_id: requestId(),
        order_id: order.id,
        received_date: date,
        lines: activeLines.map((line) => ({
          ...line,
          quantity: normalizeAmount(line.quantity),
          location_id: line.location_id ? Number(line.location_id) : null,
          best_before_date: line.best_before_date || null,
          unit_price: line.unit_price || null,
        })),
        settlement: settle ? { date: settleDate, amount: paid, account } : null,
      };
      if (stage) {
        onStage?.({
          order,
          body,
          manualExpiry: [...manualExpiry.current],
          manualLocation: [...manualLocation.current],
        });
        return;
      }
      persist({ body });
      try {
        const preview = await post<ReceiptPreview>(
          "/fulfillment/receipt/preview",
          body,
        );
        persist({ body, preview });
      } catch (e) {
        if (e instanceof ApiError && [409, 422].includes(e.status))
          persist(null);
        throw e;
      }
    });
  }
  const preview = pending?.preview;
  return (
    <section className="inventory-row">
      {actionDialog}
      <h3>{willStock ? "确认收货并入库" : "确认实物收货"}</h3>
      {error && <Notice tone="error">{error}</Notice>}
      {optionsError && willStock && (
        <Notice tone="error">
          {optionsError}{" "}
          <button disabled={optionsLoading} onClick={() => void loadOptions()}>
            重新读取入库资料
          </button>
        </Notice>
      )}
      {result && (
        <Notice>
          {result.receipt_saved ? "实物收货已保存。" : "收货尚未保存。"}{" "}
          {result.settlement_status === "done"
            ? "账单已保存。"
            : result.settlement_status === "none"
              ? "本次没有新增账务。"
              : result.settlement_status === "abandoned"
                ? "原账单请求已结束，可在下方重新填写并确认收货。"
                : `账单未保存，已暂停入库：${result.settlement_error}`}
          {result.settlement_status === "done" && (
            <SettlementSummary receipt={result} />
          )}
        </Notice>
      )}
      {result && result.operations.length > 0 && (
        <OperationStatus
          operations={result.operations}
          onChanged={async (operation) => {
            setResult(
              (previous) =>
                previous && {
                  ...previous,
                  operations: updateStockOperation(
                    previous.operations,
                    operation,
                  ),
                },
            );
            await onChanged(operation);
          }}
        />
      )}
      {!pending && order.items.some((i) => Number(i.remaining) > 0) && (
        <>
          {order.source_changed && (
            <Notice tone="warn">
              原购买记录已变化，收货操作已暂停；请先核对账本，再决定是否继续收货。
            </Notice>
          )}
          <fieldset
            disabled={busy || locked || order.source_changed}
            className="grocy-form"
          >
            <p className="muted small">
              {settle
                ? "先用后付：本次确认将先记录账单，再保存实物收货。请核对账单金额和账户。"
                : "已付款：本次只保存实物收货，不重复记账。"}
              {linked
                ? "关联 Grocy 的实收商品会同步入库。"
                : "本单未关联 Grocy，不会更新库存。"}
            </p>
            <label>
              实际到货日期
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </label>
            <p className="muted small">
              填写本次实际数量，未到货商品填 0。
              {linked && "到期日期按到货日期和产品默认保质期计算，可手动修改。"}
            </p>
            {lines.map((line, index) => {
              const item = order.items.find((i) => i.id === line.item_id)!;
              function change(field: string, value: string) {
                if (field === "best_before_date")
                  manualExpiry.current.add(item.id);
                if (field === "location_id")
                  manualLocation.current.add(item.id);
                setLines(
                  lines.map((l, i) =>
                    i === index ? { ...l, [field]: value } : l,
                  ),
                );
              }
              return (
                <div className="grocy-form" key={line.item_id}>
                  <label>
                    {item.name} · 本次实收（{item.unit}）
                    <input
                      inputMode="decimal"
                      value={line.quantity}
                      onChange={(e) => change("quantity", e.target.value)}
                    />
                  </label>
                  {item.product_id && (
                    <>
                      <small>
                        Grocy #{item.product_id} · 1 {item.unit} = {item.factor}{" "}
                        {item.stock_unit}
                      </small>
                      <label>
                        入库位置
                        <select
                          value={line.location_id}
                          onChange={(e) =>
                            change("location_id", e.target.value)
                          }
                        >
                          <option value="">
                            {optionsLoading
                              ? "正在读取位置…"
                              : "请选择入库位置"}
                          </option>
                          {line.location_id &&
                            !options?.locations.some(
                              (l) => String(l.id) === line.location_id,
                            ) && (
                              <option value={line.location_id}>
                                原位置不可用，请重新选择
                              </option>
                            )}
                          {options?.locations.map((l) => (
                            <option key={l.id} value={l.id}>
                              {l.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        保质期日期
                        <input
                          type="date"
                          value={line.best_before_date}
                          onChange={(e) =>
                            change("best_before_date", e.target.value)
                          }
                        />
                      </label>
                      <label>
                        每{item.stock_unit}价格（{item.currency}）
                        <input
                          inputMode="decimal"
                          value={line.unit_price}
                          onChange={(e) => change("unit_price", e.target.value)}
                        />
                      </label>
                    </>
                  )}
                </div>
              );
            })}
            {settle && (
              <>
                <h4>本次收货账单</h4>
                <p>
                  剩余待付 {order.source.unpaid} {order.source.currency}
                  ，请按本次实际扣款填写。
                </p>
                <button
                  type="button"
                  className="ghost small"
                  onClick={() => setAmount(order.source.unpaid)}
                >
                  结清整单剩余金额
                </button>
                <label>
                  账单日期
                  <input
                    type="date"
                    value={settleDate}
                    onChange={(e) => setSettleDate(e.target.value)}
                  />
                </label>
                <label>
                  账单金额
                  <input
                    value={amount}
                    inputMode="decimal"
                    onChange={(e) => setAmount(e.target.value)}
                  />
                </label>
                <AccountSelect
                  label="账单账户"
                  value={account}
                  options={journal.accounts
                    .filter(
                      (a) =>
                        /^(Assets|Liabilities):/.test(a.name) &&
                        a.name !== order.source.account,
                    )
                    .map((a) => ({ value: a.name }))}
                  onChange={setAccount}
                />
              </>
            )}
            {!draft && (
              <button disabled={needOptions} onClick={() => void submit(false)}>
                预览本次收货
              </button>
            )}
            {onStage && (
              <button
                className="ghost"
                disabled={needOptions}
                onClick={() => void submit(true)}
              >
                {draft ? "更新收货草稿" : "加入批量收货"}
              </button>
            )}
            {draft && draftAction}
          </fieldset>
        </>
      )}
      {pending && (
        <>
          {!preview && (
            <p>预览尚未取得结果。可恢复收货预览，或取消预览后修改本次输入。</p>
          )}
          {preview && (
            <>
              <p>实物到货日期：{preview.received_date}</p>
              {preview.actions.map((a, i) => (
                <p key={i}>
                  {a.name} · 收货 {a.quantity} {a.unit}{" "}
                  {a.product_id
                    ? `→ Grocy #${a.product_id} 入库 ${a.stock_amount}${a.stock_unit ? ` ${a.stock_unit}` : ""}，单价 ${a.unit_price} ${a.currency}，位置 ${a.location_name ?? options?.locations.find((l) => String(l.id) === String(a.location_id))?.name ?? "需重新核对位置"}，保质期 ${a.best_before_date}`
                    : "· 仅记录收货"}
                  {a.remaining_after != null &&
                    ` · 收货后待收 ${a.remaining_after} ${a.unit}`}
                </p>
              ))}
              <SettlementSummary receipt={preview} />
              {preview.financial && (
                <p>
                  {preview.actions.some((a) => a.product_id)
                    ? "确认后先保存账单，再记录收货与入库。"
                    : "确认后保存账单与本次实收数量。"}
                </p>
              )}
              {preview.financial ? (
                Object.entries(preview.financial.diffs).map(([f, d]) => (
                  <div key={f}>
                    <h4>{f}</h4>
                    <Diff diff={d} />
                  </div>
                ))
              ) : (
                <p>本次不新增 Beancount 账务记录。</p>
              )}
            </>
          )}
          {pending.uncertain && (
            <Notice tone="warn">
              保留原请求恢复各步骤，不重复记录收货、结算或入库。
            </Notice>
          )}
          <div className="toolbar">
            {pending.uncertain && preview?.financial && (
              <button
                disabled={busy}
                className="ghost"
                onClick={() =>
                  void work(async () => {
                    if (
                      !(await confirm(
                        "核对并结束尚未写入的账单请求，返回本页重新填写？已保存的账单不会撤销；如账单已保存但尚未入库，需继续恢复原收货请求。",
                      ))
                    )
                      return;
                    const closed = await post<ReceiptPreview>(
                      "/fulfillment/receipt/close-settlement",
                      { request_id: preview.request_id },
                    );
                    setResult(closed);
                    persist(null);
                    await onChanged();
                  })
                }
              >
                核对并重新填写账单
              </button>
            )}
            {(!preview || pending.uncertain) && (
              <button
                disabled={busy}
                className="ghost"
                onClick={() =>
                  void work(async () => {
                    const p = await post<ReceiptPreview>(
                      "/fulfillment/receipt/preview",
                      pending.body,
                    );
                    persist({ ...pending, preview: p });
                  })
                }
              >
                恢复收货预览
              </button>
            )}
            {preview && (
              <button
                disabled={busy}
                onClick={() =>
                  void work(async () => {
                    if (
                      !pending.uncertain &&
                      preview.financial &&
                      !(await confirmEntryDates(
                        preview.financial.items,
                        confirm,
                      ))
                    )
                      return;
                    persist({ ...pending, uncertain: true });
                    const saved = await post<ReceiptPreview>(
                      "/fulfillment/receipt/commit",
                      { request_id: preview.request_id },
                    );
                    setResult(saved);
                    if (
                      saved.receipt_saved &&
                      ["none", "done"].includes(saved.settlement_status)
                    )
                      persist(null);
                    await onChanged();
                  })
                }
              >
                {pending.uncertain
                  ? "恢复原收货请求"
                  : receiptConfirmLabel(
                      !!preview.financial,
                      preview.actions.some((a) => a.product_id),
                    )}
              </button>
            )}
            {!pending.uncertain && (
              <button
                disabled={busy}
                className="ghost"
                onClick={() => persist(null)}
              >
                取消收货预览
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
