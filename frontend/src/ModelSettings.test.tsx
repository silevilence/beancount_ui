import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import Settings from "./Settings";

it("可测试并保存手动设置的 DeepSeek 密钥，切换提供商不带出密钥", async () => {
  const fetcher = vi.fn(async (url: string, opts?: RequestInit) => ({
    ok: true,
    json: async () => ({
      provider: "DeepSeek",
      model: "deepseek-flash",
      base_url: "https://api.deepseek.com",
      configured: !!opts,
      key_configured: !!opts,
    }),
  }));
  vi.stubGlobal("fetch", fetcher);
  render(<Settings onChanged={async () => {}} />);
  fireEvent.click(screen.getByText("配置查询模型"));
  const key = await screen.findByLabelText("API Key");
  fireEvent.change(key, { target: { value: "test-only" } });
  fireEvent.click(screen.getByText("测试连接"));
  await screen.findByText(/连接成功/);
  expect(JSON.parse(String(fetcher.mock.calls.at(-1)?.[1]?.body)).api_key).toBe(
    "test-only",
  );
  fireEvent.click(screen.getByText("保存设置"));
  await screen.findByText("已配置");
  expect(key).toHaveValue("");
  fireEvent.change(screen.getByLabelText("服务提供商"), {
    target: { value: "Ollama" },
  });
  expect(screen.getByLabelText("模型名称")).toHaveValue("qwen3:8b");
  expect(key).toHaveValue("");
});
