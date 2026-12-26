import { useEffect, useRef, useState } from "react";
import { api, post, reasonOf } from "../api";
import {
  defaultScope,
  duration,
  prefix,
  type Activity,
  type Options,
  type Scope,
  type Preview,
  type Payload,
  type Report,
  type Saved,
  type Result,
  type Step,
} from "./types";

function send<T>(path: string, body: unknown, signal: AbortSignal) {
  return api<T>(prefix + path, {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
function release(ticket?: string) {
  if (ticket) void post(prefix + "/cancel", { ticket }).catch(() => {}); // server also expires idle sessions
}

const skipKey = "beancount-ui.analysis.skip-preview";
function skippedVersion() {
  try {
    return localStorage.getItem(skipKey);
  } catch {
    return null;
  }
}

export function useAnalysis(onDone: (direct: boolean) => void) {
  const [options, setOptions] = useState<Options>();
  const [scope, setScope] = useState<Scope>();
  const [question, setQuestion] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [skipFor, setSkipFor] = useState(skippedVersion);
  const autoPreview =
    !options?.model.version || skipFor !== options.model.version;
  function setAutoPreview(enabled: boolean) {
    const version = enabled ? null : options?.model.version || null;
    setSkipFor(version);
    try {
      if (version) localStorage.setItem(skipKey, version);
      else localStorage.removeItem(skipKey);
    } catch {
      // Private browsing can restrict storage. Still honor this page's choice.
    }
  }
  const [busy, setBusy] = useState<"loading" | "preview" | "running" | null>(
    "loading",
  );
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [report, setReport] = useState<Report>();
  const [saved, setSaved] = useState<Saved>();
  const [partial, setPartial] = useState(false);
  const [sent, setSent] = useState("");
  const [clarifying, setClarifying] = useState(false);
  const [steps, setSteps] = useState<Step[]>([]);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [requests, setRequests] = useState<Payload[]>([]);
  const current = useRef<AbortController | null>(null);
  const ticket = useRef<string | undefined>(undefined);
  const active = useRef<string | undefined>(undefined);
  const timeout = useRef<number | undefined>(undefined);

  function discard() {
    current.current?.abort();
    current.current = null;
    window.clearTimeout(timeout.current);
    release(active.current);
    active.current = undefined;
  }
  function end() {
    discard();
    release(ticket.current);
    ticket.current = undefined;
  }
  function reset(next?: Scope) {
    end();
    setBusy(null);
    setError("");
    setNotice("");
    setReport(undefined);
    setSaved(undefined);
    setPartial(false);
    setSent("");
    setClarifying(false);
    setRequests([]);
    setSteps([]);
    setActivity([]);
    setPreview(undefined);
    setScope(next || (options && defaultScope(options)));
    // Never carry private words into a scope that no longer masks them.
    if (
      !next ||
      (scope?.conditions &&
        JSON.stringify(scope.conditions) !== JSON.stringify(next.conditions))
    )
      setQuestion("");
  }
  async function load() {
    const task = new AbortController();
    current.current = task;
    setError("");
    setBusy("loading");
    try {
      const value = await api<Options>(prefix + "/options", {
        signal: task.signal,
      });
      if (task.signal.aborted) return;
      setOptions(value);
      setScope(defaultScope(value));
      return value;
    } catch (e) {
      if (!task.signal.aborted) setError(reasonOf(e));
    } finally {
      if (!task.signal.aborted) {
        current.current = null;
        setBusy(null);
      }
    }
  }
  useEffect(() => {
    void load();
    window.addEventListener("pagehide", end);
    return () => {
      window.removeEventListener("pagehide", end);
      end();
    };
  }, []);

  async function prepareFor(
    options: Options | undefined,
    scope: Scope | undefined,
    question: string,
    sendNow = false,
  ) {
    if (
      !question.trim() ||
      !options ||
      !scope ||
      current.current ||
      active.current
    )
      return;
    const task = new AbortController();
    current.current = task;
    setBusy("preview");
    setError("");
    setNotice("");
    let prepared: Preview;
    try {
      const data = await send<Preview>(
        "/preview",
        {
          version: options.model.version,
          scope,
          question: question.trim(),
          parent: ticket.current,
        },
        task.signal,
      );
      if (task.signal.aborted) {
        release(data.ticket);
        return;
      }
      active.current = data.ticket;
      setPreview(data);
      prepared = data;
    } catch (e) {
      if (!task.signal.aborted) setError(reasonOf(e));
      return;
    } finally {
      if (!task.signal.aborted) {
        current.current = null;
        setBusy(null);
      }
    }
    if (sendNow && !prepared.confirmation) await execute(prepared);
  }

  function prepare() {
    return prepareFor(options, scope, question);
  }
  function submit() {
    return prepareFor(options, scope, question, !autoPreview);
  }
  async function restart(initial: string) {
    reset();
    const text = initial.slice(0, 1000);
    setQuestion(text);
    const latest = await load();
    if (latest?.model.configured && latest.currency && text === initial)
      await prepareFor(latest, defaultScope(latest), text);
  }
  async function save(title: string) {
    if (!ticket.current || partial) throw new Error("请重新分析后再保存");
    const info = await post<Saved>(prefix + "/save", {
      ticket: ticket.current,
      title,
    });
    setSaved(info);
  }
  function closePreview() {
    discard();
    setPreview(undefined);
  }
  function stop(message = "已停止分析，后续请求已取消。") {
    discard();
    setPreview(undefined);
    setBusy(null);
    setNotice(message);
  }

  async function execute(preview: Preview) {
    if (current.current || active.current !== preview.ticket) return;
    const task = new AbortController();
    current.current = task;
    setBusy("running");
    setSteps([]);
    // Each step only returns new details. Keep completed turns in memory
    // separately from the report so follow-ups and saves never replay them.
    const turn = partial ? 0 : report?.turns.length || 0;
    const previous = activity.slice(0, turn);
    let currentActivity: Activity = {};
    setActivity([...previous, currentActivity]);
    setSent(question.trim());
    setClarifying(false);
    timeout.current = window.setTimeout(
      () => stop("分析已超过 " + duration(preview.time_limit) + "，已停止。"),
      preview.time_limit * 1000,
    );
    let sequence = preview.sequence;
    try {
      while (!task.signal.aborted) {
        const next = await send<Result>(
          "/step",
          {
            ticket: preview.ticket,
            sequence,
            ...(sequence === 0 && preview.confirmation
              ? { confirm: true }
              : {}),
          },
          task.signal,
        );
        if (task.signal.aborted) return;
        if (next.sequence !== sequence + 1 || next.ticket !== preview.ticket)
          throw new Error("分析步骤不匹配，请重试");
        sequence = next.sequence;
        setSteps(next.steps);
        if (next.activity) {
          currentActivity = { ...currentActivity };
          for (const [index, detail] of Object.entries(next.activity)) {
            currentActivity[Number(index)] = { ...detail, batch: sequence };
          }
          setActivity([...previous, currentActivity]);
        }
        const request = next.request;
        if (request) setRequests((prev) => [...prev, request]);
        if (next.phase === "running") continue;
        if (
          (next.phase === "ready" && next.report) ||
          next.phase === "clarification"
        ) {
          release(ticket.current);
          ticket.current = preview.ticket;
          active.current = undefined;
          setQuestion("");
          if (next.phase === "clarification") {
            setClarifying(true);
            setNotice(next.note);
          } else if (next.report) {
            setReport(next.report);
            setSaved(undefined);
            setSent("");
            setPartial(false);
            onDone(!!next.report.turns.at(-1)?.answer);
          }
        } else {
          if (next.report && (!report || partial)) {
            setReport(next.report);
            setPartial(true);
          }
          setError(next.note || "未能生成报告");
        }
        break;
      }
    } catch (e) {
      if (!task.signal.aborted) setError(reasonOf(e));
    } finally {
      if (!task.signal.aborted) {
        discard();
        setPreview(undefined);
        setBusy(null);
      }
    }
  }

  return {
    options,
    scope,
    question,
    setQuestion,
    preview,
    busy,
    error,
    notice,
    report,
    saved,
    save,
    restart,
    forget: (id: string) => {
      if (saved?.id === id) setSaved(undefined);
    },
    partial,
    sent,
    clarifying,
    steps,
    activity,
    requests,
    load,
    prepare,
    submit,
    autoPreview,
    setAutoPreview,
    closePreview,
    stop,
    confirm: () => preview && execute(preview),
    reset,
  };
}
