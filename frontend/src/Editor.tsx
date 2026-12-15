import { useActionDialog } from "./useActionDialog";
import { normalizeAmount } from "./amounts";
import RecordFields from "./RecordFields";
import TextComplete from "./TextComplete";
import RawEditor from "./RawEditor";
import Finance, { type FinanceForm } from "./Finance";
import type { InventoryData } from "./Inventory";
import { PurchaseSummary } from "./PurchaseItems";
import PurchaseItems, { type PurchaseItem } from "./PurchaseItems";
import type { DraftItem } from "./BatchEditor";
import QuickFill from "./QuickFill";
import HistoryFill from "./HistoryFill";
import { captureFill } from "./fillTemplates";
import SplitFields from "./SplitFields";
import PostingFields, { blankPosting } from "./PostingFields";
import {
  businessNames,
  businessKind,
  defaultEntryMode,
  carryTemplateValues,
  inputValues,
  templateDay,
  useBusinessConfig,
} from "./businessConfig";
import AccountSelect from "./AccountSelect";
import { useEffect, useRef, useState } from "react";
import {
  api,
  ApiError,
  type Journal,
  type Transaction,
  type PostingEntry,
  type PostingLine,
} from "./api";
import Diff from "./Diff";
import { expenseGroups, fundingGroups, money, shanghaiToday } from "./format";
import { Notice } from "./ui";
import { requestId } from "./requestId";
import { confirmEntryDates } from "./confirmEntryDates";
import OrderCorrections from "./OrderCorrections";
import type { ManagedOrder } from "./OrderPage";
import { grocyLabel, receiptLabel } from "./orderStatus";

export const PENDING_KEY = "beancount-ui.pending-save.v1";

export interface EntryFields {
  splits?: { category: string; amount: string; note: string }[];
  date: string;
  payee: string;
  narration: string;
  amount: string;
  currency: string;
  category: string;
  payment: string;
  note: string;
}

function copyForm(source: Transaction) {
  // Linked orders can only contribute editable fields to a new transaction.
  if (!source.posting_form || Object.keys(source.metadata || {}).length)
    return source.posting_form;
  // A new form cannot carry tags, links, flags, comments or extra metadata.
  // Ignore quoted text so punctuation inside a merchant or memo stays ordinary.
  const [header, ...lines] = source.raw
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .trimEnd()
    .split(/\r?\n/);
  const plain =
    /^\S+\s+\*\s+""(?:\s+"")?\s*$/.test(header) &&
    lines.every(
      (line) =>
        !line.trim() ||
        (!line.includes(";") && /^\s+(?:[A-Z][\w-]*:|memo:)/.test(line)),
    );
  return plain ? source.posting_form : null;
}

function historyDraft(
  source: Transaction,
  date: string,
  income: boolean,
  form = source.posting_form,
) {
  const basic =
    !!form && !income && source.simple && form.postings.every((p) => !p.note);
  const fields: EntryFields = {
    date,
    payee: source.payee,
    narration: source.narration,
    note: form?.note ?? source.note,
    amount: basic ? source.postings[0].amount : "",
    currency: source.postings[0]?.currency || "CNY",
    category: basic ? source.postings[0].account : "",
    payment: basic ? source.postings[1].account : "",
  };
  return {
    fields,
    multi: !!form && !basic,
    postings:
      form && !basic
        ? form.postings.map(({ source_index, ...posting }) => posting)
        : [],
    advanced: !form,
    raw: form
      ? ""
      : source.raw.replace(/^\d{4}[-/]\d{1,2}[-/]\d{1,2}(?=\s)/, date),
  };
}

interface Preview {
  items: { raw: string }[];
  warnings?: string[];
  request_id: string;
  target: string;
  diffs: Record<string, string>;
  status: string;
  revision: string;
}

interface SaveRequest {
  delete_order_id?: string;
  order?: DraftItem["order"];
  request_id: string;
  revision: string;
  operation: string;
  transaction_id?: string;
  business: string;
  entry?: EntryFields;
  posting_entry?: PostingEntry;
  raw?: string;
  values?: Record<string, string>;
  layout_version?: string;
}

interface Pending {
  request: SaveRequest;
  preview?: Preview;
  uncertain?: boolean;
}

export function readPending(): Pending | undefined {
  try {
    const text = localStorage.getItem(PENDING_KEY);
    return text ? (JSON.parse(text) as Pending) : undefined;
  } catch {
    return undefined;
  }
}

const BUSINESSES = [
  { value: "ordinary", label: "日常消费" },
  { value: "phone", label: "话费" },
  { value: "salary", label: "工资 / 奖金" },
  { value: "yuebao", label: "余额宝收益" },
  { value: "balance", label: "余额核对断言" },
];

