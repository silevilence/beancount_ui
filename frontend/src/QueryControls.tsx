import { useState } from "react";
import "./queryTools.css";

export function CopyButton({ value, label }: { value: string; label: string }) {
  const [status, setStatus] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus("已复制");
    } catch {
      setStatus("浏览器未允许复制，请选中内容手动复制。");
    }
  }
  return (
    <span className="query-copy">
      <button type="button" className="ghost small" onClick={copy}>
        {label}
      </button>
      {status && <small role="status">{status}</small>}
    </span>
  );
}

export function SettingsHead({
  title,
  back,
}: {
  title: string;
  back: () => void;
}) {
  return (
    <header className="query-heading">
      <h1>{title}</h1>
      <button type="button" className="ghost" onClick={back}>
        返回设置
      </button>
    </header>
  );
}
