import { useRef, useState, useEffect, useLayoutEffect } from "react";
import type { InventoryData, Product, StockEntry } from "./Inventory";
import { nameOf } from "./Inventory";
import { ApiError, post } from "./api";
import { requestId } from "./requestId";
import { reasonOf } from "./api";
import { shanghaiToday } from "./format";
import { expiryDate } from "./receiptDraft";
import { Notice } from "./ui";
import OperationStatus, { type StockOperation } from "./OperationStatus";

function defaultAmount(product: Product, action: string) {
  // Grocy stores quick action quantities in stock units, matching this form.
  const value =
    action === "consume"
      ? product.quick_consume_amount
      : action === "open"
        ? product.quick_open_amount
        : undefined;
  return Number.isFinite(Number(value)) && Number(value) > 0
    ? String(value)
    : "1";
}

export default function StockActionEditor({
  product,
  data,
  entries,
  onChanged,
  onPreviewCancelled,
  onLockChange,
  history,
  batchAction,
  initialStockId,
  initialLocationId,
}: {
  batchAction?: { action: string; stockId: string; locationId: number };
  initialStockId?: string;
  initialLocationId?: number;
  product: Product;
  data: InventoryData;
  entries: StockEntry[];
  history?: StockOperation[];
  onChanged: () => Promise<void>;
  onPreviewCancelled?: (operation: StockOperation) => void;
  onLockChange?: (locked: boolean) => void;
}) {
  const key = `beancount-ui.stock.pending.${data.instance_id}.${product.id}`;
  const [pending, setPending] = useState<{
    body: Record<string, unknown>;
    preview?: StockOperation;
    uncertain?: boolean;
  } | null>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) || "null");
    } catch {
      return null;
    }
  });
  const saved = pending?.body;
  const [action, setAction] = useState(() =>
    saved
      ? String(saved.action)
      : initialStockId ||
          initialLocationId ||
          entries.some((e) => Number(e.amount) > 0)
        ? "consume"
        : "add",
  );
  const [amount, setAmount] = useState(() =>
    String(saved?.amount ?? defaultAmount(product, action)),
  );
  const [stockId, setStockId] = useState(
    String(saved?.stock_id ?? initialStockId ?? ""),
  );
  // Empty means automatic; only an explicit user choice pins the source location.
  const [location, setLocation] = useState(
    String(
      saved?.location_id ??
        initialLocationId ??
        entries.find((e) => e.stock_id === initialStockId)?.location_id ??
        "",
    ),
  );
  const [target, setTarget] = useState(String(saved?.target_location_id ?? ""));
  const [price, setPrice] = useState(String(saved?.price ?? ""));
  const [date, setDate] = useState(() =>
    String(saved?.purchased_date ?? shanghaiToday()),
  );
  // Undefined follows product defaults; an explicit value (including blank) is manual.
  const [manualExpiry, setManualExpiry] = useState<string | undefined>(
    saved?.best_before_date ? String(saved.best_before_date) : undefined,
  );
  const expiry =
    manualExpiry ?? expiryDate(date, product.default_best_before_days);
  const [independent, setIndependent] = useState(
    saved?.independent_purchase === true,
  );
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const locked = busy || Boolean(pending);
  useLayoutEffect(() => {
    onLockChange?.(locked);
    return () => onLockChange?.(false);
  }, [locked, onLockChange]);
  const [error, setError] = useState("");
  const [cancelled, setCancelled] = useState(false);
  const [result, setResult] = useState<StockOperation>();
  const pendingId = pending?.preview?.id ?? saved?.request_id;
  const previous = history?.find((o) => o.id === pendingId);
  const known =
    previous && previous.status !== "draft" ? previous : pending?.preview;
  const restored = known?.can_cancel_restored_preview && !pending?.uncertain;
  useEffect(() => {
    // A different tab or the history panel may already have closed this preview.
    if (busy || !pending || !known || known.status === "draft" || restored)
      return;
    persist(null);
    setError("");
    if (known.evidence?.cancelled_preview) setCancelled(true);
    else setResult(known);
  }, [busy, pending, known, restored]);
  useEffect(() => {
    if (!batchAction || pending || running.current) return;
    setAction(batchAction.action);
    setStockId(batchAction.stockId);
    setLocation(String(batchAction.locationId));
    setTarget("");
    setAmount(defaultAmount(product, batchAction.action));
    setError("");
  }, [batchAction]);
  const availableEntries = entries.filter(
    (entry) =>
      Number(entry.amount) > 0 && (action !== "open" || !Number(entry.open)),
  );
  const locations =
    action === "add"
      ? data.locations
      : data.locations.filter((l) =>
          availableEntries.some((e) => String(e.location_id) === String(l.id)),
        );
  const openedLocation =
    action === "consume"
      ? availableEntries.find(
          (entry) =>
            Number(entry.open) &&
            locations.some((l) => String(l.id) === String(entry.location_id)),
        )?.location_id
      : undefined;
  const defaultLocation =
    openedLocation ??
    locations.find((l) => String(l.id) === String(product.location_id))?.id ??
    locations[0]?.id;
  const selectedLocation = locations.some((l) => String(l.id) === location)
    ? location
    : String(defaultLocation ?? "");
  const batches = availableEntries.filter(
    (e) => String(e.location_id) === selectedLocation,
  );
  const selectedStockId = batches.some((e) => e.stock_id === stockId)
    ? stockId
    : action === "open" && batches.length === 1
      ? batches[0].stock_id
      : "";
  // Grocy returns entries in next-use order. Pin the resolved batch when filling
  // its full quantity so a later preview cannot spread that amount across batches.
  const quantityBatch = selectedStockId
    ? batches.find((entry) => entry.stock_id === selectedStockId)
    : batches[0];
  const missingRequestedBatch =
    action !== "add" &&
    Boolean(stockId) &&
    !batches.some((entry) => entry.stock_id === stockId);
  const canPreview =
    !missingRequestedBatch &&
    Boolean(selectedLocation) &&
    (action !== "open" || Boolean(selectedStockId));
  const available = selectedStockId
    ? Number(quantityBatch?.amount ?? 0)
    : batches.reduce((sum, e) => sum + Number(e.amount), 0);
  const validAmount =
    Number.isFinite(Number(amount)) &&
    Number(amount) > 0 &&
    (action === "add" || Number(amount) <= available);
  const validTarget =
    action !== "transfer" ||
    data.locations.some(
      (l) => String(l.id) === target && target !== selectedLocation,
    );
  const validPrice =
    price.trim() !== "" && Number.isFinite(Number(price)) && Number(price) >= 0;
  const validAdd =
    action !== "add" || Boolean(date && expiry && validPrice && independent);
  function persist(p: typeof pending) {
    if (p) localStorage.setItem(key, JSON.stringify(p));
    else localStorage.removeItem(key);
    setPending(p);
  }
  async function run(fn: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    setCancelled(false);
    try {
      await fn();
    } catch (e) {
      setError(reasonOf(e));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  async function preview() {
    await run(async () => {
      const body = pending?.body || {
        request_id: requestId(),
        instance_id: data.instance_id,
        product_id: Number(product.id),
        action,
        amount,
        stock_id: action === "add" ? "" : selectedStockId,
        location_id: Number(selectedLocation),
        target_location_id: target ? Number(target) : null,
        price: price || null,
        purchased_date: action === "add" ? date : null,
        best_before_date: action === "add" ? expiry || null : null,
        currency: data.currency,
        independent_purchase: independent,
      };
      let previewResult: StockOperation;
      try {
        previewResult = await post<StockOperation>(
          "/grocy/manual/preview",
          body,
        );
      } catch (e) {
        if (
          !pending?.uncertain &&
          e instanceof ApiError &&
          [409, 422].includes(e.status)
        )
          persist(null);
        else persist(pending ?? { body });
        throw e;
      }
      if (previewResult.status === "cancelled") {
        persist(null);
        onPreviewCancelled?.(previewResult);
        setError("此预览已取消，请重新填写");
        return;
      }
      persist({ body, preview: previewResult, uncertain: pending?.uncertain });
    });
  }
  async function cancelPreview() {
    await run(async () => {
      let closed: StockOperation;
      try {
        closed = await post<StockOperation>("/grocy/manual/cancel", {
          request_id: pendingId,
          ...(restored && { confirmed_preview_only: true }),
        });
      } catch (e) {
        // The server may have restarted while this preview was on screen.
        if (e instanceof ApiError && e.status === 409) await onChanged();
        throw e;
      }
      persist(null);
      setCancelled(true);
      onPreviewCancelled?.(closed);
    });
  }
  return (
    <section className="inventory-row">
      <h3>日常库存操作</h3>
      <p className="muted small">
        使用库存单位；不会生成 Beancount 账务。订单采购请在订单页确认收货。
      </p>
      {error && <Notice tone="error">{error}</Notice>}
      {cancelled && <p role="status">预览已取消，可直接修改后重新预览。</p>}
      {result && history?.some((op) => op.id === result.id) ? (
        <a href={"#stock-op-" + result.id}>查看本次库存操作</a>
      ) : (
        result && (
          <OperationStatus
            inventory={data}
            operations={[result]}
            onChanged={async (operation) => {
              setResult((current) =>
                current?.id === operation.id ? operation : current,
              );
              await onChanged();
            }}
          />
        )
      )}
      {!pending && (
        <fieldset className="grocy-form" disabled={busy}>
          <label>
            库存动作
            <select
              value={action}
              onChange={(e) => {
                setAction(e.target.value);
                setAmount(defaultAmount(product, e.target.value));
                setStockId("");
                if (e.target.value === "consume") setLocation("");
                else if (e.target.value === "add")
                  setLocation(String(product.location_id));
              }}
            >
              <option value="consume">消耗</option>
              <option value="open">开封</option>
              <option value="transfer">转移</option>
              <option value="add">手动入库</option>
            </select>
          </label>
          <div className="stock-amount-field">
            <label>
              数量（{nameOf(data.units, product.qu_id_stock)}）
              <input
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </label>
            {!validAmount && (
              <small role="status">
                {Number(amount) > available && action !== "add"
                  ? "此位置或批次可用 " +
                    available +
                    " " +
                    nameOf(data.units, product.qu_id_stock)
                  : "请填写大于零的数量"}
              </small>
            )}
            {(action === "consume" || action === "open") && (
              <button
                type="button"
                className="ghost"
                disabled={!quantityBatch}
                title="填写当前批次全部数量；未选批次时选定默认批次"
                onClick={() => {
                  if (!quantityBatch) return;
                  setAmount(String(quantityBatch.amount));
                  setStockId(quantityBatch.stock_id);
                  setLocation(selectedLocation);
                }}
              >
                {action === "consume" ? "用完这批" : "开封这批"}
                {quantityBatch
                  ? " " +
                    quantityBatch.amount +
                    " " +
                    nameOf(data.units, product.qu_id_stock)
                  : ""}
              </button>
            )}
          </div>
          <label>
            {action === "add" ? "入库位置" : "来源位置"}
            <select
              value={selectedLocation}
              onChange={(e) => {
                setLocation(e.target.value);
                setStockId("");
              }}
            >
              {!locations.length && <option value="">无可操作库存位置</option>}
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
          {action !== "add" && (
            <>
              <label>
                批次（开封必须选择）
                <select
                  value={selectedStockId}
                  onChange={(e) => {
                    setStockId(e.target.value);
                    if (e.target.value) setLocation(selectedLocation);
                  }}
                >
                  <option value="">
                    {missingRequestedBatch
                      ? "原批次已不可用，请重新选择"
                      : action === "open"
                        ? "请选择未开封批次"
                        : action === "consume"
                          ? "自动选择（已开封优先）"
                          : "由 Grocy 按顺序选择"}
                  </option>
                  {batches.map((e) => (
                    <option key={e.id} value={e.stock_id}>
                      {e.stock_id} · {e.amount} · {e.best_before_date} ·{" "}
                      {Number(e.open) ? "已开封" : "未开封"}
                    </option>
                  ))}
                </select>
              </label>
              <p className="muted small">
                操作日期由 Grocy
                按当前服务时间记录；这些接口不支持回填历史日期。
              </p>
              {action === "open" && (
                <p className="muted small">
                  若产品已启用开封后自动转移，Grocy
                  会将本次开封的数量移至默认消耗位置
                  {product.default_consume_location_id
                    ? "「" +
                      nameOf(
                        data.locations,
                        Number(product.default_consume_location_id),
                      ) +
                      "」"
                    : ""}
                  。
                </p>
              )}
            </>
          )}
          {action === "transfer" && (
            <label>
              目标位置
              <select
                aria-label="目标位置"
                aria-describedby={
                  !validTarget ? "transfer-target-help" : undefined
                }
                value={target}
                onChange={(e) => setTarget(e.target.value)}
              >
                <option value="">请选择</option>
                {data.locations
                  .filter((l) => String(l.id) !== selectedLocation)
                  .map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
              </select>
              {!validTarget && (
                <small id="transfer-target-help">
                  请选择与来源不同的目标位置
                </small>
              )}
            </label>
          )}
          {action === "add" && (
            <>
              <label>
                购买日期
                <input
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
              </label>
              <label>
                保质期日期
                <input
                  type="date"
                  value={expiry}
                  onChange={(e) => setManualExpiry(e.target.value)}
                />
              </label>
              <label>
                每库存单位价格（{data.currency}）
                <input
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                />
              </label>
              {!validPrice && <small>请填写单位价格，可填 0</small>}
              {!expiry && <small>请选择到期日或勾选不过期</small>}
              <label>
                <input
                  type="checkbox"
                  checked={expiry === "2999-12-31"}
                  onChange={(e) =>
                    setManualExpiry(e.target.checked ? "2999-12-31" : "")
                  }
                />
                不过期
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={independent}
                  onChange={(e) => setIndependent(e.target.checked)}
                />
                本次入库与订单收货无关，不会对同一采购重复入库
              </label>
            </>
          )}
          <button
            disabled={!canPreview || !validAmount || !validTarget || !validAdd}
            onClick={() => void preview()}
          >
            预览库存动作
          </button>
        </fieldset>
      )}
      {pending && (
        <>
          <h4>{pending.preview ? "本次操作预览" : "等待读取原预览"}</h4>
          <p>
            {product.name} ·{" "}
            {
              {
                consume: "消耗",
                open: "开封",
                transfer: "转移",
                add: "手动入库",
              }[String(pending.body.action)]
            }{" "}
            {String(pending.body.amount)}{" "}
            {nameOf(data.units, product.qu_id_stock)}
          </p>
          <p>
            位置：{nameOf(data.locations, Number(pending.body.location_id))}
            {pending.body.action === "transfer" && (
              <>
                {" "}
                →{" "}
                {nameOf(
                  data.locations,
                  Number(pending.body.target_location_id),
                )}
              </>
            )}
          </p>
          {pending.preview?.open_target_location_id != null && (
            <p>
              开封后自动转移至：
              {nameOf(data.locations, pending.preview.open_target_location_id)}
            </p>
          )}
          {pending.body.stock_id ? (
            <p>批次：{String(pending.body.stock_id)}</p>
          ) : pending.body.action === "consume" ? (
            <p>批次自动选择：所选位置内优先消耗已开封库存</p>
          ) : (
            <p>批次由 Grocy 选择</p>
          )}
          {pending.body.action === "add" && (
            <p>
              购买日期：{String(pending.body.purchased_date)}；保质期：
              {pending.body.best_before_date === "2999-12-31"
                ? "不过期"
                : String(pending.body.best_before_date ?? "待填写")}
              ；每库存单位 {String(pending.body.price ?? "待填写")}{" "}
              {String(pending.body.currency)}
            </p>
          )}
          {restored ? (
            <p>
              旧记录可能来自备份。仅在确定从未确认这笔操作时取消。取消不会撤销已有库存变动。
            </p>
          ) : (
            <p>确认后只执行一次。结果未知时先核对，不自动重发。</p>
          )}
          <div className="toolbar">
            {!restored && (
              <button
                disabled={busy}
                className="ghost"
                onClick={() => void preview()}
              >
                恢复原预览
              </button>
            )}
            {pending.preview && !restored && (
              <button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    persist({ ...pending, uncertain: true });
                    const r = await post<StockOperation>(
                      "/grocy/manual/commit",
                      { request_id: pending.preview!.id },
                    );
                    setResult(r);
                    persist(null);
                    await onChanged();
                  })
                }
              >
                确认库存操作
              </button>
            )}
            {(pending.preview || restored) && !pending.uncertain && (
              <button
                className="ghost"
                disabled={busy}
                onClick={() => void cancelPreview()}
              >
                {restored ? "我只预览过，取消这笔" : "取消库存预览"}
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
