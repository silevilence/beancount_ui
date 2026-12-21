import { useState } from "react";
import LayoutDialog from "./LayoutDialog";
import SyncDialog from "./SyncDialog";
import RecoveryHelp from "./RecoveryHelp";
import McpSettings from "./McpSettings";
import ModelSettings from "./ModelSettings";

/** One settings entry point; editors keep their existing validation and storage. */
export default function Settings({
  onChanged,
  onQuery,
  grocy,
  initialEditor = "",
}: {
  onChanged: () => Promise<void>;
  onQuery?: () => void;
  grocy?: React.ReactNode;
  initialEditor?: string;
}) {
  const [editor, setEditor] = useState(initialEditor);
  if (editor === "model")
    return <ModelSettings back={() => setEditor("")} onQuery={onQuery} />;
  if (editor === "mcp") return <McpSettings back={() => setEditor("")} />;
  return (
    <section className="settings-page">
      <header className="page-heading">
        <p className="eyebrow">PREFERENCES / 日常配置</p>
        <h1>设置</h1>
        <p className="muted">管理账本的录入规则、备份连接与库存服务。</p>
      </header>
      <div className="settings-grid">
        <section className="panel card">
          <h2>布局与业务模板</h2>
          <p>
            配置文件路由、包含关系与录入字段。沿用当前账本规则，预览后启用。
          </p>
          <button onClick={() => setEditor("layout")}>编辑布局与模板</button>
        </section>
        <section className="panel card">
          <h2>GitHub 与自动备份</h2>
          <p>
            管理 GitHub 认证、网络代理和定时备份。立即备份仍可从顶部快捷进入。
          </p>
          <button onClick={() => setEditor("backup")}>编辑备份设置</button>
        </section>
        <section className="panel card">
          <h2>AI 查询模型</h2>
          <p>选择云端或本地模型，管理接口地址和密钥，并测试连接。</p>
          <button onClick={() => setEditor("model")}>配置查询模型</button>
        </section>
        <section className="panel card">
          <h2>MCP 服务</h2>
          <p>让外部 Agent 只读查询账本，管理令牌并复制客户端配置。</p>
          <button onClick={() => setEditor("mcp")}>配置 MCP 服务</button>
        </section>
        <section className="panel card settings-wide">
          <h2>Grocy 连接与入库默认值</h2>
          {grocy ?? (
            <p className="muted">库存联动尚未配置；普通记账可继续使用。</p>
          )}
        </section>
      </div>
      <p className="muted small">
        账本目录、服务监听与访问认证由部署配置管理。
      </p>
      <RecoveryHelp />
      {editor === "layout" && (
        <LayoutDialog onClose={() => setEditor("")} onChanged={onChanged} />
      )}
      {editor === "backup" && (
        <SyncDialog onClose={() => setEditor("")} onChanged={onChanged} />
      )}
    </section>
  );
}
