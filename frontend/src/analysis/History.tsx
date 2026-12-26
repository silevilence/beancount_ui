import { useEffect, useRef, useState } from "react";
import { api, reasonOf } from "../api";
import { Notice } from "../ui";
import { Dialog, Icon } from "./shared";
import { ReportPaper } from "./ReportPaper";
import { prefix, type Report, type Saved, type Archive } from "./types";

const history = prefix + "/history";
const time = (s: string) =>
  new Date(s).toLocaleString("zh-CN", {
    dateStyle: "medium",
    timeStyle: "short",
  });

export function SaveDialog({
  report,
  save,
  close,
}: {
  report: Report;
  save: (title: string) => Promise<void>;
  close: () => void;
}) {
  const [title, setTitle] = useState(
    `收支分析 · ${report.scope.start.slice(0, 7)} 至 ${report.scope.end.slice(0, 7)} · ${report.scope.currency}`,
  );
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.select();
  }, []);
  async function submit() {
    if (!title.trim() || saving) return;
    setSaving(true);
    try {
      await save(title.trim());
      close();
    } catch (e) {
      setError(reasonOf(e));
      setSaving(false);
    }
  }
  return (
    <Dialog
      title={report.turns.every((t) => t.answer) ? "保存对话" : "保存报告"}
      close={() => {
        if (!saving) close();
      }}
      actions={
        <>
          <button className="ghost" disabled={saving} onClick={close}>
            取消
          </button>
          <button disabled={!title.trim() || saving} onClick={submit}>
            保存到历史
          </button>
        </>
      }
    >
      <label>
        报告名称
        <input
          ref={input}
          type="text"
          maxLength={80}
          value={title}
          disabled={saving}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) void submit();
          }}
        />
      </label>
      <p>
        原问题、AI 回答和本地计算会一起保存，可能含真实金额
        {report.scope.mode === "deep" ? "、商家原名和来源流水" : ""}
        。能访问此账本网页的人也能查看。分享前请遮挡敏感信息。
      </p>
      <p>
        报告保存在应用主机的状态目录，随该目录备份，不进入账本
        Git，也不会发给模型。删除报告不会清除已有备份。
      </p>
      {error && <Notice tone="error">{error}</Notice>}
    </Dialog>
  );
}

export function HistoryDialog({
  close,
  open,
  removed,
}: {
  close: () => void;
  open: (entry: Archive) => void;
  removed: (id: string) => void;
}) {
  const [items, setItems] = useState<Saved[]>([]);
  const [target, setTarget] = useState<Saved>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  async function run(task: (signal: AbortSignal) => Promise<() => void>) {
    const controller = new AbortController();
    request.current?.abort();
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      const update = await task(controller.signal);
      if (!controller.signal.aborted) update();
    } catch (e) {
      if (!controller.signal.aborted) setError(reasonOf(e));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  useEffect(() => {
    void run(async (signal) => {
      const list = await api<Saved[]>(history, { signal });
      return () => setItems(list);
    });
    return () => request.current?.abort();
  }, []);
  function read(id: string) {
    void run(async (signal) => {
      const data = await api<Archive>(history + "/" + id, { signal });
      return () => open(data);
    });
  }
  function remove(id: string) {
    void run(async (signal) => {
      await api(history + "/" + id, { method: "DELETE", signal });
      return () => {
        removed(id);
        setItems(items.filter((x) => x.id !== id));
        setTarget(undefined);
      };
    });
  }
  if (target)
    return (
      <Dialog
        title="删除这份报告？"
        close={() => {
          if (!busy) {
            setTarget(undefined);
            setError("");
          }
        }}
        actions={
          <>
            <button
              className="ghost"
              disabled={busy}
              onClick={() => {
                setTarget(undefined);
                setError("");
              }}
            >
              取消
            </button>
            <button
              className="ghost ar-red"
              disabled={busy}
              onClick={() => remove(target.id)}
            >
              确认删除
            </button>
          </>
        }
      >
        <h3>{target.title}</h3>
        <p>
          将从本机历史中删除这份报告，无法撤销。原账本、其他报告和已有备份不受影响。
        </p>
        {error && <Notice tone="error">{error}</Notice>}
      </Dialog>
    );
  return (
    <Dialog title="历史报告" close={close}>
      {error && <Notice tone="error">{error}</Notice>}
      {busy && <small role="status">正在读取本地报告…</small>}
      {!busy && !items.length && !error && (
        <>
          <h3>还没有保存的报告</h3>
          <p>生成报告后，点击「保存报告」即可在这里重看。</p>
        </>
      )}
      {items.map((item) => (
        <div key={item.id} className="ar-row ar-history">
          <button
            className="ar-quiet"
            disabled={busy}
            onClick={() => read(item.id)}
          >
            <Icon name="file" />
            <span>
              <b>{item.title}</b>
              <small>{time(item.saved_at)}</small>
            </span>
          </button>
          <button
            className="ar-quiet ar-red"
            aria-label={"删除" + item.title}
            disabled={busy}
            onClick={() => {
              setError("");
              setTarget(item);
            }}
          >
            <Icon name="trash" />
          </button>
        </div>
      ))}
    </Dialog>
  );
}

export function ArchiveView({
  entry,
  revision,
  back,
  again,
}: {
  entry: Archive;
  revision: string;
  back: () => void;
  again: () => void;
}) {
  const { report } = entry;
  return (
    <div className="ar-workspace ar-archive">
      <div className="ar-paper" tabIndex={0} aria-label="已保存的分析报告">
        <div className="ar-row ar-archive-head">
          <div>
            <h2>
              <Icon name="history" />
              {entry.title}
            </h2>
            <small>
              只读历史 · {time(entry.saved_at)} 保存
              {report.generated_at &&
                " · " + time(report.generated_at) + " 生成"}
            </small>
          </div>
          <div className="ar-row">
            <button className="ghost" onClick={back}>
              返回分析
            </button>
            <button onClick={again}>
              <Icon name="history" />
              重新分析
            </button>
          </div>
        </div>
        <p>原问题 · {report.turns[0].question}</p>
        <small>
          保留生成时的数据。重新分析将按当前账本重新预览，原版不变。
        </small>
        <ReportPaper report={report} revision={revision} includeAnswers />
      </div>
    </div>
  );
}
