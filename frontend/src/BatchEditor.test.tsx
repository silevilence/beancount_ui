import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import BatchEditor, { draftKey } from "./BatchEditor";
import type { Journal } from "./api";
import { shanghaiToday } from "./format";

const journal: Journal = {
  date: "2026-09-29",
  revision: "a".repeat(64),
  view_revision: "a".repeat(64),
  stale: false,
  errors: [],
  transactions: [],
  expenses: {},
  income: {},
  sync: "待提交",
  accounts: [
    { name: "Expenses:Food", currencies: [] },
    { name: "Assets:Cash", currencies: [] },
    { name: "Income:Salary", currencies: [] },
  ],
};
const ok = (data: unknown) => ({ ok: true, json: async () => data });
const bad = (detail: string) => ({
  ok: false,
  status: 409,
  json: async () => ({ detail }),
});
const preview = (requestId: string) => ({
  request_id: requestId,
  revision: journal.revision,
  items: [
    {
      item: 1,
      target: "txs/2026/09.bean",
      raw: '2026-09-29 * "预览原文"\n  Expenses:Food 1 CNY\n  Assets:Cash -1 CNY\n',
    },
  ],
  diffs: { "txs/2026/09.bean": "+new" },
  warnings: ["第 1 笔含零金额"],
});
interface Recorded {
  url: string;
  body: unknown;
}

/** 从记录下来的请求体读取字符串字段；字段缺失或类型不符时返回空串。 */
function textOf(body: unknown, key: string): string {
  if (body && typeof body === "object" && key in body) {
    const value = (body as Record<string, unknown>)[key];
    if (typeof value === "string") return value;
  }
  return "";
}
const props = { journal, onClose: vi.fn(), onSaved: vi.fn(async () => {}) };

it("配置收货页入口后仍可在补记工作台单独处理账单和退款", async () => {
  stubFetch();
  const onOpenOrders = vi.fn();
  render(<BatchEditor {...props} onOpenOrders={onOpenOrders} />);
  fireEvent.click(screen.getByRole("button", { name: /淘宝订单/ }));
  expect(await screen.findByText("单独付款 / 退款")).toBeInTheDocument();
  expect(screen.getByText("将处理加入草稿")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "打开订单与收货" }));
  expect(onOpenOrders).toHaveBeenCalledOnce();
});

it("切换非淘宝快捷模板重置购物付款方式，淘宝保留已选方式", async () => {
  setup({ form: base, items: [], orderMode: "deferred" });
  fireEvent.click(screen.getByRole("button", { name: "淘宝 / 88VIP" }));
  expect(screen.getByLabelText("购物付款方式")).toHaveValue("deferred");
  fireEvent.click(screen.getByRole("button", { name: "超市" }));
  expect(screen.getByLabelText("购物付款方式")).toHaveValue("");
  fireEvent.change(screen.getByLabelText("购物付款方式"), {
    target: { value: "paid" },
  });
  fireEvent.click(screen.getByRole("button", { name: "工资 / 奖金" }));
  fireEvent.click(screen.getByRole("button", { name: "淘宝 / 88VIP" }));
  expect(screen.getByLabelText("购物付款方式")).toHaveValue("");
});
const base = {
  date: "2026-09-29",
  amount: "1",
  payee: "店",
  narration: "消费",
  currency: "CNY",
  category: "Expenses:Food",
  payment: "Assets:Cash",
  note: "备注",
};

/** 按端点返回合法形状的 fetch stub，避免模板/订单把预览对象当数组。 */
function stubFetch(
  seed: Parameters<typeof setup>[0] = undefined,
  failures: {
    preview?: boolean;
    previewOffline?: boolean;
    commit?: boolean;
    offline?: boolean;
    journal?: boolean;
  } = {},
) {
  if (seed) localStorage.setItem(draftKey(journal), JSON.stringify(seed));
  const requests: Recorded[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, options?: RequestInit) => {
      const body: unknown = options?.body
        ? JSON.parse(String(options.body))
        : undefined;
      requests.push({ url, body });
      if (url.includes("journal") && failures.journal) return bad("校验失败");
      if (url.includes("orders")) return ok([]);
      if (url.includes("income/days")) return ok([]);
      if (url.includes("templates")) return ok([]);
      if (url.includes("batch/preview")) {
        if (failures.previewOffline) throw new Error("offline");
        if (failures.preview) return bad("第 1 笔：校验失败");
        return ok(preview(textOf(body, "request_id")));
      }
      if (url.includes("finance/compose"))
        return ok({ business: "ordinary", raw: "转账 20 CNY" });
      if (url.includes("commit")) {
        if (failures.offline) throw new Error("offline");
        if (failures.commit) return bad("预览后账本已修改");
        return ok({ revision: journal.revision });
      }
      return ok(journal);
    }),
  );
  return requests;
}

function setup(
  seed?: object,
  failures: {
    preview?: boolean;
    previewOffline?: boolean;
    commit?: boolean;
    offline?: boolean;
    journal?: boolean;
  } = {},
) {
  const requests = stubFetch(seed, failures);
  return { ...render(<BatchEditor {...props} />), requests };
}

