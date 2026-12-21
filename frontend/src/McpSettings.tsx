import { useEffect, useState } from "react";
import { api, post, reasonOf } from "./api";
import { CopyButton, SettingsHead } from "./QueryControls";
import { Notice, Chip } from "./ui";

interface Config {
  enabled: boolean;
  authorized: boolean;
  server: string;
  endpoint: string | null;
  token?: string | null;
  token_version?: string | null;
}
const path = "/mcp/config";
const tools = {
  get_ledger_info: "交易日期与币种",
  list_accounts: "科目清单",
  get_statistics: "收支统计",
  query_bql: "BQL 查询与明细",
  get_query_reference: "查询示例与记账口径",
};
export default function McpSettings({ back }: { back: () => void }) {
  const [saved, setSaved] = useState<Config>();
  const [server, setServer] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [token, setToken] = useState("");
  const [json, setJson] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [checked, setChecked] = useState("");
  const url = saved?.endpoint || location.origin + "/mcp";
  function reset(config: Config) {
    setEndpoint(config.endpoint || location.origin + "/mcp");
    setServer(config.server);
  }
  async function update(
    action: "check" | "toggle" | "rotate" | "revoke" | "save",
  ) {
    if (busy) return;
    if (
      ["rotate", "revoke"].includes(action) ||
      (action === "toggle" && saved?.enabled)
    ) {
      if (
        !window.confirm(
          "当前令牌将立即失效，已接入的客户端需要重新配置。继续吗？",
        )
      )
        return;
    }
    setBusy(true);
    setError("");
    try {
      const result =
        action === "check"
          ? await api<Config>(path)
          : await post<Config>(path, {
              ...(action === "toggle" ? { enabled: !saved?.enabled } : {}),
              ...(action === "save" ? { server, endpoint } : {}),
              action:
                action === "rotate" || action === "revoke" ? action : "save",
            });
      if (!saved || action === "save" || !dirty) reset(result);
      const { token: issued, ...config } = result;
      if (
        issued ||
        !config.authorized ||
        saved?.token_version !== config.token_version
      )
        setToken(issued || "");
      setSaved(config);
      setChecked(new Date().toLocaleTimeString("zh-CN"));
    } catch (e) {
      setError(reasonOf(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void update("check");
  }, []);
  const dirty = server !== saved?.server || endpoint !== url;
  const config = json
    ? JSON.stringify(
        {
          mcpServers: {
            [saved?.server || ""]: {
              type: "http",
              url,
              headers: { Authorization: "Bearer <YOUR_TOKEN>" },
            },
          },
        },
        null,
        2,
      )
    : "[mcp_servers." +
      saved?.server +
      "]\nurl = " +
      JSON.stringify(url) +
      '\nbearer_token_env_var = "BEANCOUNT_MCP_TOKEN"';
  return (
    <section className="query-tools">
      <SettingsHead title="MCP 服务" back={back} />
      <p>获授权的 Agent 能读取账本交易明细。请仅向可信客户端提供令牌。</p>
      {error && <Notice tone="error">{error}</Notice>}
      {!saved ? (
        <button disabled={busy} onClick={() => update("check")}>
          {busy ? "读取中…" : "重试"}
        </button>
      ) : (
        <div className="settings-grid">
          <div className="panel card">
            <div className="query-heading">
              <h2>启用 MCP 服务</h2>
              <button
                className="query-switch"
                role="switch"
                aria-label="启用 MCP 服务"
                aria-checked={saved.enabled}
                disabled={busy}
                onClick={() => update("toggle")}
              />
            </div>
            <div className="actions">
              <Chip tone={saved.enabled && saved.authorized ? "ok" : "muted"}>
                {!saved.enabled
                  ? "已关闭"
                  : saved.authorized
                    ? "运行中"
                    : "令牌已撤销"}
              </Chip>
              <small>本机状态 · {checked}</small>
              <button
                className="ghost small"
                disabled={busy}
                onClick={() => update("check")}
              >
                检查状态
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void update("save");
              }}
            >
              <label>
                服务地址 · Streamable HTTP
                <input
                  type="url"
                  required
                  value={endpoint}
                  onChange={(e) => setEndpoint(e.target.value)}
                />
              </label>
              <small>
                用于生成接入配置。后端固定监听
                /mcp，反向代理请填写外部完整地址。
              </small>
              <label>
                服务名称
                <input
                  required
                  pattern="[a-zA-Z0-9_\-]{1,32}"
                  value={server}
                  onChange={(e) => setServer(e.target.value)}
                />
              </label>
              {dirty ? (
                <div className="actions">
                  <button disabled={busy}>保存参数</button>
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => reset(saved)}
                  >
                    取消修改
                  </button>
                </div>
              ) : (
                <CopyButton label="复制地址" value={url} />
              )}
            </form>
            <h3>只读访问令牌</h3>
            {token ? (
              <>
                <Notice tone="warn">仅本次显示，请立即保存。</Notice>
                <input
                  aria-label="新令牌"
                  readOnly
                  value={token}
                  onFocus={(e) => e.target.select()}
                />
                <CopyButton value={token} label="复制令牌" />
              </>
            ) : (
              <p className="muted">
                {!saved.enabled
                  ? "启用时生成令牌。"
                  : saved.authorized
                    ? "令牌已设置，遗失后请重新生成。"
                    : "访问已阻止，请重新生成令牌。"}
              </p>
            )}
            <div className="actions">
              <button
                disabled={busy || !saved.enabled}
                className="ghost small"
                onClick={() => update("rotate")}
              >
                重新生成
              </button>
              <button
                className="ghost small"
                disabled={busy || !saved.authorized}
                onClick={() => update("revoke")}
              >
                撤销
              </button>
            </div>
          </div>
          <div className="panel card">
            <h2>快速接入</h2>
            <div className="actions">
              <button
                className={json ? "ghost small" : "small"}
                aria-pressed={!json}
                onClick={() => setJson(false)}
              >
                Codex
              </button>
              <button
                className={json ? "small" : "ghost small"}
                aria-pressed={json}
                onClick={() => setJson(true)}
              >
                JSON 模板
              </button>
            </div>
            <pre>{config}</pre>
            <CopyButton key={config} value={config} label="复制配置" />
            {dirty && <Notice tone="warn">模板使用已保存的参数。</Notice>}
            <p>
              {json
                ? "按客户端要求调整 JSON 字段，并将 <YOUR_TOKEN> 替换为访问令牌。"
                : "将配置加入 ~/.codex/config.toml，在客户端环境中设置 BEANCOUNT_MCP_TOKEN 后重新加载 Codex。"}
            </p>
            <p className="muted">
              配置不含令牌。服务启用且令牌有效时方可连接。
            </p>
            <details>
              <summary>只读工具 · 5 项</summary>
              {Object.entries(tools).map(([name, desc]) => (
                <p key={name}>
                  <code>{name}</code> · {desc}
                </p>
              ))}
            </details>
          </div>
        </div>
      )}
    </section>
  );
}
