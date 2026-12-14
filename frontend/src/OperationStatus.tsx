import type { InventoryData } from "./Inventory";
import { useActionDialog } from "./useActionDialog";
import { Chip } from "./ui";
import { useState } from "react";
import { post } from "./api";
import { reasonOf } from "./api";
import { Notice } from "./ui";
import { stockOperationTime } from "./stockTime";

export interface StockOperation {
  id: string;
  status: string;
  error: string;
  evidence?: Record<string, unknown>;
  product_id?: number;
  action?: string;
  item?: { id?: string; name?: string; stock_unit?: string };
  stock_unit_id?: number;
  source_location_id?: number;
  receipt_id?: string;
  received_date?: string;
  payload?: Record<string, unknown>;
  open_target_location_id?: number | null;
  confirmed_at?: string;
  can_cancel_restored_preview?: boolean;
}
export function updateStockOperation(
  operations: StockOperation[],
  updated: StockOperation,
) {
  return operations.map((operation) =>
    operation.id === updated.id ? updated : operation,
  );
}

export const syncLabels: Record<string, string> = {
  pending: "待同步",
  sending: "正在发送 / 结果待确认",
  unknown: "结果待确认",
  failed: "明确未发送",
  success: "同步成功",
  conflict: "需要人工核对",
  undone: "远端已撤销",
  cancelled: "已停止操作",
  resolved: "已人工核实",
  undoing: "撤销结果待确认",
  draft: "尚未确认",
};
export const settledStatuses = new Set([
  "success",
  "undone",
  "cancelled",
  "resolved",
]);
export function needsSyncReview(status: string) {
  return !settledStatuses.has(status);
}
export function orderSyncLabel(operations: { status: string }[] = []): string {
  if (!operations.length) return "尚无库存操作";
  const unsettled = operations.filter((o) => needsSyncReview(o.status));
  if (unsettled.length)
    return `同步待处理 ${unsettled.length}/${operations.length}`;
  if (operations.every((o) => o.status === "success")) return "库存同步成功";
  return "库存操作已处理（含撤销或人工处理）";
}