const fillDaily = (amount: string) => {
  fireEvent.change(screen.getByLabelText("支出分类"), {
    target: { value: "Expenses:Food" },
  });
  fireEvent.change(screen.getByLabelText("付款账户"), {
    target: { value: "Assets:Cash" },
  });
  fireEvent.change(screen.getByLabelText("实付金额"), {
    target: { value: amount },
  });
  fireEvent.click(screen.getByText("加入草稿"));
};

/** 草稿单元格：托盘与轨道都会显示笔数，断言统一在托盘内进行。 */
const tray = () =>
  within(screen.getByRole("complementary", { name: "待入账草稿" }));

it("补记金额失焦规范化并持久保留在草稿", async () => {
  setup();
  await act(async () => {});
  const input = screen.getByLabelText("实付金额");
  fireEvent.change(input, { target: { value: " 2,000.10 " } });
  fireEvent.blur(input);
  expect(input).toHaveValue("2000.10");
  fillDaily("2000.10");
  const draft = JSON.parse(localStorage.getItem(draftKey(journal))!);
  expect(draft.items[0].entry.amount).toBe("2000.10");
});

it("余额宝重新进入默认上海今天，独立于旧日常表单及已有草稿", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-05T16:01:00Z"));
  try {
    const { unmount } = setup({
      task: "income",
      form: { ...base, date: "2026-10-05" },
      items: [{ business: "ordinary", entry: base }],
    });
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        "/api/income/days?start=2026-09-30&end=2026-10-06",
        undefined,
      ),
    );
    expect(screen.getByLabelText("收益结束日")).toHaveValue("2026-10-06");
    expect(
      screen.queryByText(/当前录入日期为 2026-10-05/),
    ).not.toBeInTheDocument();
    vi.setSystemTime(new Date("2026-10-06T16:01:00Z"));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(screen.getByLabelText("收益结束日")).toHaveValue("2026-10-07");
    expect(screen.getByLabelText("收益起始日")).toHaveValue("2026-10-01");
    fireEvent.change(screen.getByLabelText("收益结束日"), {
      target: { value: "2026-10-04" },
    });
    vi.setSystemTime(new Date("2026-10-07T16:01:00Z"));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(screen.getByLabelText("收益结束日")).toHaveValue("2026-10-04");
    fireEvent.click(screen.getByRole("button", { name: "新记录改用今天" }));
    expect(screen.getByLabelText("收益结束日")).toHaveValue("2026-10-08");
    expect(screen.getByLabelText("收益起始日")).toHaveValue("2026-10-02");
    fireEvent.click(screen.getByRole("button", { name: /日常消费/ }));
    expect(screen.getByLabelText("补记日期")).toHaveValue("2026-10-05");
    expect(
      JSON.parse(localStorage.getItem(draftKey(journal))!).items[0].entry.date,
    ).toBe(base.date);
    unmount();
  } finally {
    vi.useRealTimers();
  }
});

it("余额宝账户选择按账本保存，重新打开自动恢复", async () => {
  const incomeJournal = {
    ...journal,
    accounts: [
      ...journal.accounts,
      { name: "Income:Interest:其他利息:余额宝收益", currencies: [] },
      { name: "Assets:Current:余额宝", currencies: [] },
    ],
  };
  stubFetch();
  vi.mocked(fetch).mockImplementation(
    async (url) =>
      ok(String(url).includes("journal") ? incomeJournal : []) as Response,
  );
  const mounted = render(<BatchEditor {...props} journal={incomeJournal} />);
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "作业类型" })).getByRole(
      "button",
      { name: /余额宝收益/ },
    ),
  );
  await waitFor(() =>
    expect(screen.getByLabelText("收益账户")).toHaveValue(
      "Income:Interest:其他利息:余额宝收益",
    ),
  );
  expect(screen.getByLabelText("收益到账账户")).toHaveValue(
    "Assets:Current:余额宝",
  );
  fireEvent.change(screen.getByLabelText("收益账户"), {
    target: { value: "Income:Salary" },
  });
  fireEvent.change(screen.getByLabelText("收益到账账户"), {
    target: { value: "Assets:Cash" },
  });
  mounted.unmount();
  const reopened = render(<BatchEditor {...props} journal={incomeJournal} />);
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "作业类型" })).getByRole(
      "button",
      { name: /余额宝收益/ },
    ),
  );
  await waitFor(() =>
    expect(screen.getByLabelText("收益账户")).toHaveValue("Income:Salary"),
  );
  expect(screen.getByLabelText("收益到账账户")).toHaveValue("Assets:Cash");
  reopened.unmount();
  render(
    <BatchEditor
      {...props}
      journal={{ ...incomeJournal, identity: "another-ledger" }}
    />,
  );
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "作业类型" })).getByRole(
      "button",
      { name: /余额宝收益/ },
    ),
  );
  await waitFor(() =>
    expect(screen.getByLabelText("收益账户")).toHaveValue(
      "Income:Interest:其他利息:余额宝收益",
    ),
  );
});

