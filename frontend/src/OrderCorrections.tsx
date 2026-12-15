import { useActionDialog } from "./useActionDialog";
import { useState } from "react";
import type { ManagedOrder, Receipt } from "./OrderPage";
import { api, ApiError, reasonOf } from "./api";
import { post } from "./api";
import { requestId } from "./requestId";
import { Notice } from "./ui";
import OperationStatus, {
  syncLabels,
  type StockOperation,
} from "./OperationStatus";
import PurchaseItems, { type PurchaseItem } from "./PurchaseItems";

const correctionNames: Record<string, string> = {
  cancel_remaining: "取消剩余待收",
  replace_unreceived: "更正商品",
  void_receipt: "作废收货",
  return_note: "记录实际退货说明",
  release: "解除订单管理",
};
export function receiptGoods(order: ManagedOrder, receipt: Receipt) {
  return (receipt.lines ?? [])
    .map((line) => {
      const item =
        receipt.item_snapshots?.[line.item_id] ??
        order.items.find((i) => i.id === line.item_id);
      return `${item?.name ?? "原商品"} ${line.quantity} ${item?.unit ?? ""}${line.location_id ? ` · 位置 #${line.location_id}` : ""}`;
    })
    .join("、");
}
function describeReceipt(order: ManagedOrder, receipt: Receipt) {
  const goods = receiptGoods(order, receipt);
  const ops =
    order.operations?.filter((op) => op.receipt_id === receipt.request_id) ??
    [];
  return [
    receipt.received_date,
    goods,
    ops.length
      ? ops.map((op) => syncLabels[op.status] ?? op.status).join("、")
      : "无关联入库操作",
    receipt.request_id.slice(0, 8),
  ]
    .filter(Boolean)
    .join(" · ");
}
function returnTargets(
  order: ManagedOrder,
  row: Receipt | undefined,
  ops: StockOperation[],
) {
  return (row?.lines ?? []).flatMap((line) => {
    const item =
      row?.item_snapshots?.[line.item_id] ??
      order.items.find((i) => i.id === line.item_id);
    if (!item?.product_id) return [];
    const productId = item.product_id;
    const operation = ops.find(
      (operation) => operation.item?.id === line.item_id,
    );
    const logs = operation?.evidence?.transaction;
    const stocks = Array.isArray(logs)
      ? [
          ...new Set(
            logs.flatMap((log) =>
              log?.stock_id && String(log.product_id) === String(productId)
                ? [String(log.stock_id)]
                : [],
            ),
          ),
        ]
      : [];
    return (stocks.length ? stocks : [undefined]).map((stockId) => ({
      itemId: line.item_id,
      productId,
      stockId,
      locationId: line.location_id ?? undefined,
      name: item.name,
    }));
  });
}