export default function OperationStatus({
  operations,
  onChanged,
  title = "库存同步",
  anchor = false,
  inventory,
}: {
  operations: StockOperation[];
  onChanged?: (operation: StockOperation) => Promise<void>;
  title?: string;
  anchor?: boolean;
  inventory?: InventoryData;
}) {
  const { confirm, prompt, actionDialog } = useActionDialog();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function cancelRestoredPreview(id: string) {
    if (
      busy ||
      !(await confirm(
        "旧记录可能来自备份。请确认这笔操作只预览过，没有点过确认，也没有在其他设备上执行。取消只会关闭这条记录，不会撤销库存变动。",
        "取消旧预览",
        "我只预览过，取消这笔",
      ))
    )
      return;
    setBusy(true);
    setError("");
    try {
      const operation = await post<StockOperation>("/grocy/manual/cancel", {
        request_id: id,
        confirmed_preview_only: true,
      });
      await onChanged?.(operation);
    } catch (e) {
      setError(reasonOf(e));
    } finally {
      setBusy(false);
    }
  }
  async function resolve(id: string, applied: boolean) {
    if (busy) return;
    const reason = await prompt(
      "请填写人工核对依据（至少 10 字），说明远端日志、批次及原执行已停止的证据：",
    );
    if (
      !reason ||
      !(await confirm(
        applied
          ? "确认已经核实远端操作完整生效？这里只保存结论，不操作库存。"
          : "确认原执行已停止？这里只关闭追踪，不操作库存；已有库存需另行更正。",
      ))
    )
      return;
    setBusy(true);
    setError("");
    try {
      const operation = await post<StockOperation>(
        `/grocy/operations/${id}/resolve`,
        {
          reason,
          applied,
          original_stopped: true,
        },
      );
      await onChanged?.(operation);
    } catch (e) {
      setError(reasonOf(e));
    } finally {
      setBusy(false);
    }
  }
  async function action(id: string, retry = false) {
    if (busy) return;
    let body: Record<string, unknown> = {};
    if (retry) {
      const reason = await prompt(
        "仅在已核实原请求停止、没有任何入库时重发。查无日志本身不是证明；仍有重复入库风险。请填写核对依据（至少 10 字）：",
      );
      if (!reason) return;
      if (
        !(await confirm(
          "确认已核实原执行不会继续，且没有产生库存写入？系统将再次查日志，再沿用原编号发送。",
        ))
      )
        return;
      body = { reason, original_stopped: true, no_effect: true };
    }
    setBusy(true);
    setError("");
    try {
      const operation = await post<StockOperation>(
        `/grocy/operations/${id}/${retry ? "retry" : "check"}`,
        body,
      );
      await onChanged?.(operation);
    } catch (e) {
      setError(reasonOf(e));
    } finally {
      setBusy(false);
    }
  }
  function description(o: StockOperation) {
    const p = inventory?.products?.find(
      (p) => String(p.id) === String(o.product_id),
    );
    const product =
      p?.name || o.item?.name || (o.product_id ? "产品 #" + o.product_id : "");
    const payload = o.payload ?? {};
    const place = (id: unknown) =>
      id == null
        ? ""
        : (inventory?.locations?.find((l) => String(l.id) === String(id))
            ?.name ?? "位置 #" + id);
    const source = place(
      payload.location_id_from ?? payload.location_id ?? o.source_location_id,
    );
    const target = place(payload.location_id_to ?? o.open_target_location_id);
    const action =
      (
        {
          add: "入库",
          open: "开封",
          transfer: "转移",
          consume: "消耗",
        } as Record<string, string>
      )[o.action ?? ""] ?? "";
    const unit =
      inventory?.units?.find(
        (u) => String(u.id) === String(p?.qu_id_stock ?? o.stock_unit_id),
      )?.name ??
      o.item?.stock_unit ??
      "";
    return [
      product,
      action +
        (payload.amount != null ? " " + payload.amount + " " + unit : ""),
      source + (target ? " → " + target : ""),
      payload.stock_entry_id ? "批次 " + payload.stock_entry_id : "",
      o.received_date || (o.receipt_id && payload.purchased_date)
        ? "收货日期 " + (o.received_date ?? payload.purchased_date)
        : payload.purchased_date
          ? "购买日期 " + payload.purchased_date
          : "",
    ]
      .filter(Boolean)
      .join(" · ");
  }
  return (
    <section>
      {actionDialog}
      <h3>{title}</h3>
      {error && <Notice tone="error">{error}</Notice>}
      {!operations.length && <p className="muted">暂无库存操作。</p>}
      {operations.map((o) => {
        const summary = description(o);
        const operationTime = stockOperationTime(o.evidence);
        return (
          <article
            className="inventory-row"
            id={anchor ? "stock-op-" + o.id : undefined}
            key={o.id}
          >
            {summary && <strong>{summary}</strong>}
            {operationTime ? (
              <small>操作日期：{operationTime}</small>
            ) : o.confirmed_at ? (
              <small>
                提交时间：
                {new Date(o.confirmed_at).toLocaleString("zh-CN", {
                  timeZone: "Asia/Shanghai",
                })}
              </small>
            ) : (
              <small>操作日期未知</small>
            )}
            <Chip
              tone={
                o.status === "success"
                  ? "ok"
                  : o.status === "conflict"
                    ? "danger"
                    : "warn"
              }
            >
              {syncLabels[o.status] ?? o.status}
            </Chip>
            <small>操作编号 {o.id}</small>
            {o.error && <p>{o.error}</p>}
            {onChanged && o.status !== "draft" && (
              <div className="toolbar">
                {o.can_cancel_restored_preview && (
                  <button
                    disabled={busy}
                    className="ghost small"
                    onClick={() => void cancelRestoredPreview(o.id)}
                  >
                    取消旧预览
                  </button>
                )}
                {["unknown", "conflict", "undoing"].includes(o.status) && (
                  <>
                    <button
                      disabled={busy}
                      className="ghost small"
                      onClick={() => void resolve(o.id, true)}
                    >
                      记录人工核实成功
                    </button>
                    <button
                      disabled={busy}
                      className="ghost small"
                      onClick={() => void resolve(o.id, false)}
                    >
                      人工核对后停止
                    </button>
                  </>
                )}
                <button
                  disabled={busy}
                  className="ghost small"
                  onClick={() => void action(o.id)}
                >
                  核对最新日志与库存
                </button>
                {["unknown", "failed", "conflict", "sending"].includes(
                  o.status,
                ) && (
                  <button
                    disabled={busy}
                    className="ghost small"
                    onClick={() => void action(o.id, true)}
                  >
                    人工核实后重发
                  </button>
                )}
              </div>
            )}
            {o.evidence?.checked_at &&
            typeof o.evidence.checked_at === "number" ? (
              <small>
                最近核对：
                {new Date(o.evidence.checked_at * 1000).toLocaleString("zh-CN")}
              </small>
            ) : null}
            {Array.isArray(o.evidence?.transaction) && (
              <small>
                核对到 {o.evidence.transaction.length} 条远端流水 ·{" "}
                {o.evidence.transaction
                  .map(
                    (r: { id?: number; stock_id?: string }) =>
                      "#" + r.id + (r.stock_id ? " 批次 " + r.stock_id : ""),
                  )
                  .join("、")}
              </small>
            )}
            <details>
              <summary>核对证据</summary>
              <pre className="changes">
                {JSON.stringify(o.evidence ?? {}, null, 2)}
              </pre>
            </details>
          </article>
        );
      })}
    </section>
  );
}