it("淘宝订单处理默认今天，不沿用零笔草稿中旧的日常录入日期", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-01T16:01:00Z"));
  localStorage.setItem(
    draftKey(journal),
    JSON.stringify({
      form: { ...base, date: "2026-10-01" },
      items: [],
    }),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.includes("orders"))
        return ok([
          {
            id: "old-order",
            date: "2026-09-27",
            payee: "淘宝",
            narration: "发带",
            mode: "deferred",
            total: "12",
            unpaid: "12",
            refunded: "0",
            currency: "CNY",
            account: "Liabilities:PayAfter",
            categories: { "Expenses:Food": "12" },
          },
        ]);
      if (url.includes("templates")) return ok([]);
      return ok(journal);
    }),
  );
  try {
    expect(shanghaiToday()).toBe("2026-10-02");
    await act(async () => {
      render(<BatchEditor {...props} />);
    });
    fireEvent.click(screen.getByRole("button", { name: /淘宝订单/ }));
    fireEvent.click(await screen.findByText("淘宝 · 发带"));
    expect(screen.getByLabelText("本次处理日期")).toHaveValue("2026-10-02");
    expect(
      screen.queryByText(/当前录入日期为 2026-10-01/),
    ).not.toBeInTheDocument();
    const addOrder = () => {
      fireEvent.change(screen.getByLabelText("实际付款 / 收款账户"), {
        target: { value: "Assets:Cash" },
      });
      fireEvent.click(
        screen.getByLabelText(/我已从|我已收到|我确认待付款减少/),
      );
      fireEvent.click(screen.getByRole("button", { name: "将处理加入草稿" }));
    };
    addOrder();
    expect(
      JSON.parse(localStorage.getItem(draftKey(journal))!).items[0].order.date,
    ).toBe("2026-10-02");
    fireEvent.click(screen.getByText("淘宝 · 发带"));
    vi.setSystemTime(new Date("2026-10-02T16:01:00Z"));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(screen.getByLabelText("本次处理日期")).toHaveValue("2026-10-03");
    expect(fetch).toHaveBeenCalledWith(
      "/api/journal?day=2026-10-03",
      undefined,
    );
    fireEvent.change(screen.getByLabelText("本次处理日期"), {
      target: { value: "2026-09-30" },
    });
    vi.setSystemTime(new Date("2026-10-03T16:01:00Z"));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(screen.getByLabelText("本次处理日期")).toHaveValue("2026-09-30");
    expect(screen.getByText(/当前录入日期为 2026-09-30/)).toBeInTheDocument();
    addOrder();
    expect(
      JSON.parse(localStorage.getItem(draftKey(journal))!).items.map(
        (item: { order: { date: string } }) => item.order.date,
      ),
    ).toEqual(["2026-10-02", "2026-09-30"]);
    fireEvent.click(screen.getByRole("button", { name: "新记录改用今天" }));
    fireEvent.click(screen.getByText("淘宝 · 发带"));
    expect(screen.getByLabelText("本次处理日期")).toHaveValue("2026-10-04");
    fireEvent.click(screen.getByRole("button", { name: /日常消费/ }));
    expect(screen.getByLabelText("补记日期")).toHaveValue("2026-10-01");
  } finally {
    vi.useRealTimers();
  }
});

it("上次转账入账后，次日打开空白日常补记不再提示改用今天", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-09-29T12:00:00+08:00"));
    const mounted = setup();
    fireEvent.click(
      screen.getByRole("button", { name: /转账 \/ 还款 \/ 余额/ }),
    );
    fireEvent.change(screen.getByLabelText("转出账户"), {
      target: { value: "Assets:Cash" },
    });
    fireEvent.change(screen.getByLabelText("转入 / 还款账户"), {
      target: { value: "Assets:Cash" },
    });
    fireEvent.change(screen.getByLabelText("转入金额"), {
      target: { value: "20" },
    });
    fireEvent.click(screen.getByText("生成分录"));
    fireEvent.click(await screen.findByText("将转账加入草稿"));
    fireEvent.click(screen.getByText("整批预览并校验"));
    fireEvent.click(await screen.findByText("确认整批入账"));
    await screen.findByText(/整批已入账/);
    mounted.unmount();
    vi.setSystemTime(new Date("2026-09-30T12:00:00+08:00"));
    render(
      <BatchEditor {...props} journal={{ ...journal, date: "2026-09-30" }} />,
    );
    expect(tray().getByText("0 笔")).toBeInTheDocument();
    expect(screen.queryByText("新记录改用今天")).not.toBeInTheDocument();
    expect(screen.getByLabelText("补记日期")).toHaveValue("2026-09-30");
    fireEvent.click(
      screen.getByRole("button", { name: /转账 \/ 还款 \/ 余额/ }),
    );
    expect(screen.getByLabelText("转入金额")).toHaveValue("");
    expect(screen.getByLabelText("转出账户")).toHaveValue("Assets:Cash");
    expect(screen.getByLabelText("交易日期")).toHaveValue("2026-09-30");
  } finally {
    vi.useRealTimers();
  }
});

