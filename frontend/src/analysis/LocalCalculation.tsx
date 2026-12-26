import { amount } from "./Charts";
import type { Finding, PurchasePeriod } from "./types";

const titles: Record<string, string> = {
  purchase_frequency: "消费频率",
  purchase_size: "单次消费",
  expense_share: "同期支出占比",
  simulate_budget: "预算模拟",
  exclude_expense: "排除支出模拟",
};

export function analysisTitle(f: Finding) {
  return titles[f.operation];
}

function period(p: { start: string; end: string }) {
  return p.start === p.end ? p.start : p.start + " 至 " + p.end;
}

export function analysisSummary(f: Finding) {
  if (f.operation === "expense_share")
    return (f.value === null ? "" : f.value + "% · ") + f.observation;
  const data = f.local;
  if (!data || "periods" in data || f.value === null) return f.observation;
  const value = amount(f.value, f.unit);
  if ("reduction" in data && data.matched && f.operation === "exclude_expense")
    return "假设排除匹配净支出 " + value;
  if ("reduction" in data)
    return "预算调低 " + data.reduction + "% · 预计节省 " + value;
  const label =
    data.selection === "receipt" ? data.date + " 单笔" : f.labels[0] + " 整类";
  return label + " · 假设排除 " + value;
}

function PeriodRow({ row, unit }: { row: PurchasePeriod; unit: string }) {
  const cost = (n: string | null | undefined) =>
    n == null ? "—" : amount(n, unit);
  return (
    <div className="ar-period">
      <span>{period(row)}</span>
      <div>
        {row.count} 笔 · 每 30 天约 {row.per_30_days} 笔
      </div>
      {row.mean !== undefined && (
        <div>
          笔均 {cost(row.mean)} · 中位数 {cost(row.median)}
        </div>
      )}
    </div>
  );
}

function flag(anomaly: boolean | null) {
  return anomaly === null ? "月份不足" : anomaly ? "异常" : "未见异常";
}

export function LocalDetails({ finding: f }: { finding: Finding }) {
  const d = f.local;
  if (!d) return null;
  if ("periods" in d) {
    const [first, ...rest] = d.periods;
    const last = rest.pop();
    return (
      <div className="ar-local">
        {first && <PeriodRow row={first} unit={f.unit} />}
        {!!rest.length && (
          <details>
            <summary>查看中间 {rest.length} 个时段</summary>
            {rest.map((p) => (
              <PeriodRow key={p.start} row={p} unit={f.unit} />
            ))}
          </details>
        )}
        {last && <PeriodRow row={last} unit={f.unit} />}
        <p>
          按实际天数折算。同笔支出合并，净额为正才计入，单独退款不算购买。
          {f.operation === "purchase_size" &&
            "中位数按金额排序，奇数笔取中间一笔，偶数笔取中间两笔的平均值。"}
          记账笔数不能证明就餐次数或商品单价。
        </p>
      </div>
    );
  }
  return (
    <div className="ar-local">
      {"selection" in d && d.receipt && (
        <p>
          本次查询第 {d.receipt.row} 行 · {d.receipt.merchant || "未填写商家"} ·{" "}
          {d.receipt.accounts.join("、")}
        </p>
      )}
      {"reduction" in d ? (
        <p>
          {period(d)} · {d.matched ? "匹配净支出" : "科目净支出"}{" "}
          {amount(d.expense, f.unit)}，其余收支不变。
          {d.matched &&
            "只调整匹配的支出分录，含匹配退款。结余按同期全部收支计算。"}
        </p>
      ) : (
        <p>
          {d.user_mentioned_once
            ? "提问中提到一次性支出，请核对选择。"
            : "是否属于一次性支出尚未确认。"}
          {d.selection === "receipt"
            ? "仅排除这笔交易中选中的支出，其他退款保留。"
            : "排除该月整个科目的净支出，含该月退款。"}
        </p>
      )}
      <dl>
        <div>
          <dt>原结余</dt>
          <dd>{amount(d.baseline_net, f.unit)}</dd>
        </div>
        <div>
          <dt>模拟结余</dt>
          <dd>{amount(d.simulated_net, f.unit)}</dd>
        </div>
      </dl>
      {"selection" in d && (
        <>
          <p>
            月结余排名（从高到低）第 {d.baseline_rank} → 第 {d.simulated_rank}
          </p>
          <p>
            结余异常核对 · {flag(d.baseline_anomaly)} →{" "}
            {flag(d.simulated_anomaly)}
          </p>
        </>
      )}
      <p>仅作模拟，未修改账本。</p>
    </div>
  );
}
