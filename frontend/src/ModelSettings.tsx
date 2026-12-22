import { useEffect, useState } from "react";
import { api, post, reasonOf } from "./api";
import { SettingsHead } from "./QueryControls";
import { Chip, Notice } from "./ui";

const presets = {
  DeepSeek: {
    url: "https://api.deepseek.com",
    models: ["deepseek-flash", "deepseek-v4-pro"],
  },
  OpenAI: {
    url: "https://api.openai.com/v1",
    models: ["gpt-4.1-mini", "gpt-4.1", "gpt-4o-mini"],
  },
  Ollama: {
    url: "http://localhost:11434/v1",
    models: ["qwen3:8b", "llama3.2"],
  },
  自定义: { url: "", models: [] },
};
type Provider = keyof typeof presets;
export interface ModelConfig {
  version?: string;
  provider: Provider;
  model: string;
  base_url: string;
  key_configured: boolean;
  configured: boolean;
}
const path = "/ai/config";
export default function ModelSettings({
  back,
  onQuery,
}: {
  back: () => void;
  onQuery?: () => void;
}) {
  const [saved, setSaved] = useState<ModelConfig>();
  const [provider, setProvider] = useState<Provider>("DeepSeek");
  const [url, setUrl] = useState("");
  const [model, setModel] = useState("");
  const [key, setKey] = useState("");
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  function load(v: ModelConfig) {
    setProvider(v.provider);
    setModel(v.model);
    setUrl(v.base_url);
    setKey("");
    setVisible(false);
  }
  async function submit(mode: "init" | "save" | "check" | "tools" | "clear") {
    if (busy) return;
    if (
      mode === "clear" &&
      !window.confirm(
        "清除已保存的密钥并停用网页 AI 查询？手写查询和 MCP 不受影响。",
      )
    )
      return;
    setError("");
    setMessage("");
    setBusy(mode);
    try {
      const payload =
        mode === "clear" && saved
          ? {
              provider: saved.provider,
              model: saved.model,
              base_url: saved.base_url,
              clear_key: true,
            }
          : {
              provider,
              model,
              base_url: url,
              api_key: key.trim() || undefined,
            };
      if (mode === "tools") {
        const { supported } = await post<{ supported: boolean }>(
          "/ai/check-tools",
          payload,
        );
        const target = url + " · " + model + " · ";
        if (supported) setMessage(target + "支持多轮工具调用。");
        else
          setError(
            target + "只收到文本回复。可使用高级查询，AI 分析需支持工具调用。",
          );
      } else if (mode === "check") {
        await post("/ai/check", payload);
        setMessage("连接成功，模型已响应。测试不会保存配置。");
      } else {
        const config =
          mode === "init"
            ? await api<ModelConfig>(path)
            : await post<ModelConfig>(path, payload);
        setSaved(config);
        load(config);
        if (mode !== "init")
          setMessage(
            config.configured
              ? "已保存，可在统计图表的高级查询中提问。"
              : "已清除密钥，网页 AI 已停用。",
          );
      }
    } catch (e) {
      setError(reasonOf(e));
    } finally {
      setBusy("");
    }
  }
  useEffect(() => {
    void submit("init");
  }, []);
  const same =
    saved?.provider === provider && url.replace(/\/+$/, "") === saved?.base_url;
  const dirty = !same || !!key || saved?.model !== model;
  return (
    <section className="query-tools">
      <SettingsHead title="模型设置" back={back} />
      <p>使用 OpenAI 兼容接口生成 BQL。账本端负责校验、查询和计算。</p>
      {!saved ? (
        <>
          {error && <Notice tone="error">{error}</Notice>}
          <button disabled={!!busy} onClick={() => submit("init")}>
            {busy ? "读取中…" : "重试"}
          </button>
        </>
      ) : (
        <div className="settings-grid">
          <form
            className="panel card"
            onChange={() => {
              setError("");
              setMessage("");
            }}
            onSubmit={(e) => {
              e.preventDefault();
              void submit("save");
            }}
          >
            <div className="query-heading">
              <h2>模型与提供商</h2>
              {dirty && <Chip tone="warn">未保存</Chip>}
            </div>
            <label>
              服务提供商
              <select
                disabled={!!busy}
                value={provider}
                onChange={(e) => {
                  const name = e.target.value as Provider;
                  if (name === saved.provider) return load(saved);
                  setProvider(name);
                  setUrl(presets[name].url);
                  setModel(presets[name].models[0] || "");
                  setKey("");
                  setVisible(false);
                }}
              >
                {Object.keys(presets).map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            </label>
            <label>
              接口地址 · Base URL
              <input
                required
                disabled={!!busy}
                type="url"
                placeholder="https://example.com/v1"
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setKey("");
                }}
              />
            </label>
            <small>
              填写基础地址，系统会追加 /chat/completions。更换地址后需重填密钥。
            </small>
            <label>
              API Key
              <input
                disabled={!!busy}
                autoComplete="new-password"
                type={visible ? "text" : "password"}
                placeholder={
                  same && saved.key_configured
                    ? "已设置，留空保留原密钥"
                    : provider === "自定义" || provider === "Ollama"
                      ? "无认证的服务可留空"
                      : "手动输入 API Key"
                }
                value={key}
                onChange={(e) => setKey(e.target.value)}
              />
            </label>
            <div className="actions">
              <button
                className="ghost small"
                type="button"
                disabled={!key}
                onClick={() => setVisible(!visible)}
              >
                {visible ? "隐藏" : "显示"}新密钥
              </button>
              <button
                className="ghost small"
                type="button"
                disabled={!!busy || !saved.configured}
                onClick={() => submit("clear")}
              >
                清除密钥并停用
              </button>
            </div>
            <label>
              模型名称
              <input
                disabled={!!busy}
                list="models"
                required
                value={model}
                placeholder="输入或选择模型 ID"
                onChange={(e) => setModel(e.target.value)}
              />
            </label>
            <datalist id="models">
              {presets[provider].models.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
            {error && <Notice tone="error">{error}</Notice>}
            {message && <Notice>{message}</Notice>}
            <div className="actions">
              <button
                className="ghost"
                type="button"
                disabled={!!busy || !model || !url}
                onClick={() => submit("check")}
              >
                {busy === "check" ? "连接中…" : "测试连接"}
              </button>
              <button
                type="button"
                className="ghost"
                disabled={!!busy || !model || !url}
                onClick={() => submit("tools")}
              >
                {busy === "tools" ? "检测中…" : "测试工具调用"}
              </button>
              <button
                type="button"
                className="ghost"
                disabled={!!busy}
                onClick={() => {
                  load(saved);
                  setError("");
                  setMessage("");
                }}
              >
                还原
              </button>
              <button disabled={!!busy}>保存设置</button>
            </div>
          </form>
          <aside className="panel card">
            <div className="query-heading">
              <h2>当前使用</h2>
              <Chip tone={saved.configured ? "ok" : "muted"}>
                {saved.configured ? "已配置" : "未配置"}
              </Chip>
            </div>
            {saved.configured && (
              <strong>
                {saved.provider} · {saved.model}
              </strong>
            )}
            {saved.configured && onQuery && (
              <button
                type="button"
                className="ghost"
                disabled={dirty || !!busy}
                onClick={onQuery}
              >
                去查账
              </button>
            )}
            <h3>模型能看到什么？</h3>
            <p>
              高级查询只发送问题、上海日期、相关科目名和查询语法。AI
              分析会按你选择的权限发送工具结果，默认保护金额。
            </p>
            <p>
              连接测试只发送一条简短问候。工具测试用虚构口令验证两轮对话，不读账本。测试与生成都可能消耗模型额度。
            </p>
            <p className="muted">
              密钥保存在后端状态目录。请只使用可信服务，远程连接请使用 HTTPS。
            </p>
          </aside>
        </div>
      )}
    </section>
  );
}