it.each(["转账", "余额断言"])(
  "旧版本未完成的%s保留原日期，不影响空白日常补记",
  async (mode) => {
    const fields = {
      account: "Assets:Cash",
      amount: "77",
      target: "",
      currency: "CNY",
      fee: "0",
      fee_account: "",
      note: "",
    };
    const { requests } = setup({
      form: {
        ...base,
        amount: "",
        note: "",
        payee: "",
        narration: "",
        date: "2026-09-28",
      },
      items: [],
      financeForm:
        mode === "转账"
          ? { ...fields, kind: "transfer" }
          : { ...fields, kind: "transfer", amount: "", otherMode: fields },
    });
    expect(screen.getByLabelText("补记日期")).toHaveValue(journal.date);
    fillDaily("3");
    fireEvent.click(
      screen.getByRole("button", { name: /转账 \/ 还款 \/ 余额/ }),
    );
    if (mode === "余额断言")
      fireEvent.click(screen.getByRole("button", { name: mode }));
    expect(
      screen.getByLabelText(/交易日期|核对日期（当日开始时）/),
    ).toHaveValue("2026-09-28");
    expect(screen.getByLabelText(/转入金额|预期余额/)).toHaveValue("77");
    fireEvent.click(
      screen.getByText(mode === "转账" ? "生成分录" : "核对差额"),
    );
    await act(async () => {});
    expect(
      requests.find(({ url }) => url.endsWith("/finance/compose"))?.body,
    ).toMatchObject({
      date: "2026-09-28",
      amount: "77",
    });
    const saved = JSON.parse(localStorage.getItem(draftKey(journal))!);
    expect(saved.items[0].entry.date).toBe(journal.date);
  },
);

it("空白补记跨天自动跟随今天", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-09-29T23:59:00+08:00"));
    setup();
    await act(async () => {});
    vi.setSystemTime(new Date("2026-09-30T00:01:00+08:00"));
    fireEvent.focus(window);
    await act(async () => {});
    expect(screen.queryByText("新记录改用今天")).not.toBeInTheDocument();
    expect(screen.getByLabelText("补记日期")).toHaveValue("2026-09-30");
    fillDaily("12");
    const saved = JSON.parse(localStorage.getItem(draftKey(journal))!);
    expect(saved.items[0].entry.date).toBe("2026-09-30");
  } finally {
    vi.useRealTimers();
  }
});

it.each(["补记日期", "实付金额"])("跨天保留已经填写的%s", async (field) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-09-29T23:59:00+08:00"));
    setup();
    fireEvent.change(screen.getByLabelText(field), {
      target: { value: field === "补记日期" ? "2026-09-28" : "2" },
    });
    vi.setSystemTime(new Date("2026-09-30T00:01:00+08:00"));
    fireEvent.focus(window);
    await act(async () => {});
    expect(screen.getByLabelText("补记日期")).toHaveValue(
      field === "补记日期" ? "2026-09-28" : journal.date,
    );
    expect(screen.getByText("新记录改用今天")).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

it("重新打开已清空的补记草稿时采用当前工作台日期", () => {
  setup({
    form: {
      ...base,
      date: "2026-09-28",
      amount: "",
      payee: "",
      narration: "",
      note: "",
    },
    items: [],
  });
  expect(screen.getByLabelText("补记日期")).toHaveValue(journal.date);
});

it("恢复未完成内容和待入账记录时保留原日期并明确提示", () => {
  setup({
    form: { ...base, date: "2026-09-28" },
    items: [{ business: "ordinary", entry: { ...base, date: "2026-09-28" } }],
  });
  expect(screen.getByLabelText("补记日期")).toHaveValue("2026-09-28");
  expect(screen.getByText(/当前录入日期为 2026-09-28/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "新记录改用今天" }));
  expect(screen.getByLabelText("补记日期")).toHaveValue(shanghaiToday());
  const saved = JSON.parse(localStorage.getItem(draftKey(journal))!);
  expect(saved.items[0].entry.date).toBe("2026-09-28");
  expect(saved.form.amount).toBe(base.amount);
});