export default function OrderCorrections({
  order,
  focusAction,
  onChanged,
  onInventory,
}: {
  order: ManagedOrder;
  focusAction?: "replace_unreceived" | "cancel_remaining";
  onChanged: (released?: boolean) => Promise<void>;
  onInventory?: (
    productId: number,
    stockId?: string,
    locationId?: number,
  ) => void;
}) {
  const [action, setAction] = useState<string>(
    focusAction ?? "cancel_remaining",
  );
  const choices = order.items.filter((i) =>
    action === "replace_unreceived"
      ? (!focusAction || Number(i.remaining) > 0) &&
        !order.receipts.some(
          (r) => !r.voided && r.lines.some((line) => line.item_id === i.id),
        )
      : Number(i.remaining) > 0,
  );
  const initialItem =
    focusAction && choices.length === 1 ? choices[0] : undefined;
  const [item, setItem] = useState(initialItem?.id ?? "");
  const [receipt, setReceipt] = useState("");
  const [reason, setReason] = useState(
    focusAction === "replace_unreceived" ? "修改购买商品与 Grocy 关联" : "",
  );
  const [replacement, setReplacement] = useState<PurchaseItem[]>(
    initialItem && action === "replace_unreceived" ? [initialItem] : [],
  );
  const [inspection, setInspection] = useState<{
    operations: StockOperation[];
    guidance: string;
  }>();
  const { confirm, actionDialog } = useActionDialog();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const key = `beancount-ui.correction.${order.id}`;
  const [pending, setPending] = useState<Record<string, unknown> | null>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) || "null");
    } catch {
      return null;
    }
  });
  async function inspect() {
    setBusy(true);
    setMessage("");
    try {
      setInspection(
        await api(
          `/fulfillment/corrections/inspect?${new URLSearchParams({ order_id: order.id, receipt_id: receipt })}`,
        ),
      );
    } catch (e) {
      setMessage(reasonOf(e));
    } finally {
      setBusy(false);
    }
  }
  const currentItem = choices.find((i) => i.id === item);
  const currentReceipt = order.receipts.find((r) => r.request_id === receipt);
  const needsItem =
    action === "cancel_remaining" || action === "replace_unreceived";
  const receiptSummary = currentReceipt
    ? describeReceipt(order, currentReceipt)
    : "";
  const reasonTooShort = reason.trim().length < 3;
  function confirmation() {
    if (pending)
      return `核对原更正「${correctionNames[String(pending.action)] ?? "更正"}」的结果？依据：${pending.reason ?? ""}`;
    if (action === "cancel_remaining")
      return `取消 ${currentItem?.name} 剩余 ${currentItem?.remaining} ${currentItem?.unit} 的待收？付款及退款金额保持原记录。`;
    if (action === "replace_unreceived")
      return `将 ${currentItem?.name} × ${currentItem?.quantity} ${currentItem?.unit} 更正为 ${replacement[0]?.name} × ${replacement[0]?.quantity} ${replacement[0]?.unit}？分配金额 ${replacement[0]?.allocated_amount ?? "未指定"}，Grocy 关联从 ${currentItem?.product_id ?? "无"} 改为 ${replacement[0]?.product_id ?? "无"}。不重复记账，确认收货时才入库。`;
    if (action === "release")
      return `解除「${order.source.payee ?? ""} · ${order.source.narration ?? ""}」的收货管理？原购买和已作废的收货历史将保留。`;
    return `${correctionNames[action]}：${receiptSummary}。${action === "void_receipt" ? "将先核对并尝试撤销该批入库，已有后续操作时会停止。" : "将保存说明，实际退回商品需在库存页核对后扣减。"}`;
  }
  async function submit() {
    if (busy) return;
    if (!(await confirm(confirmation()))) return;
    setBusy(true);
    setMessage("");
    try {
      let clean: PurchaseItem | undefined;
      if (replacement[0]) {
        const r = replacement[0];
        clean = {
          id: r.id,
          name: r.name,
          quantity: r.quantity,
          unit: r.unit,
          product_id: r.product_id,
          instance_id: r.instance_id,
          factor: r.factor,
          stock_unit: r.stock_unit,
          purchase_unit_id: r.purchase_unit_id,
          stock_unit_id: r.stock_unit_id,
          unit_price: r.unit_price,
          allocated_amount: r.allocated_amount,
          currency: r.currency,
          price_confirmed: r.price_confirmed,
          default_location_id: r.default_location_id,
          default_best_before_days: r.default_best_before_days,
        };
      }
      const body = pending || {
        request_id: requestId(),
        order_id: order.id,
        action,
        reason,
        item_id: item,
        items_version: needsItem ? order.items_version : undefined,
        receipt_id: receipt,
        replacement: action === "replace_unreceived" ? clean : null,
      };
      localStorage.setItem(key, JSON.stringify(body));
      setPending(body);
      const result = await post<{ message: string }>(
        "/fulfillment/corrections",
        body,
      );
      setMessage(result.message);
      localStorage.removeItem(key);
      setPending(null);
      if (body.action !== "return_note") setInspection(undefined);
      setItem("");
      setReplacement([]);
      setReason("");
      await onChanged(body.action === "release");
    } catch (e) {
      if (
        e instanceof ApiError &&
        [409, 422].includes(e.status) &&
        (pending?.action ?? action) !== "void_receipt"
      ) {
        localStorage.removeItem(key);
        setPending(null);
      }
      setMessage(reasonOf(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      className="inventory-row"
      open={focusAction === "replace_unreceived" || undefined}
    >
      {actionDialog}
      <summary>
        {focusAction === "replace_unreceived"
          ? "修改商品与 Grocy 关联"
          : focusAction
            ? "取消剩余待收"
            : "取消、退货与误录更正"}
      </summary>
      {!focusAction && (
        <p className="muted small">
          仅退款和差价返还请使用结算与退款页，不扣库存。实际退货先核对批次，再在库存页执行对应消耗并保留说明。
        </p>
      )}
      {message && <Notice>{message}</Notice>}
      {pending && (
        <Notice tone="warn">
          原更正请求仍保留。请恢复原请求核对结果。
          <button disabled={busy} onClick={() => void submit()}>
            恢复原更正
          </button>
          <button
            disabled={busy}
            onClick={async () => {
              if (
                await confirm(
                  "已核对可能已经发生的库存撤销和本地更正？关闭此请求不会恢复任何库存。",
                )
              ) {
                localStorage.removeItem(key);
                setPending(null);
              }
            }}
          >
            核对后关闭
          </button>
        </Notice>
      )}
      <fieldset className="grocy-form" disabled={busy || !!pending}>
        {!focusAction && (
          <label>
            更正类型
            <select
              value={action}
              onChange={(e) => {
                setAction(e.target.value);
                setItem("");
                setReplacement([]);
                setReceipt("");
                setInspection(undefined);
              }}
            >
              <option value="cancel_remaining">取消商品剩余待收</option>
              <option value="replace_unreceived">
                更正商品与 Grocy 关联（未收货或已全部作废）
              </option>
              <option value="void_receipt">作废误录收货并核对入库撤销</option>
              <option value="return_note">记录实际退货核对说明</option>
              <option value="release">
                解除无有效收货的订单管理（保留历史）
              </option>
            </select>
          </label>
        )}
        {["cancel_remaining", "replace_unreceived"].includes(action) && (
          <label>
            商品
            <select
              value={item}
              onChange={(e) => {
                setItem(e.target.value);
                const i = order.items.find((i) => i.id === e.target.value);
                setReplacement(i ? [i] : []);
              }}
            >
              <option value="">请选择</option>
              {choices.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name} · 剩余 {i.remaining} {i.unit}
                </option>
              ))}
            </select>
          </label>
        )}
        {action === "replace_unreceived" && replacement.length > 0 && (
          <PurchaseItems
            singleItem
            items={replacement}
            autoCalculate={!pending}
            onChange={setReplacement}
            amount={order.items.length === 1 ? order.source.total : ""}
            currency={order.source.currency}
          />
        )}
        {["void_receipt", "return_note"].includes(action) && (
          <>
            <label>
              收货批次
              <select
                value={receipt}
                onChange={(e) => {
                  setReceipt(e.target.value);
                  setInspection(undefined);
                }}
              >
                <option value="">请选择</option>
                {order.receipts
                  .filter((r) => !r.voided)
                  .map((r) => (
                    <option key={r.request_id} value={r.request_id}>
                      {describeReceipt(order, r)}
                    </option>
                  ))}
              </select>
            </label>
            <button
              disabled={!receipt}
              className="ghost"
              onClick={() => void inspect()}
            >
              先核对关联批次与后续操作
            </button>
          </>
        )}
        {inspection && (
          <>
            <p>{receiptSummary}</p>
            <p>{inspection.guidance}</p>
            {action === "return_note" &&
              onInventory &&
              returnTargets(order, currentReceipt, inspection.operations).map(
                (t) => (
                  <button
                    type="button"
                    key={`${t.itemId}:${t.stockId}:${t.locationId}`}
                    onClick={() =>
                      onInventory(t.productId, t.stockId, t.locationId)
                    }
                  >
                    去库存核对 {t.name}
                    {t.stockId && ` · 批次 ${t.stockId}`}
                  </button>
                ),
              )}
            <OperationStatus
              operations={inspection.operations}
              title="该批次的库存操作"
            />
          </>
        )}
        <label>
          更正／核对依据
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        {needsItem && !currentItem && <small>请先选择要更正的商品。</small>}
        {reasonTooShort && <small>请填写至少 3 个字的更正依据。</small>}
        <button
          disabled={
            reasonTooShort ||
            (needsItem && !currentItem) ||
            (action === "replace_unreceived" && !replacement[0]?.name.trim()) ||
            (["void_receipt", "return_note"].includes(action) && !inspection)
          }
          onClick={() => void submit()}
        >
          {focusAction === "replace_unreceived"
            ? "保存商品与 Grocy 关联"
            : focusAction
              ? "确认取消待收"
              : "确认所选更正"}
        </button>
      </fieldset>
      {!focusAction &&
        order.corrections?.map((c, i) => (
          <p key={i}>
            {correctionNames[c.action] ?? c.action} · {c.reason}
          </p>
        ))}
    </details>
  );
}
