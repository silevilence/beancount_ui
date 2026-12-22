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
  fireEvent.click(screen.getByText("显示新密钥"));
  expect(key).toHaveAttribute("type", "text");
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
  fireEvent.change(screen.getByLabelText("模型名称"), {
    target: { value: "my-model" },
  });
  fireEvent.change(screen.getByLabelText(/Base URL/), {
    target: { value: "http://example.org/v1" },
  });
  fireEvent.click(screen.getByText("还原"));
  expect(screen.getByLabelText("模型名称")).toHaveValue("deepseek-flash");
  vi.spyOn(window, "confirm").mockReturnValue(true);
  fetcher.mockResolvedValueOnce({
    ok: true,
    json: async () => ({
      provider: "DeepSeek",
      model: "deepseek-flash",
      base_url: "https://api.deepseek.com",
      configured: false,
      key_configured: false,
    }),
  });
  fireEvent.click(screen.getByText("清除密钥并停用"));
  await screen.findByText("未配置");
  expect(
    JSON.parse(String(fetcher.mock.calls.at(-1)?.[1]?.body)).clear_key,
  ).toBe(true);
  fireEvent.click(screen.getByText("返回设置"));
  expect(screen.getByText("配置查询模型")).toBeVisible();
});

it("配置读取失败可重试", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockRejectedValueOnce(new Error("暂时离线"))
      .mockResolvedValue({
        ok: true,
        json: async () => ({
          provider: "自定义",
          model: "local",
          base_url: "http://localhost",
          configured: true,
          key_configured: false,
        }),
      }),
  );
  render(<Settings onChanged={async () => {}} initialEditor="model" />);
  await screen.findByText("暂时离线");
  fireEvent.click(screen.getByText("重试"));
  expect(await screen.findByLabelText("API Key")).toHaveAttribute(
    "placeholder",
    "无认证的服务可留空",
  );
});

it("单独检测工具能力，模型更改后清除结果", async () => {
  const fetcher = vi.fn(async (url: string) => ({
    ok: true,
    json: async () =>
      url === "/api/ai/check-tools"
        ? { supported: true }
        : {
            provider: "Ollama",
            model: "test-model",
            base_url: "http://localhost:11434/v1",
            configured: true,
          },
  }));
  vi.stubGlobal("fetch", fetcher);
  render(<Settings onChanged={async () => {}} />);
  fireEvent.click(screen.getByText("配置查询模型"));
  fireEvent.click(await screen.findByText("测试工具调用"));
  await screen.findByText(/test-model.*支持多轮工具调用/);
  fireEvent.change(screen.getByLabelText("模型名称"), {
    target: { value: "other" },
  });
  expect(screen.queryByText(/支持多轮工具调用/)).toBeNull();
});