it.each([false, true])(
  "整批入账清空录入内容，次日重新打开采用工作台日期（先断网：%s）",
  async (offline) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-29T12:00:00+08:00"));
    try {
      const seed = {
        form: {
          ...base,
          splits: [{ category: "Expenses:Food", amount: "1", note: "明细" }],
        },
        items: [{ business: "ordinary", entry: base }],
        advancedRaw: '2026-09-29 * "原文"',
        postingLines: [
          {
            account: "Assets:Cash",
            amount: "1",
            currency: "CNY",
            note: "分录",
          },
        ],
        templateValues: { payee: "店", amount: "1" },
        incomeAccounts: { payment: "Assets:Cash", category: "Income:Salary" },
      };
      const failures = { offline };
      const mounted = setup(seed, failures);
      fireEvent.click(screen.getByText("整批预览并校验"));
      await screen.findByText("第 1 笔含零金额");
      fireEvent.click(screen.getByText("确认整批入账"));
      if (screen.queryByRole("button", { name: "按这些日期入账" }))
        fireEvent.click(screen.getByRole("button", { name: "按这些日期入账" }));
      if (offline) {
        await screen.findByText(/offline/);
        expect(
          JSON.parse(localStorage.getItem(draftKey(journal))!),
        ).toMatchObject(seed);
        failures.offline = false;
        fireEvent.click(screen.getByText("重试原批次保存"));
      }
      await screen.findByText(/整批已入账/);
      const saved = JSON.parse(localStorage.getItem(draftKey(journal))!);
      expect(saved.form).toEqual({
        ...base,
        payee: "",
        narration: "",
        amount: "",
        note: "",
        splits: [],
      });
      expect(saved.items).toEqual([]);
      expect(saved.pending).toBeUndefined();
      expect(saved.advancedRaw).toBe("");
      expect(
        saved.postingLines.some(
          (line: { account: string; amount: string; note: string }) =>
            line.account || line.amount || line.note,
        ),
      ).toBe(false);
      expect(saved.templateValues).toEqual({});
      expect(saved.incomeAccounts).toEqual(seed.incomeAccounts);
      mounted.unmount();

      vi.setSystemTime(new Date("2026-09-30T12:00:00+08:00"));
      render(
        <BatchEditor {...props} journal={{ ...journal, date: "2026-09-30" }} />,
      );
      expect(screen.getByLabelText("补记日期")).toHaveValue("2026-09-30");
      expect(
        screen.queryByRole("button", { name: "新记录改用今天" }),
      ).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  },
);

it("整批入账成功即可关闭补记，即使日记账仍在刷新", async () => {
  stubFetch({ form: base, items: [{ business: "ordinary", entry: base }] });
  const respond = vi.mocked(fetch).getMockImplementation()!;
  let finishCommit!: () => void;
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    if (String(url).endsWith("/commit")) {
      await new Promise<void>((resolve) => {
        finishCommit = resolve;
      });
    }
    return respond(url, options);
  });
  let finishRefresh!: () => void;
  const onSaved = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finishRefresh = resolve;
      }),
  );
  render(<BatchEditor {...props} onSaved={onSaved} />);
  fireEvent.click(screen.getByText("整批预览并校验"));
  fireEvent.click(await screen.findByText("确认整批入账"));
  const confirm = screen.queryByRole("button", { name: "按这些日期入账" });
  if (confirm) fireEvent.click(confirm);
  const close = screen.getByRole("button", { name: "关闭补记" });
  await waitFor(() => expect(finishCommit).toBeTypeOf("function"));
  expect(close).toBeDisabled();
  expect(onSaved).not.toHaveBeenCalled();
  await act(async () => finishCommit());
  await screen.findByText(/整批已入账/);
  expect(onSaved).toHaveBeenCalledOnce();
  expect(close).toBeEnabled();
  fireEvent.click(close);
  expect(props.onClose).toHaveBeenCalled();
  await act(async () => finishRefresh());
});

it("十笔草稿恢复、固定日期、整批请求重试保持身份", async () => {
  vi.stubGlobal("crypto", {
    getRandomValues: crypto.getRandomValues.bind(crypto),
  });
  const requests = stubFetch();
  const mounted = render(<BatchEditor {...props} />);
  fireEvent.change(screen.getByLabelText("支出分类"), {
    target: { value: "Expenses:Food" },
  });
  fireEvent.change(screen.getByLabelText("付款账户"), {
    target: { value: "Assets:Cash" },
  });
  for (let i = 0; i < 10; i++) {
    fireEvent.change(screen.getByLabelText("实付金额"), {
      target: { value: "1.20" },
    });
    fireEvent.click(screen.getByText("加入草稿"));
  }
  expect(
    JSON.parse(localStorage.getItem(draftKey(journal))!).items,
  ).toHaveLength(10);
  expect(tray().getByText("10 笔")).toBeInTheDocument();
  mounted.unmount();
  const failures = { offline: true };
  const remount = setup(undefined, failures);
  expect(screen.getByLabelText("补记日期")).toHaveValue("2026-09-29");
  expect(tray().getByText("10 笔")).toBeInTheDocument();
  fireEvent.click(screen.getByText("整批预览并校验"));
  expect(await screen.findByText("第 1 笔")).toBeInTheDocument();
  expect(screen.getAllByText("txs/2026/09.bean")).toHaveLength(2);
  expect(screen.getByText("第 1 笔含零金额")).toBeInTheDocument();
  fireEvent.click(screen.getByText("确认整批入账"));
  if (screen.queryByRole("button", { name: "按这些日期入账" }))
    fireEvent.click(screen.getByRole("button", { name: "按这些日期入账" }));
  expect(await screen.findByText(/offline/)).toBeInTheDocument();
  failures.offline = false;
  fireEvent.click(screen.getByText("重试原批次保存"));
  await waitFor(() => expect(props.onSaved).toHaveBeenCalled());
  const commits = remount.requests.filter((call) => call.url === "/api/commit");
  expect(commits).toHaveLength(2);
  expect(commits[0].body).toEqual(commits[1].body);
  expect(
    JSON.parse(localStorage.getItem(draftKey(journal))!).items,
  ).toHaveLength(0);
  expect(screen.getByText(/整批已入账/)).toBeInTheDocument();
  remount.unmount();
});

