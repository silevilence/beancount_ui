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

it("修改接入地址后刷新模板，支持撤销、轮换及关闭", async () => {
  let cfg = {
    enabled: true,
    authorized: true,
    server: "books",
    endpoint: null,
  };
  const fetcher = vi.fn(async (_url, opts) => {
    if (opts?.body) {
      const { action, ...params } = JSON.parse(opts.body);
      cfg = {
        ...cfg,
        ...params,
        authorized: (params.enabled ?? cfg.enabled) && action !== "revoke",
      };
    }
    return { ok: true, json: async () => ({ ...cfg }) };
  });
  vi.stubGlobal("fetch", fetcher);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  render(<Settings onChanged={async () => {}} initialEditor="mcp" />);
  const name = await screen.findByLabelText("服务名称");
  fireEvent.change(name, { target: { value: "ledger" } });
  fireEvent.click(screen.getByText("取消修改"));
  expect(name).toHaveValue("books");
  fireEvent.change(screen.getByLabelText(/服务地址/), {
    target: { value: "https://nas.example/mcp" },
  });
  fireEvent.click(screen.getByText("保存参数"));
  await screen.findByText(/nas.example/);
  expect(JSON.parse(fetcher.mock.calls.at(-1)?.[1].body)).not.toHaveProperty(
    "enabled",
  );
  fireEvent.click(screen.getByText("撤销"));
  await screen.findByText("令牌已撤销");
  fireEvent.click(screen.getByText("重新生成"));
  await screen.findByText("运行中");
  fireEvent.click(screen.getByRole("switch"));
  await screen.findByText("已关闭");
  fireEvent.click(screen.getByText("返回设置"));
  expect(screen.getByText("配置 MCP 服务")).toBeVisible();
});
