import { useEffect, useRef, useState } from "react";
import { api, post, reasonOf } from "../api";
import {
  defaultScope,
  duration,
  prefix,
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

export function useAnalysis(onDone: (direct: boolean) => void) {
  const [options, setOptions] = useState<Options>();
  const [scope, setScope] = useState<Scope>();
  const [question, setQuestion] = useState("");
  const [preview, setPreview] = useState<Preview>();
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
    setPreview(undefined);
    setScope(next || (options && defaultScope(options)));
    if (!next) setQuestion("");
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
    } catch (e) {
      if (!task.signal.aborted) setError(reasonOf(e));
    } finally {
      if (!task.signal.aborted) {
        current.current = null;
        setBusy(null);
      }
    }
  }

  function prepare() {
    return prepareFor(options, scope, question);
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

  async function confirm() {
    if (!preview || current.current || !active.current) return;
    const task = new AbortController();
    current.current = task;
    setBusy("running");
    setSteps([]);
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
          { ticket: preview.ticket, sequence },
          task.signal,
        );
        if (task.signal.aborted) return;
        if (next.sequence !== sequence + 1 || next.ticket !== preview.ticket)
          throw new Error("分析步骤不匹配，请重试");
        sequence = next.sequence;
        setSteps(next.steps);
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
    requests,
    load,
    prepare,
    closePreview,
    stop,
    confirm,
    reset,
  };
}