it("草稿逐笔取回修改、移除、复制与高级原文预览", async () => {
  const { requests, unmount } = setup({
    form: base,
    items: [{ business: "ordinary", entry: base }],
  });
  fireEvent.click(screen.getByText("复制上一条"));
  expect(screen.getByLabelText("实付金额")).toHaveValue("1");
  fireEvent.click(screen.getByText("取回修改"));
  expect(screen.queryByText("取回修改")).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("购物付款方式"), {
    target: { value: "deferred" },
  });
  fireEvent.click(screen.getByText("加入草稿"));
  expect(
    JSON.parse(localStorage.getItem(draftKey(journal))!).items[0].order.kind,
  ).toBe("deferred");
  fireEvent.click(screen.getByText("移除"));
  fireEvent.click(screen.getByRole("button", { name: /高级分录/ }));
  fireEvent.change(screen.getByLabelText("高级业务路由"), {
    target: { value: "ordinary" },
  });
  fireEvent.change(screen.getByLabelText("高级 Beancount 原文"), {
    target: { value: '2026-09-29 * "原文"' },
  });
  fireEvent.click(screen.getByText("加入草稿"));
  expect(screen.getByText("日常消费 · 原文")).toBeInTheDocument();
  fireEvent.click(screen.getByText("取回修改"));
  expect(screen.getByLabelText("高级 Beancount 原文")).toHaveValue(
    '2026-09-29 * "原文"',
  );
  fireEvent.click(screen.getByText("加入草稿"));
  fireEvent.click(screen.getByText("整批预览并校验"));
  await screen.findByText("第 1 笔含零金额");
  /** 预览请求体由本测试的 stub 记录，形状即 BatchMutation。 */
  const sent = requests.find((call) => call.url === "/api/batch/preview")!
    .body as {
    items: { raw: string }[];
  };
  expect(sent.items[0].raw).toContain("原文");
  fireEvent.click(screen.getByText("取消预览并修改"));
  fireEvent.click(screen.getByText("关闭补记"));
  expect(props.onClose).toHaveBeenCalled();
  unmount();
});

it("作业分区切换、模板快捷入口与草稿计数", async () => {
  const { requests } = setup();
  expect(screen.getByText(/还没有草稿/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "工资 / 奖金" }));
  expect(screen.getByLabelText("到账金额")).toBeInTheDocument();
  expect(screen.getByLabelText("收入账户")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("到账金额"), {
    target: { value: "9000" },
  });
  fireEvent.change(screen.getByLabelText("收入账户"), {
    target: { value: "Income:Salary" },
  });
  fireEvent.change(screen.getByLabelText("到账账户"), {
    target: { value: "Assets:Cash" },
  });
  fireEvent.click(screen.getByText("加入草稿"));
  expect(tray().getByText("1 笔")).toBeInTheDocument();
  expect(tray().getAllByText("9,000.00 CNY")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: /转账 \/ 还款 \/ 余额/ }));
  expect(screen.getByRole("group", { name: "账户业务" })).toBeInTheDocument();
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "作业类型" })).getByRole(
      "button",
      { name: /余额宝收益/ },
    ),
  );
  expect(await screen.findByText("核对日期")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /淘宝订单/ }));
  expect(await screen.findByText("单独付款 / 退款")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /模板与推荐/ }));
  expect(screen.getByText("将当前组合固定为模板")).toBeInTheDocument();
  expect(requests.some((call) => call.url.includes("/templates"))).toBe(true);
});

it("预览失败保留草稿，版本冲突允许重新预览，模板日期保持选中值", async () => {
  const failures = { preview: true, commit: false };
  setup(
    {
      form: base,
      items: [{ business: "ordinary", entry: base }],
      task: "daily",
    },
    failures,
  );
  fireEvent.click(screen.getByText("整批预览并校验"));
  expect(await screen.findByText(/校验失败/)).toBeInTheDocument();
  expect(tray().getByText("1 笔")).toBeInTheDocument();
  expect(screen.queryByText("已预览待确认")).not.toBeInTheDocument();
  expect(tray().getByRole("button", { name: "取回修改" })).toBeEnabled();
  failures.preview = false;
  fireEvent.click(screen.getByText("整批预览并校验"));
  await screen.findByText("确认整批入账");
  failures.commit = true;
  fireEvent.click(screen.getByText("确认整批入账"));
  if (screen.queryByRole("button", { name: "按这些日期入账" }))
    fireEvent.click(screen.getByRole("button", { name: "按这些日期入账" }));
  await screen.findByText(/预览后账本已修改/);
  fireEvent.click(screen.getByText("取消预览并修改"));
  fireEvent.click(screen.getByRole("button", { name: "工资 / 奖金" }));
  expect(screen.getByLabelText("到账金额")).toHaveValue("");
  expect(screen.getByLabelText("工资 / 奖金备注")).toHaveValue("");
  fireEvent.change(screen.getByLabelText("补记日期"), {
    target: { value: "2026-10-01" },
  });
  fireEvent.click(screen.getByRole("button", { name: "淘宝 / 88VIP" }));
  expect(screen.getByLabelText("补记日期")).toHaveValue("2026-10-01");
  expect(screen.getByLabelText("摘要")).toHaveValue("88VIP每日红包");
});

