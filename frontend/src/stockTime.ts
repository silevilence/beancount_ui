// Grocy timestamps may have no time zone. Keep the server's calendar date.
export function stockLogTime(row: Record<string, unknown>) {
  for (const value of [row.row_created_timestamp, row.transaction_date]) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
}

export function stockOperationTime(evidence?: Record<string, unknown>) {
  for (const rows of [
    evidence?.transaction,
    evidence?.response,
    evidence?.matches,
  ]) {
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const time = stockLogTime(row);
      if (time) return time;
    }
  }
}
