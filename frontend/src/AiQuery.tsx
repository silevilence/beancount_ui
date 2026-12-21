import { useEffect, useState } from "react";
import { api, reasonOf } from "./api";
import type { ModelConfig } from "./ModelSettings";
import { Notice } from "./ui";

const prompts = [
  "过去六个完整自然月每月餐饮支出是多少？",
  "上个月各类支出分别是多少？",
  "近半年按月汇总收入",
  "本月购物支出是多少？",
];
export interface Previous {
  question: string;
  query: string;
}
interface Props {
  onModel: () => void;
  onAsk: (q: string, version?: string) => void;
  caption: string;
  busy: boolean;
  generating: boolean;
  history: Previous[];
  onLoad: (item: Previous) => void;
}
export default function AiQuery({
  onModel,
  onAsk,
  caption,
  busy,
  generating,
  history,
  onLoad,
}: Props) {
  const [question, setQuestion] = useState("");
  const [model, setModel] = useState<ModelConfig>();
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    api<ModelConfig>("/ai/config", { signal: abort.signal })
      .then(setModel)
      .catch((e) => {
        if (!abort.signal.aborted) setError(reasonOf(e));
      });
    return () => abort.abort();
  }, []);
  return (
    <div className="ai-query">
      <div className="query-heading">
        <h2>AI 查询</h2>
        <button
          className="ghost small"
          disabled={!history.length || busy}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          查询历史 · {history.length}
        </button>
      </div>
      {open && (
        <div className="query-history">
          {history.map((item, i) => (
            <button
              type="button"
              className="ghost small"
              disabled={busy}
              key={i}
              onClick={() => {
                setQuestion(item.question);
                onLoad(item);
                setOpen(false);
              }}
            >
              {item.question} · 载入 BQL
            </button>
          ))}
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setOpen(false);
          onAsk(question.trim(), model?.version);
        }}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 500 160"
          preserveAspectRatio="none"
        >
          {Array.from({ length: 20 }, (_, i) => (
            <path
              key={i}
              d={`M0 ${155 - i * 3} C120 ${122 + i * 3} 157 ${-20 + i * 7} 300 ${59 + i * 1.8} S429 ${100 - i * 6} 520 ${22 + i * 2}`}
            />
          ))}
        </svg>
        <textarea
          aria-label="查账问题"
          placeholder={prompts[0]}
          rows={2}
          maxLength={1000}
          disabled={busy}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              if (question.trim() && model?.configured)
                e.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <div className="query-heading">
          <button
            className="ghost small"
            type="button"
            onClick={onModel}
            disabled={busy}
            title="模型设置"
          >
            {model?.configured ? model.model : "配置查询模型"}
          </button>
          <button disabled={!model?.configured || busy || !question.trim()}>
            {generating ? "生成 BQL 中…" : busy ? "正在查询…" : "生成并查询"}
          </button>
        </div>
      </form>
      <p className="muted small">
        {model?.configured
          ? model.provider +
            " · " +
            model.base_url +
            " 将收到问题、日期、相关科目和 BQL 说明。交易明细与结果只在账本端处理。"
          : "先配置模型即可提问，手写 BQL 仍可直接运行。"}
      </p>
      {caption && caption !== question.trim() && (
        <Notice tone="warn">问题已修改，下方仍是上次查询结果。</Notice>
      )}
      <div className="actions">
        {["半年餐饮趋势", "上月支出分类", "近半年收入", "本月购物"].map(
          (s, i) => (
            <button
              key={s}
              disabled={busy}
              className="ghost small"
              onClick={() => setQuestion(prompts[i])}
            >
              {s}
            </button>
          ),
        )}
      </div>
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}