it("并行页面修改与存储配额失败不会覆盖草稿", () => {
  setup({ form: base, items: [] });
  const key = draftKey(journal);
  const original = localStorage.getItem(key)!;
  localStorage.setItem(key, "other");
  fireEvent.change(screen.getByLabelText("商户"), {
    target: { value: "新店" },
  });
  expect(screen.getByText(/另一页面/)).toBeInTheDocument();
  expect(localStorage.getItem(key)).toBe("other");
  localStorage.setItem(key, original);
  const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("quota");
  });
  fireEvent.click(screen.getByText("加入草稿"));
  expect(screen.getByText(/quota/)).toBeInTheDocument();
  spy.mockRestore();
});

it("损坏的草稿明确报告并锁定，不能静默覆盖", () => {
  localStorage.setItem(draftKey(journal), "bad json");
  setup();
  expect(screen.getByText(/草稿读取失败/)).toBeInTheDocument();
  expect(screen.getByText("加入草稿")).toBeDisabled();
  expect(localStorage.getItem(draftKey(journal))).toBe("bad json");
});

it("账户加载失败明确显示，取消对话框可返回", async () => {
  const { unmount } = setup(undefined, { journal: true });
  expect(await screen.findByText(/校验失败/)).toBeInTheDocument();
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { bubbles: true }));
  expect(props.onClose).toHaveBeenCalled();
  unmount();
});

it("业务面板加入的草稿进入托盘并标注待预览", async () => {
  setup({ form: base, items: [] });
  fireEvent.click(screen.getByRole("button", { name: /转账 \/ 还款 \/ 余额/ }));
  fireEvent.change(screen.getByLabelText("转出账户"), {
    target: { value: "Assets:Cash" },
  });
  fireEvent.change(screen.getByLabelText("转入 / 还款账户"), {
    target: { value: "Assets:Cash" },
  });
  fireEvent.change(screen.getByLabelText("转入金额"), {
    target: { value: "20" },
  });
  fireEvent.change(screen.getByLabelText("账户币种"), {
    target: { value: "CNY" },
  });
  fireEvent.click(screen.getByText("生成分录"));
  fireEvent.click(await screen.findByText("将转账加入草稿"));
  expect(tray().getByText("1 笔")).toBeInTheDocument();
  expect(tray().getByText("转账 · 原文")).toBeInTheDocument();
  expect(tray().getByText(/金额以预览为准/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /高级分录/ }));
  fireEvent.change(screen.getByLabelText("高级业务路由"), {
    target: { value: "phone" },
  });
  fireEvent.change(screen.getByLabelText("高级 Beancount 原文"), {
    target: { value: '2026-09-29 * "话费"' },
  });
  const form = screen.getByLabelText("高级 Beancount 原文").closest("form")!;
  fireEvent.keyDown(form, { key: "Enter", ctrlKey: true });
  expect(tray().getByText("2 笔")).toBeInTheDocument();
  expect(tray().getByText("话费 · 原文")).toBeInTheDocument();
});

it("ctrl 加回车加入草稿，可在托盘追加多笔", async () => {
  setup({ form: base, items: [] });
  fillDaily("2.5");
  expect(tray().getByText("1 笔")).toBeInTheDocument();
  const form = screen.getByLabelText("商户").closest("form")!;
  fireEvent.change(screen.getByLabelText("实付金额"), {
    target: { value: "3" },
  });
  fireEvent.keyDown(form, { key: "Enter", ctrlKey: true });
  expect(tray().getByText("2 笔")).toBeInTheDocument();
  fireEvent.click(screen.getByText("整批预览并校验"));
  expect(await screen.findByText("第 1 笔")).toBeInTheDocument();
});

