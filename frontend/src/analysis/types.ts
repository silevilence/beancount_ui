import type { ModelConfig } from "../ModelSettings";
import { shiftDay } from "../format";

export const prefix = "/ai/analysis";
export interface Options {
  model: ModelConfig;
  today: string;
  currency: string;
  currencies: string[];
  revision: string;
  stale: boolean;
}
export interface Term {
  field: "merchant" | "narration" | "transaction_memo" | "posting_memo";
  op:
    | "equals"
    | "contains"
    | "excludes"
    | "starts_with"
    | "ends_with"
    | "is_empty"
    | "in"
    | "any_contains";
  word: string;
}
export interface Scope {
  memo?: "off" | "local" | "read";
  conditions?: Term[][];
  compare_period?: boolean;
  mode: "summary" | "deep";
  start: string;
  end: string;
  currency: string;
  protect: boolean;
  share_amounts: boolean;
  hide_merchant: boolean;
  hide_note: boolean;
}
export function halfYear(today: string) {
  const month = today.slice(0, 7) + "-01";
  const start = new Date(month + "T00:00:00Z");
  start.setUTCMonth(start.getUTCMonth() - 6);
  return { start: start.toISOString().slice(0, 10), end: shiftDay(month, -1) };
}
export function defaultScope({ today, currency }: Options): Scope {
  return {
    ...halfYear(today),
    currency,
    mode: "summary",
    protect: true,
    share_amounts: false,
    hide_merchant: false,
    hide_note: false,
  };
}
export const modeName = (scope: Scope) =>
  scope.mode === "deep" ? "深度分析" : "汇总分析";
export const guardName = (scope: Scope) =>
  scope.protect ? "金额保护已开启" : "金额保护已关闭";
export const interval = (s: Scope) =>
  s.start.replaceAll("-", ".") +
  " – " +
  s.end.replaceAll("-", ".") +
  " · " +
  s.currency;
export interface Payload {
  model: string;
  messages: Array<{ role: string; content: string | null }>;
  tools: unknown[];
}
export interface Preview {
  confirmation?: boolean;
  condition_label?: string;
  question: string;
  time_limit: number;
  ticket: string;
  sequence: number;
  revision: string;
  stale: boolean;
  limit: number;
  request: Payload;
}
export const duration = (seconds: number) =>
  seconds % 60 === 0 ? seconds / 60 + " 分钟" : seconds + " 秒";
export interface Step {
  label: string;
  ok: boolean;
  reason?: string;
  duration_ms?: number;
}
export interface ToolDetail {
  message?: string;
  name: string;
  arguments: Record<string, string>;
  result: Record<string, unknown>;
}
export type Activity = Record<number, ToolDetail & { batch: number }>;
export interface ReportTurn {
  elapsed_ms?: number;
  answer?: string;
  local_only?: boolean;
  facts?: Array<
    Finding & {
      month: string;
      account: string;
      merchant: string;
      condition?: string;
    }
  >;
  blocks: Block[];
  sources: Record<string, Source>;
  question: string;
  steps: Step[];
  warnings: string[];
  empty: boolean;
}
export const calculations: Record<string, string> = {
  sum: "合计",
  mean: "平均值",
  max: "最高值",
  min: "最低值",
  median: "中位数",
  stddev: "总体标准差",
  difference: "首末差额",
  share: "最高占比",
  growth: "首末增幅",
  mom: "月环比",
  yoy: "月同比",
  rank: "排行",
  trend: "趋势",
  recurring: "周期记录",
  anomaly: "异常核对",
  contribution: "增长来源",
  compare: "首末对比",
  concentration: "集中度",
  volatility: "波动",
};
export const fields = { income: "收入", expenses: "支出", net: "结余" };
export type Field = keyof typeof fields;
export const groups = {
  day: "每日",
  week: "每周",
  month: "月度",
  account: "科目",
  merchant: "商家",
  narration: "摘要",
  transaction_memo: "交易备注",
  posting_memo: "分录备注",
  transactions: "分录",
};
export type Group = keyof typeof groups;
export function labelText(group: Group, label: string) {
  if (!label) return "未填写";
  return group === "account"
    ? label.replace(/^(?:Expenses|Income):/, "")
    : label;
}
export type Values = Record<Field, string>;
export interface Row extends Values {
  label: string;
  account?: string;
  merchant?: string;
  narration?: string;
  posting_memo?: string;
  transaction_memo?: string;
}
export interface Source {
  spec: {
    group: Group;
    account: string;
    merchant: string;
    condition?: string;
    month: string;
  };
  rows: Row[];
  totals: Values | null;
  query: string;
  truncated: boolean;
  details: Row[];
  more_details: boolean;
}
export interface Comparison {
  label: string;
  first: string;
  last: string;
  difference: string;
  growth: string | null;
  contribution: string | null;
}
export interface PurchasePeriod {
  start: string;
  end: string;
  count: number;
  per_30_days: string;
  mean?: string | null;
  median?: string | null;
}
export type LocalCalculation =
  | { periods: PurchasePeriod[] }
  | {
      reduction: number;
      matched?: boolean;
      start: string;
      end: string;
      expense: string;
      baseline_net: string;
      simulated_net: string;
    }
  | {
      selection: "category" | "receipt";
      receipt?: {
        row: number;
        merchant: string;
        accounts: string[];
      } | null;
      date: string;
      user_mentioned_once: boolean;
      baseline_net: string;
      simulated_net: string;
      baseline_rank: number;
      simulated_rank: number;
      baseline_anomaly: boolean | null;
      simulated_anomaly: boolean | null;
    };
export interface Finding {
  matched_net?: boolean;
  local?: LocalCalculation | null;
  top_amount?: string | null;
  top_currency?: string;
  operation: string;
  observation: string;
  field: Field;
  labels: string[];
  fastest_growth?: string[];
  unit: string;
  value: string | null;
  rows: Comparison[];
}
export type ChartBlock = {
  kind: "line" | "bar" | "pie";
  field: Field | "both";
  dataset: string;
};
export type Block =
  | ChartBlock
  | { kind: "table"; dataset: string }
  | { kind: "metric"; dataset: string }
  | { kind: "section"; dataset: string; finding: Finding; advice: string };
export interface Report {
  generated_at?: string;
  revision: string;
  stale: boolean;
  today: string;
  scope: Scope;
  turns: ReportTurn[];
}
export interface Saved {
  id: string;
  title: string;
  saved_at: string;
}
export interface Archive extends Saved {
  report: Report;
}
export interface Result {
  ticket: string;
  sequence: number;
  limit: number;
  steps: Step[];
  activity?: Record<number, ToolDetail>;
  note: string;
  request: Payload | null;
  phase: "running" | "clarification" | "error" | "ready";
  report: Report | null;
}
