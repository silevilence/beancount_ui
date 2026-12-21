import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import Settings from "./Settings";

it("MCP 默认关闭，启用后复制不含令牌的配置及单独的令牌", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, opts) => ({
      ok: true,
      json: async () => ({
        server: "myledger",
        endpoint: "https://book.example/mcp",
        enabled: !!opts?.body,
        authorized: !!opts?.body,
        token: opts?.body ? "test-token" : null,
      }),
    })),
  );
  render(<Settings onChanged={async () => {}} />);
  fireEvent.click(screen.getByText("配置 MCP 服务"));
  fireEvent.click(await screen.findByRole("switch"));
  await screen.findByText("运行中");
  fireEvent.click(screen.getByText("复制配置"));
  expect(writeText.mock.calls[0][0]).toContain("[mcp_servers.myledger]");
  expect(writeText.mock.calls[0][0]).not.toContain("test-token");
  fireEvent.click(screen.getByText("复制令牌"));
  expect(writeText).toHaveBeenLastCalledWith("test-token");
  fireEvent.click(screen.getByText("JSON 模板"));
  fireEvent.click(screen.getByText("复制配置"));
  expect(JSON.parse(writeText.mock.calls[2][0]).mcpServers.myledger.url).toBe(
    "https://book.example/mcp",
  );
});