it("转账未完成的填写可跨面板恢复，余额断言可就地改日期", async () => {
  setup({ form: base, items: [] });
  fireEvent.click(screen.getByRole("button", { name: /转账 \/ 还款 \/ 余额/ }));
  fireEvent.change(screen.getByLabelText("转入金额"), {
    target: { value: "77" },
  });
  fireEvent.click(screen.getByRole("button", { name: /高级分录 多分录/ }));
  fireEvent.click(screen.getByRole("button", { name: /转账 \/ 还款 \/ 余额/ }));
  expect(screen.getByLabelText("转入金额")).toHaveValue("77");
  fireEvent.click(screen.getByRole("button", { name: "余额断言" }));
  fireEvent.change(screen.getByLabelText("核对日期（当日开始时）"), {
    target: { value: "2026-09-15" },
  });
  fireEvent.change(screen.getByLabelText("核对日期（当日开始时）"), {
    target: { value: "" },
  });
  expect(screen.getByLabelText("核对日期（当日开始时）")).toHaveValue(
    "2026-09-15",
  );
  const saved = JSON.parse(localStorage.getItem(draftKey(journal))!);
  expect(saved.financeForm.date).toBe("2026-09-15");
  expect(saved.form.date).toBe(base.date);
  fireEvent.click(screen.getByRole("button", { name: "转账" }));
  expect(screen.getByLabelText("交易日期")).toHaveValue(base.date);
  expect(screen.getByLabelText("转入金额")).toHaveValue("77");
});

it("预览网络中断后重开沿用原批次，服务器拒绝后直接取回第 1 笔", async () => {
  const failures = { previewOffline: true, preview: false };
  const seed = { form: base, items: [{ business: "yuebao", entry: base }] };
  const first = setup(seed, failures);
  fireEvent.click(screen.getByText("整批预览并校验"));
  await screen.findByText("预览结果待核对");
  const pending = JSON.parse(localStorage.getItem(draftKey(journal))!).pending;
  expect(pending.request_id).toBeTruthy();
  expect(screen.queryByText("确认整批入账")).not.toBeInTheDocument();
  first.unmount();
  failures.previewOffline = false;
  failures.preview = true;
  const second = setup(undefined, failures);
  fireEvent.click(screen.getByText("整批预览并校验"));
  const fix = await screen.findByRole("button", { name: "修改第 1 笔" });
  expect(
    second.requests.find((r) => r.url.includes("/batch/preview"))?.body,
  ).toMatchObject({ request_id: pending.request_id });
  fireEvent.click(fix);
  expect(screen.getByText(/正在修改第 1 笔/)).toBeVisible();
  expect(screen.getByLabelText("到账金额")).toHaveValue(base.amount);
  expect(tray().getByText("0 笔")).toBeInTheDocument();
});
it("已有还款原文草稿标出业务与账户，取回后保留完整原文", async () => {
  const raw =
    '2026-09-29 * "信用账户还款"\n  Assets:Cash -20 CNY\n  Liabilities:Card 20 CNY\n';
  setup({
    form: base,
    items: [{ business: "ordinary", accountOperation: "repayment", raw }],
  });
  expect(tray().getByText("信用账户还款 · 原文")).toBeVisible();
  fireEvent.click(tray().getByRole("button", { name: "取回修改" }));
  expect(screen.getByLabelText("高级 Beancount 原文")).toHaveValue(raw);
});

it("逐日收益在切换作业、重开和校验失败后保留原金额，加入时只清已入托盘的日期", async () => {
  const a = "2026-09-18",
    b = "2026-09-19";
  localStorage.setItem(
    draftKey(journal),
    JSON.stringify({
      form: base,
      items: [],
      incomeValues: { [a]: "0.47" },
      incomeRange: { start: a, end: b },
      incomeAccounts: { category: "Income:Salary", payment: "Assets:Cash" },
    }),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      ok(
        url.includes("/income/days")
          ? [
              { date: a, records: [] },
              { date: b, records: [] },
            ]
          : url.includes("/templates")
            ? []
            : journal,
      ),
    ),
  );
  const income = () =>
    fireEvent.click(
      within(screen.getByRole("navigation", { name: "作业类型" })).getByRole(
        "button",
        { name: /余额宝收益/ },
      ),
    );
  const open = () => render(<BatchEditor {...props} />);
  const first = open();
  income();
  expect(await screen.findByLabelText(`实际收益 ${a}`)).toHaveValue("0.47");
  fireEvent.change(screen.getByLabelText(`实际收益 ${b}`), {
    target: { value: "0.3.1" },
  });
  fireEvent.click(screen.getByRole("button", { name: /转账 \/ 还款 \/ 余额/ }));
  income();
  expect(await screen.findByLabelText(`实际收益 ${b}`)).toHaveValue("0.3.1");
  first.unmount();
  open();
  income();
  expect(await screen.findByLabelText(`实际收益 ${b}`)).toHaveValue("0.3.1");
  expect(
    screen.getByRole("button", { name: "将已填收益加入草稿" }),
  ).toBeDisabled();
  fireEvent.change(screen.getByLabelText(`实际收益 ${b}`), {
    target: { value: "0.31" },
  });
  fireEvent.click(screen.getByRole("button", { name: "将已填收益加入草稿" }));
  const saved = JSON.parse(localStorage.getItem(draftKey(journal))!);
  expect(
    saved.items.map((item: { entry: { amount: string } }) => item.entry.amount),
  ).toEqual(["0.47", "0.31"]);
  expect(saved.incomeValues).toEqual({});
});
