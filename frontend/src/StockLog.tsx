import { useState } from "react";
import { useReportResource } from "./statisticsData";
import { stockLogTime } from "./stockTime";
import { Empty, Notice } from "./ui";

interface LogPage {
  entries: Record<string, unknown>[];
  next_before: number | null;
  updated_at: string;
}
const actions: Record<string, string> = {
  purchase: "入库",
  consume: "消耗",
  "inventory-correction": "盘点调整",
  "product-opened": "开封",
  "transfer-from": "转出",
  "transfer-to": "转入",
  "stock-edit-old": "编辑前",
  "stock-edit-new": "编辑后",
};
export default function StockLog({
  product,
  unit,
  locations,
}: {
  unit?: string;
  locations?: { id: number; name: string }[];
  product: { id: number; name: string };
}) {
  return (
    <ProductLog
      key={product.id}
      product={product}
      unit={unit}
      locations={locations}
    />
  );
}

function ProductLog({
  product,
  unit,
  locations,
}: {
  product: { id: number; name: string };
  unit?: string;
  locations?: { id: number; name: string }[];
}) {
  const [cursors, setCursors] = useState<(number | null)[]>([null]);
  const before = cursors[cursors.length - 1];
  const params = new URLSearchParams();
  params.set("product_id", String(product.id));
  if (before !== null) params.set("before", String(before));
  const resource = useReportResource<LogPage>(`/grocy/stock-log?${params}`, "");
  const page = resource.data;
  const display = (value: unknown) =>
    value == null || value === "" ? "—" : String(value);
  function locationLabel(id: unknown) {
    return (
      locations?.find((l) => String(l.id) === String(id))?.name ?? display(id)
    );
  }
  function movement(row: Record<string, unknown>) {
    const kind = String(row.transaction_type).replaceAll("_", "-");
    if (!row.transaction_id || !["transfer-from", "transfer-to"].includes(kind))
      return locationLabel(row.location_id);
    const counterpart =
      kind === "transfer-from" ? "transfer-to" : "transfer-from";
    const peers =
      page?.entries.filter(
        (other) =>
          other.transaction_id === row.transaction_id &&
          other.stock_id === row.stock_id &&
          String(other.transaction_type).replaceAll("_", "-") === counterpart,
      ) ?? [];
    if (peers.length !== 1) return locationLabel(row.location_id);
    const pair = kind === "transfer-from" ? [row, peers[0]] : [peers[0], row];
    return pair.map((r) => locationLabel(r.location_id)).join(" → ");
  }
  return (
    <section className="panel stock-log" aria-label="服务端库存日志">
      <div className="stats-panel-head">
        <h3>{product.name} · 库存日志</h3>
        <button
          className="ghost"
          disabled={resource.loading}
          onClick={() => {
            if (cursors.length > 1) setCursors([null]);
            else resource.retry();
          }}
        >
          刷新日志
        </button>
      </div>
      <p className="muted">
        仅显示该产品在 Grocy
        和其他客户端产生的库存操作，不含子产品。按日志编号倒序，每页 100
        条。时间按服务端原值显示；历史范围以服务端保留的数据为准。
      </p>
      {resource.error && (
        <Notice tone="error">
          {resource.error}
          {page && "。以下为上次读取的日志，请刷新后核对。"}
        </Notice>
      )}
      {resource.loading && <p role="status">正在读取服务端日志…</p>}
      {page && (
        <>
          <p className="muted">
            第 {cursors.length} 页 · {page.entries.length} 条 · 读取于{" "}
            {new Date(page.updated_at).toLocaleString("zh-CN")}
          </p>
          {!page.entries.length && <Empty>没有符合条件的库存日志。</Empty>}
          <div
            className="data-table-scroll"
            tabIndex={0}
            aria-label="库存日志表格，可横向滚动"
          >
            <table>
              <thead>
                <tr>
                  {[
                    "操作日期",
                    "动作",
                    "数量",
                    "库位 / 批次",
                    "状态",
                    "详情",
                  ].map((s) => (
                    <th key={s}>{s}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {page.entries.map((row) => (
                  <tr key={String(row.id)}>
                    <td>
                      <span className="stock-log-time">
                        {stockLogTime(row) ?? "日期未知"}
                      </span>
                      <small>#{display(row.id)}</small>
                    </td>
                    <td>
                      {actions[
                        String(row.transaction_type).replaceAll("_", "-")
                      ] || display(row.transaction_type)}
                    </td>
                    <td>
                      {display(row.amount)} {unit}
                    </td>
                    <td>
                      {movement(row)}
                      <br />
                      {display(row.stock_id)}
                    </td>
                    <td>
                      {Number(row.undone) === 1
                        ? "已撤销"
                        : Number(row.undo_stock_id) > 0
                          ? "撤销记录 #" + row.undo_stock_id
                          : "已记录"}
                    </td>
                    <td>
                      <details>
                        <summary>完整字段 #{display(row.id)}</summary>
                        <dl>
                          {Object.entries(row).map(([key, value]) => (
                            <div key={key}>
                              <dt>{key}</dt>
                              <dd>
                                {typeof value === "object" && value !== null
                                  ? JSON.stringify(value)
                                  : display(value)}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      </details>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <div className="actions">
        <button
          className="ghost"
          disabled={resource.loading || cursors.length === 1}
          onClick={() => setCursors(cursors.slice(0, -1))}
        >
          上一页日志
        </button>
        <button
          className="ghost"
          disabled={resource.loading || !!resource.error || !page?.next_before}
          onClick={() => setCursors([...cursors, page!.next_before])}
        >
          下一页日志
        </button>
      </div>
    </section>
  );
}