export default function Editor({
  journal,
  row,
  operation,
  onClose,
  onSaved,
  onIncomeDays,
  onOpenOrder,
  initialPurchase,
  initialInventory,
  copyFrom,
}: {
  journal: Journal;
  row?: Transaction;
  operation: "create" | "edit" | "delete";
  onClose: () => void;
  onSaved: () => Promise<void>;
  onIncomeDays?: () => void;
  onOpenOrder?: (id: string) => void;
  initialPurchase?: PurchaseItem;
  initialInventory?: InventoryData;
  copyFrom?: Transaction;
}) {
  const pending = useRef(readPending());
  const restored = useRef(!!pending.current);
  const baseRevision = useRef(journal.revision);
  const [copied] = useState(() =>
    copyFrom && !pending.current
      ? historyDraft(copyFrom, shanghaiToday(), false, copyForm(copyFrom))
      : undefined,
  );
  const defaults = (): EntryFields => ({
    date: row?.date || (initialPurchase ? shanghaiToday() : journal.date),
    payee: row?.payee || "",
    narration: row?.narration || initialPurchase?.name || "",
    amount: row?.simple ? row.postings[0].amount : "",
    currency: row?.postings[0]?.currency || "CNY",
    category: row?.simple ? row.postings[0].account : "",
    payment: row?.simple ? row.postings[1].account : "",
    note: row?.note || "",
  });
  const [fields, setFields] = useState<EntryFields>(() => {
    const saved = pending.current?.request.posting_entry;
    return (
      pending.current?.request.order?.purchase ||
      pending.current?.request.entry ||
      copied?.fields || {
        ...defaults(),
        ...(saved
          ? {
              date: saved.date,
              payee: saved.payee,
              narration: saved.narration,
              note: saved.note,
            }
          : {}),
      }
    );
  });
  const [orderMode, setOrderMode] = useState(
    pending.current?.request.order?.kind || (initialPurchase ? "paid" : ""),
  );
  const [purchaseItems, setPurchaseItems] = useState<PurchaseItem[]>(
    pending.current?.request.order?.items ||
      (initialPurchase ? [initialPurchase] : []),
  );
  const formSupported = !!row?.posting_form;
  const rawRequired = !!row && !row.simple && !formSupported;
  const [multi, setMulti] = useState(
    !!pending.current?.request.posting_entry ||
      !!copied?.multi ||
      (!!row && !row.simple && formSupported),
  );
  const [postings, setPostings] = useState<PostingLine[]>(
    pending.current?.request.posting_entry?.postings ||
      copied?.postings ||
      row?.posting_form?.postings ||
      [],
  );
  const [raw, setRaw] = useState(
    pending.current?.request.raw || copied?.raw || row?.raw || "",
  );
  const [advanced, setAdvanced] = useState(
    !!pending.current?.request.raw || !!copied?.advanced || rawRequired,
  );
  const [business, setBusiness] = useState(
    pending.current?.request.business || "ordinary",
  );
  const [transfer, setTransfer] = useState(false);
  const [financeForm, setFinanceForm] = useState<FinanceForm>();
  const [preview, setPreview] = useState(pending.current?.preview);
  const [uncertain, setUncertain] = useState(!!pending.current?.uncertain);
  const { confirm, actionDialog } = useActionDialog();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [historyFill, setHistoryFill] = useState<{
    label: string;
    undo: () => void;
  }>();
  const [keepOpen, setKeepOpen] = useState(true);
  const [log, setLog] = useState<{ label: string; amount: string }[]>([]);
  const busyRef = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!historyFill) return;
    const target = dialog.current?.querySelector<
      HTMLInputElement | HTMLTextAreaElement
    >('fieldset textarea, fieldset input[inputmode="decimal"]:not(:disabled)');
    target?.focus();
    if (target instanceof HTMLInputElement) target.select();
  }, [historyFill]);
  const [accounts, setAccounts] = useState(journal.accounts);
  const [accountError, setAccountError] = useState("");
  const op = pending.current?.request.operation || operation;
  const orderId = !restored.current && row?.metadata?.["order-id"];
  const [managed, setManaged] = useState<ManagedOrder | null>();
  const [orderError, setOrderError] = useState("");
  const [reloadOrder, setReloadOrder] = useState(0);
  useEffect(() => {
    if (!orderId) return;
    let active = true;
    setOrderError("");
    api<ManagedOrder[]>(
      `/fulfillment/orders?order_id=${encodeURIComponent(orderId)}`,
    )
      .then((orders) => {
        if (active) setManaged(orders.find((o) => o.id === orderId) ?? null);
      })
      .catch((error) => {
        if (active) setOrderError(String(error));
      });
    return () => {
      active = false;
    };
  }, [orderId, reloadOrder]);
  const loadingOrder = orderId && managed === undefined;
  const changedOrder =
    managed && (managed.source_changed || managed.source.id !== row?.id);
  const deleteBlock =
    managed &&
    (managed.source.events?.length
      ? "已有结算或退款，请先核对并撤销关联的账务记录。"
      : managed.receipts.length ||
          managed.items.some((i) => Number(i.cancelled) > 0)
        ? "已有收货或取消记录。请在「订单与收货」核对历史，再处理误录。"
        : "");
  const { config: businessConfig, error: configError } = useBusinessConfig(
    op === "create",
  );
  const recordTemplate =
    op === "create" && !transfer
      ? businessConfig?.layout.routes[business]?.template
      : null;
  const copyBlockedByTemplate =
    !!copied && log.length === 0 && !!recordTemplate;
  const entryMode = defaultEntryMode(
    businessKind(business, businessConfig?.layout.routes[business]),
  );
  const financeKind =
    op === "create" && (transfer || (!recordTemplate && business === "balance"))
      ? transfer
        ? "transfer"
        : "balance"
      : undefined;
  const guidedFinance = !!financeKind && !advanced;
  const FormContainer = guidedFinance ? "div" : "form";
  const rawOnly = entryMode === "raw" && !financeKind;
  const income = entryMode === "income";
  const [values, setValues] = useState<Record<string, string>>(
    pending.current?.request.values || {},
  );
  const choices = [
    ...BUSINESSES.map((item) => ({
      ...item,
      label: businessConfig?.layout.routes[item.value]?.label || item.label,
    })),
    ...Object.entries(businessConfig?.layout.routes || {})
      .filter(([key]) => !BUSINESSES.some((item) => item.value === key))
      .map(([key, route]) => ({ value: key, label: route.label || key })),
  ];
  const accountDay = templateDay(
    recordTemplate,
    values,
    fields.date,
    businessConfig?.write_day || journal.date,
  );
  useEffect(() => {
    dialog.current?.showModal();
    return () => dialog.current?.close();
  }, []);
  useEffect(() => {
    let active = true;
    setAccountError("");
    api<Journal>(`/journal?day=${accountDay}`)
      .then((view) => {
        if (active) setAccounts(view.accounts);
      })
      .catch((e) => {
        if (active) setAccountError(String(e));
      });
    return () => {
      active = false;
    };
  }, [accountDay]);
  function persist(value: Pending) {
    localStorage.setItem(PENDING_KEY, JSON.stringify(value));
    pending.current = value;
  }
  function invalidate() {
    localStorage.removeItem(PENDING_KEY);
    pending.current = undefined;
    setPreview(undefined);
    setError("");
    setMessage("");
    setHistoryFill(undefined);
  }
  function change(key: keyof EntryFields, value: string) {
    try {
      invalidate();
      setFields({ ...fields, [key]: value });
    } catch (e) {
      setError(String(e));
    }
  }
  function fillFromHistory(source: Transaction) {
    const draft = historyDraft(source, fields.date || journal.date, income);
    invalidate();
    setFields(draft.fields);
    setOrderMode("");
    setPurchaseItems([]);
    setMulti(draft.multi);
    setPostings(draft.postings);
    setAdvanced(draft.advanced);
    setRaw(draft.raw);
    setHistoryFill({
      label: [source.date, source.payee, source.narration || source.kind]
        .filter(Boolean)
        .join(" · "),
      undo() {
        invalidate();
        setFields(fields);
        setOrderMode(orderMode);
        setPurchaseItems(purchaseItems);
        setPostings(postings);
        setMulti(multi);
        setAdvanced(advanced);
        setRaw(raw);
        setMessage("已恢复填入前的表单。");
        dialog.current
          ?.querySelector<HTMLButtonElement>(".history-fill > button")
          ?.focus();
      },
    });
  }
  async function makePreview(composed?: DraftItem) {
    if (busyRef.current || copyBlockedByTemplate) return;
    setHistoryFill(undefined);
    busyRef.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const request = pending.current?.request || {
        request_id: requestId(),
        revision: baseRevision.current,
        operation,
        transaction_id: row?.id,
        business: composed?.business ?? business,
        ...(composed
          ? { raw: composed.raw }
          : operation === "delete"
            ? { delete_order_id: managed?.id }
            : recordTemplate
              ? {
                  values: inputValues(recordTemplate, values, fields.date),
                  layout_version: businessConfig!.version,
                }
              : advanced || rawOnly
                ? { raw }
                : multi
                  ? {
                      posting_entry: {
                        date: fields.date,
                        payee: fields.payee,
                        narration: fields.narration,
                        note: fields.note,
                        postings,
                      },
                    }
                  : (orderMode || purchaseItems.length > 0) &&
                      op === "create" &&
                      business === "ordinary"
                    ? {
                        order: {
                          kind: orderMode || "paid",
                          purchase: fields,
                          date: fields.date,
                          amount: fields.amount,
                          account: fields.payment,
                          items: purchaseItems,
                        },
                      }
                    : { entry: fields }),
      };
      persist({ request });
      const result = await api<Preview>("/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });
      persist({ request, preview: result });
      setPreview(result);
    } catch (e) {
      setError(String(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  async function save() {
    if (busyRef.current || !preview || !pending.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      if (
        op === "create" &&
        !pending.current.uncertain &&
        !(await confirmEntryDates(preview.items, confirm))
      )
        return;
      persist({ ...pending.current, uncertain: true });
      setUncertain(true);
      const saved = await api<Preview>("/commit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request_id: preview.request_id }),
      });
      baseRevision.current = saved.revision;
      localStorage.removeItem(PENDING_KEY);
      pending.current = undefined;
      setPreview(undefined);
      setUncertain(false);
      setFinanceForm(undefined);
      restored.current = false;
      await onSaved();
      if (op === "create" && keepOpen) {
        setLog([
          ...log,
          {
            label: guidedFinance
              ? financeKind === "balance"
                ? "余额核对"
                : "转账"
              : recordTemplate
                ? businessConfig?.layout.routes[business]?.label ||
                  businessNames[business] ||
                  business
                : fields.payee || fields.narration || "一笔记录",
            amount:
              guidedFinance && financeForm
                ? money(financeForm.amount, financeForm.currency)
                : recordTemplate
                  ? "已按模板保存"
                  : multi && !advanced && !rawOnly
                    ? `已保存 ${postings.length} 行分录`
                    : advanced || rawOnly
                      ? "已按原文保存"
                      : money(fields.amount, fields.currency),
          },
        ]);
        setFields({
          ...fields,
          amount: "",
          payee: "",
          narration: "",
          note: "",
          splits: [],
        });
        setPostings([
          blankPosting(fields.currency),
          blankPosting(fields.currency),
        ]);
        setRaw("");
        setPurchaseItems([]);
        setValues(carryTemplateValues(recordTemplate, values, fields.date));
        setMessage("已保存到本地账本，可以继续记下一笔。");
      } else onClose();
    } catch (e) {
      if (
        e instanceof ApiError &&
        e.status === 409 &&
        e.message.includes("预览后")
      ) {
        persist({ ...pending.current!, uncertain: false });
        setUncertain(false);
        setError(`${e.message}。请关闭编辑、取消旧预览后重新打开记录。`);
      } else
        setError(
          pending.current?.uncertain
            ? `${String(e)} 请使用原请求重试保存；不要重新录入。`
            : String(e),
        );
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  const locked = busy || uncertain || restored.current;
  const names = accounts.map((account) => account.name);
  const currencies = [
    ...new Set(accounts.flatMap((account) => account.currencies)),
  ].sort();
  const field = (key: keyof EntryFields, label: string, type = "text") => (
    <label className="field">
      <span>{label}</span>
      {key === "payee" || key === "narration" ? (
        <TextComplete
          label={label}
          value={fields[key]}
          options={
            journal.completions?.[key === "payee" ? "payees" : "narrations"] ||
            []
          }
          onChange={(value) => change(key, value)}
        />
      ) : (
        <input
          aria-label={label}
          required={["date", "amount", "currency"].includes(key)}
          type={type}
          inputMode={key === "amount" ? "decimal" : undefined}
          onBlur={
            key === "amount"
              ? (e) => {
                  const normalized = normalizeAmount(e.target.value);
                  if (normalized !== fields[key]) change(key, normalized);
                }
              : undefined
          }
          value={String(fields[key] ?? "")}
          onChange={(e) => change(key, e.target.value)}
        />
      )}
    </label>
  );
  const snapshot = JSON.stringify([
    fields,
    values,
    raw,
    multi,
    postings,
    purchaseItems,
    orderMode,
    financeForm,
  ]);
  const initialForm = useRef({ snapshot, savedCount: log.length });
  if (initialForm.current.savedCount !== log.length)
    initialForm.current = { snapshot, savedCount: log.length };
  async function leave(next = onClose) {
    if (
      !pending.current &&
      snapshot !== initialForm.current.snapshot &&
      !(await confirm(
        "本次填写尚未加入账本。取消可继续填写。",
        "放弃本次填写？",
        "放弃填写",
      ))
    )
      return;
    next();
  }
  const step = preview ? (uncertain || busy ? 3 : 2) : 1;
  return (
    <dialog
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) void leave();
      }}
      className="editor-dialog"
      aria-labelledby="editor-title"
    >
      {actionDialog}
      <header className="editor-head">
        <div>
          <p className="eyebrow">LOCAL JOURNAL / 逐笔确认</p>
          <h2 id="editor-title">
            {op === "create"
              ? "随手记一笔"
              : op === "delete"
                ? "删除误记记录"
                : "纠正这笔记录"}
          </h2>
        </div>
        <div className="editor-side">
          {!(op === "edit" && managed) && (
            <ol className="steps" aria-label="录入步骤">
              {["填写", "预览校验", "写入"].map((name, index) => (
                <li
                  key={name}
                  className={index + 1 <= step ? "done" : ""}
                  aria-current={index + 1 === step ? "step" : undefined}
                >
                  {name}
                </li>
              ))}
            </ol>
          )}
          <button
            className="ghost small"
            onClick={() => void leave()}
            disabled={busy}
            aria-label="关闭编辑"
          >
            关闭
          </button>
        </div>
      </header>
      {error && <Notice tone="error">{error}</Notice>}
      {message && <Notice>{message}</Notice>}
      {configError && (
        <Notice>业务配置读取失败：{configError}。请关闭后重试。</Notice>
      )}
      {uncertain && (
        <Notice>
          正在核对原保存请求，内容已锁定。即使上次已经保存，重试也不会重复入账。
        </Notice>
      )}
      {restored.current && !uncertain && (
        <Notice>已恢复原预览请求。可继续核验，或取消此预览后重新录入。</Notice>
      )}
      {restored.current && !uncertain && !preview && (
        <button
          className="ghost small"
          onClick={() => {
            invalidate();
            onClose();
          }}
        >
          取消未保存请求
        </button>
      )}
      {orderError ? (
        <Notice
          tone="error"
          action={
            <button onClick={() => setReloadOrder((v) => v + 1)}>
              重新读取
            </button>
          }
        >
          读取订单失败。{orderError}
        </Notice>
      ) : loadingOrder ? (
        <p>正在核对商品关联…</p>
      ) : changedOrder ? (
        <Notice tone="warn">原购买记录已变化，请关闭并刷新账本后核对。</Notice>
      ) : (
        managed && (
          <section className="file-card">
            <h3>
              {managed.source.payee} · {managed.source.narration} ·{" "}
              {money(managed.source.total, managed.source.currency)}
            </h3>
            <p>
              {receiptLabel[managed.receipt_state]} ·{" "}
              {grocyLabel(managed.items.map((i) => i.product_id))} · {row?.file}
              :{row?.line}
            </p>
            {managed.items.map((i) => (
              <p key={i.id} className="muted small">
                {i.name} × {i.quantity} {i.unit} · 已收 {i.received} · 待收{" "}
                {i.remaining}
                {i.product_id ? ` · Grocy #${i.product_id}` : ""}
              </p>
            ))}
            {op === "edit" ? (
              <>
                {managed.items.some(
                  (i) => Number(i.remaining) > 0 && Number(i.received) === 0,
                ) ? (
                  <>
                    <p>
                      可补选、更换或解除未收货商品的关联。保存只更新这笔订单，确认收货时才入库。
                    </p>
                    <OrderCorrections
                      order={managed}
                      focusAction="replace_unreceived"
                      onChanged={async () => {
                        setReloadOrder((v) => v + 1);
                        await onSaved();
                      }}
                    />
                  </>
                ) : (
                  <Notice>
                    没有可直接修改的未收货商品。请到「订单与收货」核对收货和取消记录。
                  </Notice>
                )}
                <details>
                  <summary>查看原始交易</summary>
                  <pre className="raw-block">{row?.raw}</pre>
                </details>
                <p className="muted small">
                  如需改账，请先到「订单与收货」核对并解除收货管理。
                </p>
              </>
            ) : deleteBlock ? (
              <Notice tone="warn">{deleteBlock}</Notice>
            ) : (
              <p>删除误记会同时移除本单的待收明细，不会退款或改动实际库存。</p>
            )}
            {onOpenOrder &&
              (deleteBlock ||
                (op === "edit" && managed.receipts.length > 0)) && (
                <button
                  className="ghost small"
                  onClick={() => {
                    onClose();
                    onOpenOrder(managed.id);
                  }}
                >
                  查看这笔订单的收货与更正记录
                </button>
              )}
          </section>
        )
      )}
      {loadingOrder ||
      orderError ||
      changedOrder ||
      (op === "edit" && managed) ? null : op === "delete" ? (
        <>
          {!deleteBlock && (
            <p className="muted">
              将从原文件移除此交易，其他记录保留。请核对原文和下面的差异。
            </p>
          )}
          <pre className="raw-block">
            {row?.raw || "请核对已保存的删除预览。"}
          </pre>
        </>
      ) : (
        <FormContainer
          onSubmit={(e) => {
            if (guidedFinance) return;
            e.preventDefault();
            void makePreview();
          }}
        >
          <fieldset disabled={locked}>
            {operation === "create" && (
              <label className="field">
                <span>业务类型</span>
                <select
                  aria-label="业务类型"
                  value={transfer ? "__transfer" : business}
                  onChange={(e) => {
                    setFinanceForm(undefined);
                    setTransfer(e.target.value === "__transfer");
                    invalidate();
                    const nextMode = defaultEntryMode(
                      businessKind(
                        e.target.value,
                        businessConfig?.layout.routes[e.target.value],
                      ),
                    );
                    if (nextMode !== entryMode) {
                      setFields({ ...fields, category: "", payment: "" });
                    }
                    setBusiness(
                      e.target.value === "__transfer"
                        ? "ordinary"
                        : e.target.value,
                    );
                    if (
                      financeKind ||
                      ["__transfer", "balance"].includes(e.target.value)
                    )
                      setAdvanced(false);
                    setValues({});
                  }}
                >
                  <option value="__transfer">转账</option>
                  {choices.map((item) => (
                    <option value={item.value} key={item.value}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {historyFill && (
              <Notice
                action={
                  <button
                    type="button"
                    className="ghost small"
                    onClick={historyFill.undo}
                  >
                    撤销填入
                  </button>
                }
              >
                已填入「{historyFill.label}」，本次日期为 {fields.date}。
              </Notice>
            )}
            {guidedFinance && financeKind ? (
              <Finance
                key={`${financeKind}.${log.length}`}
                date={fields.date}
                accounts={accounts}
                fixedKind={financeKind}
                savedForm={financeForm}
                onFormChange={(form) => {
                  invalidate();
                  setFinanceForm(form);
                }}
                onDateChange={(date) => change("date", date)}
                onAdd={(item) => {
                  void makePreview(item);
                }}
              />
            ) : copyBlockedByTemplate ? (
              <Notice>
                此业务使用固定模板。请选择使用内置表单的业务类型，继续编辑复制的内容。
              </Notice>
            ) : recordTemplate ? (
              <RecordFields
                completions={journal.completions}
                template={recordTemplate}
                values={values}
                day={fields.date}
                accounts={accounts}
                onChange={(next) => {
                  invalidate();
                  setValues(next);
                }}
              />
            ) : advanced || rawOnly ? (
              <>
                <label className="field">
                  <span>Beancount 原文</span>
                  <RawEditor
                    label="Beancount 原文"
                    accounts={accounts}
                    completions={journal.completions}
                    value={raw}
                    onChange={(value) => {
                      invalidate();
                      setRaw(value);
                    }}
                  />
                </label>
                <p className="muted">
                  仅一条完整交易；保留成本、价格、标签和元数据。余额业务仅接受
                  balance，不生成补差。
                </p>
              </>
            ) : multi ? (
              <>
                <div className="form-grid">
                  {field("date", "交易日期", "date")}
                  {field("payee", "商户")}
                  {field("narration", "摘要")}
                  {field("note", "备注")}
                </div>
                {row && (
                  <p className="muted">
                    保留交易标记、标签及其他元数据；移除分录会同时移除该行附属备注和元数据。
                  </p>
                )}
                <PostingFields
                  postings={postings}
                  accounts={accounts}
                  onChange={(next) => {
                    invalidate();
                    setPostings(next);
                  }}
                />
              </>
            ) : (
              <>
                <div className="form-grid">
                  {field("amount", income ? "到账金额" : "金额")}
                  <label className="field">
                    <span>{income ? "收入账户" : "支出分类"}</span>
                    <AccountSelect
                      label={income ? "收入账户" : "支出分类"}
                      required
                      value={fields.category}
                      onChange={(value) => change("category", value)}
                      options={
                        income
                          ? names
                              .filter((name) => name.startsWith("Income:"))
                              .map((value) => ({ value }))
                          : expenseGroups(names).flatMap((g) =>
                              g.items.map((name) => ({
                                value: name,
                                label: `${g.label} · ${name}`,
                              })),
                            )
                      }
                    />
                  </label>
                  <label className="field">
                    <span>{income ? "到账账户" : "付款账户"}</span>
                    <AccountSelect
                      label={income ? "到账账户" : "付款账户"}
                      required
                      value={fields.payment}
                      onChange={(value) => change("payment", value)}
                      options={
                        income
                          ? names
                              .filter((name) => name.startsWith("Assets:"))
                              .map((value) => ({ value }))
                          : fundingGroups(names).flatMap((g) =>
                              g.items.map((name) => ({
                                value: name,
                                label: `${g.label} · ${name}`,
                              })),
                            )
                      }
                    />
                  </label>
                  {field("date", "交易日期", "date")}
                  {field("payee", "商户")}
                  {field("narration", "摘要")}
                  <label className="field">
                    <span>币种</span>
                    <TextComplete
                      label="币种"
                      options={currencies}
                      required
                      value={fields.currency}
                      onChange={(value) => change("currency", value)}
                    />
                  </label>
                  {field("note", "备注")}
                </div>
                {op === "create" && business === "ordinary" && (
                  <label className="field">
                    购物付款方式
                    <select
                      value={orderMode}
                      onChange={(e) => {
                        invalidate();
                        setOrderMode(e.target.value);
                      }}
                    >
                      <option value="">普通消费</option>
                      <option value="paid">直接付款购买</option>
                      <option value="deferred">先用后付购买</option>
                    </select>
                  </label>
                )}
                {!income && op === "create" && (
                  <SplitFields
                    fields={fields}
                    accounts={accounts}
                    onChange={(next) => {
                      invalidate();
                      setFields(next);
                    }}
                  />
                )}
                {op === "create" && business === "ordinary" && (
                  <PurchaseItems
                    initialInventory={initialInventory}
                    items={purchaseItems}
                    autoCalculate={!pending.current}
                    onChange={(items) => {
                      invalidate();
                      setPurchaseItems(items);
                    }}
                    amount={fields.amount}
                    currency={fields.currency}
                  />
                )}
              </>
            )}
            {business === "yuebao" && onIncomeDays && op === "create" && (
              <button
                type="button"
                className="ghost small"
                disabled={!!pending.current}
                onClick={() => void leave(onIncomeDays)}
              >
                按多天补录
              </button>
            )}
            {op === "create" && !financeKind && (
              <details className="entry-tools">
                <summary>复用历史与个人模板</summary>
                {op === "create" &&
                  businessConfig &&
                  !recordTemplate &&
                  !rawOnly &&
                  !financeKind && (
                    <HistoryFill key={business} onApply={fillFromHistory} />
                  )}
                {op === "create" &&
                  businessConfig &&
                  !copyBlockedByTemplate &&
                  !financeKind &&
                  (!rawOnly || recordTemplate) && (
                    <QuickFill
                      key={`${journal.identity}.${business}.${JSON.stringify(recordTemplate)}`}
                      identity={journal.identity}
                      business={business}
                      schema={
                        recordTemplate
                          ? JSON.stringify(recordTemplate)
                          : `form:${entryMode}`
                      }
                      capture={(amounts) =>
                        !recordTemplate && advanced
                          ? undefined
                          : captureFill(
                              fields,
                              multi ? postings : undefined,
                              recordTemplate,
                              values,
                              amounts,
                            )
                      }
                      onApply={(data) => {
                        invalidate();
                        if (data.mode === "record" && recordTemplate) {
                          const allowed = Object.fromEntries(
                            Object.entries(data.values).filter(
                              ([key]) =>
                                recordTemplate.fields[key]?.mode === "input" &&
                                recordTemplate.fields[key]?.type !== "date",
                            ),
                          );
                          setValues({ ...values, ...allowed });
                        } else if (data.mode !== "record" && !recordTemplate) {
                          setAdvanced(false);
                          setMulti(data.mode === "postings");
                          setFields({ ...fields, ...data.fields });
                          if (data.mode === "postings")
                            setPostings(data.postings);
                        }
                      }}
                    />
                  )}
              </details>
            )}
            <details
              className="entry-tools"
              open={advanced || multi || rawRequired || undefined}
            >
              <summary>高级录入方式</summary>
              {!recordTemplate && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={advanced || rawOnly}
                    disabled={rawRequired || rawOnly}
                    onChange={(e) => {
                      invalidate();
                      setAdvanced(e.target.checked);
                    }}
                  />
                  原文高级编辑
                  {rawRequired ? "（此记录包含表单未支持的语法）" : ""}
                </label>
              )}
              {!recordTemplate &&
                !financeKind &&
                !rawOnly &&
                !advanced &&
                !rawRequired && (
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={multi}
                      title="用多个账户分摊一笔"
                      disabled={!!row && !row.simple}
                      onChange={(e) => {
                        invalidate();
                        if (e.target.checked && !postings.length) {
                          const details: PostingLine[] = fields.splits?.length
                            ? fields.splits.map((s) => ({
                                account: s.category,
                                amount: s.amount,
                                currency: fields.currency,
                                note: s.note,
                              }))
                            : [
                                {
                                  account: fields.category,
                                  amount:
                                    income && fields.amount
                                      ? `-${fields.amount}`
                                      : fields.amount,
                                  currency: fields.currency,
                                  note: "",
                                },
                              ];
                          setPostings([
                            ...details,
                            {
                              account: fields.payment,
                              amount: fields.amount
                                ? income
                                  ? fields.amount
                                  : `-${fields.amount}`
                                : "",
                              currency: fields.currency,
                              note: "",
                            },
                          ]);
                        }
                        setMulti(e.target.checked);
                      }}
                    />
                    多行分录表单（含预算权益）
                  </label>
                )}
            </details>
          </fieldset>
          {accountError && (
            <Notice tone="error">账户加载失败：{accountError}</Notice>
          )}
          {!uncertain && !guidedFinance && (
            <button
              type="submit"
              disabled={busy || !!accountError || copyBlockedByTemplate}
            >
              {busy ? "正在校验…" : "预览并校验"}
            </button>
          )}
        </FormContainer>
      )}
      {op === "delete" &&
        !uncertain &&
        !loadingOrder &&
        !changedOrder &&
        !deleteBlock &&
        !orderError && (
          <div className="editor-actions">
            <button disabled={busy} onClick={() => void makePreview()}>
              预览删除影响
            </button>
          </div>
        )}
      {preview && (
        <section className="preview">
          {preview.warnings?.map((w) => (
            <Notice key={w}>{w}</Notice>
          ))}
          <div className="preview-head">
            <h3>{op === "delete" ? "删除预览" : "保存预览"}</h3>
            <span className="target">{preview.target}</span>
          </div>
          {op !== "delete" &&
            (pending.current?.request.entry ||
              pending.current?.request.order?.purchase) && (
              <p>
                {[
                  fields.date,
                  fields.payee,
                  fields.narration,
                  fields.payment,
                  `${income ? "到账" : "支付"} ${money(fields.amount, fields.currency)}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            )}
          {guidedFinance && financeForm && (
            <p>
              {[
                fields.date,
                financeForm.account,
                financeForm.target,
                money(financeForm.amount, financeForm.currency),
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          )}
          {!guidedFinance &&
            op !== "delete" &&
            pending.current?.request.raw && (
              <p>{pending.current.request.raw.split("\n")[0]}</p>
            )}
          <p className="muted">完整候选账本已通过校验。确认后写入本地文件。</p>
          <PurchaseSummary
            items={pending.current?.request.order?.items ?? []}
          />
          {Object.entries(preview.diffs).map(([file, diff]) => (
            <div className="file-card" key={file}>
              <h4>{file}</h4>
              <Diff diff={diff} />
            </div>
          ))}
          {Object.keys(preview.diffs).length === 0 && <p>原文没有变化。</p>}
          {op === "create" && (
            <label className="check">
              <input
                type="checkbox"
                checked={keepOpen}
                onChange={(e) => setKeepOpen(e.target.checked)}
              />
              保存后继续录入（保留日期和账户）
            </label>
          )}
          <div className="editor-actions">
            <button
              disabled={busy || (journal.stale && !uncertain)}
              onClick={() => void save()}
            >
              {busy
                ? "正在保存…"
                : uncertain
                  ? "使用原请求重试保存"
                  : op === "delete"
                    ? "确认删除"
                    : "确认保存"}
            </button>
            {!uncertain && (
              <button
                className="ghost"
                onClick={() => {
                  invalidate();
                  if (restored.current) onClose();
                }}
              >
                取消预览，继续修改
              </button>
            )}
          </div>
        </section>
      )}
      {log.length > 0 && (
        <section className="saved-log">
          <h3>本次已录入</h3>
          <ul>
            {log.map((item, index) => (
              <li key={index}>
                <span>{item.label}</span>
                <strong>{item.amount}</strong>
              </li>
            ))}
          </ul>
        </section>
      )}
    </dialog>
  );
}
