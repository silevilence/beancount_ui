export interface Diagnostic {
  file: string;
  line: number;
  message: string;
}
export interface PostingLine {
  account: string;
  amount: string | null;
  currency: string;
  note: string;
  source_index?: number | null;
  price?: { kind: "unit" | "total"; amount: string; currency: string } | null;
}
export interface EntryCompletions {
  payees: string[];
  narrations: string[];
  currencies: string[];
  tags: string[];
  links: string[];
}
export interface PostingEntry {
  date: string;
  payee: string;
  narration: string;
  note: string;
  postings: PostingLine[];
}
export interface Transaction {
  grocy_product_ids?: (number | null)[];
  metadata?: Record<string, string>;
  related_order?: {
    key: string;
    date: string;
    payee: string;
    narration: string;
    note: string;
    total: string;
    currency: string;
    file: string;
    line: number;
    raw: string;
  } | null;
  id: string;
  date: string;
  payee: string;
  narration: string;
  kind: string;
  tags: string[];
  postings: {
    account: string;
    amount: string;
    currency: string;
    note?: string;
  }[];
  file: string;
  line: number;
  raw: string;
  simple: boolean;
  posting_form?: PostingEntry | null;
  readonly: boolean;
  note: string;
}
export interface Journal {
  day_count?: number;
  completions?: EntryCompletions;
  identity?: string;
  date: string;
  revision: string;
  view_revision: string;
  stale: boolean;
  errors: Diagnostic[];
  transactions: Transaction[];
  expenses: Record<string, string>;
  income: Record<string, string>;
  accounts: { name: string; currencies: string[] }[];
  sync: string;
}
export interface LedgerStatus {
  entry: string;
  version: string;
  revision: string;
  writable: boolean;
  errors: Diagnostic[];
  files: string[];
  include_graph: Record<string, string[]>;
  unreferenced: string[];
  entry_count: number;
  accounts: string[];
  git: {
    repository: boolean;
    branch?: string;
    commit?: string;
    changes?: string[];
    sync: string;
  };
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

/** 错误文本：使用 Error 的 message（含服务端 detail），避免界面出现 "Error: " 前缀。 */
export function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

let accessToken = "";
export function setAccessToken(token: string) {
  accessToken = token;
}

export async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const headers = new Headers(options?.headers);
  if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
  const response = await fetch(
    `/api${path}`,
    accessToken ? { ...options, headers } : options,
  );
  const data = await response.json();
  if (!response.ok)
    throw new ApiError(
      typeof data.detail === "string"
        ? data.detail
        : JSON.stringify(data.detail),
      response.status,
    );
  return data as T;
}

export async function post<T>(path: string, body: unknown = {}): Promise<T> {
  return api<T>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
