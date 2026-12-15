export const receiptLabel: Record<string, string> = {
  pending: "待收货",
  partial: "部分收货",
  received: "已收货",
  cancelled: "已取消",
};

export function grocyLabel(ids: (number | null)[]) {
  const linked = ids.filter((id) => id != null);
  if (!linked.length) return "未关联 Grocy";
  const prefix = linked.length === ids.length ? "" : "部分关联 ";
  return prefix + "Grocy #" + [...new Set(linked)].join("、#");
}
