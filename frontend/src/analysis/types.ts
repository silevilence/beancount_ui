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
export interface Scope {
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
  ticket: string;
  sequence: number;
  revision: string;
  stale: boolean;
  limit: number;
  request: Payload;
}
export interface Step {
  label: string;
  ok: boolean;
}
export interface ReportTurn {
  question: string;
  steps: Step[];
  warnings: string[];
  empty: boolean;
}
export interface Report {
  revision: string;
  stale: boolean;
  today: string;
  scope: Scope;
  turns: ReportTurn[];
}
export interface Result {
  ticket: string;
  sequence: number;
  limit: number;
  steps: Step[];
  note: string;
  request: Payload;
  phase: "running" | "clarification" | "error" | "ready";
  report: Report | null;
}
