"use strict";
const providers = [
  {
    title: "OpenAI",
    url: "https://api.openai.com/v1",
    models: ["gpt-4.1-mini", "gpt-4.1", "gpt-4o-mini"],
  },
  {
    title: "DeepSeek",
    url: "https://api.deepseek.com/v1",
    models: ["deepseek-chat", "deepseek-reasoner"],
  },
  {
    title: "Ollama · 本地",
    url: "http://localhost:11434/v1",
    models: ["qwen3:8b", "llama3.2"],
    local: true,
  },
  { title: "自定义 · OpenAI 兼容", url: "", models: [] },
];
function errorFor(id, text) {
  $(id + "Error").textContent = text;
  $(id).setAttribute("aria-invalid", Boolean(text));
  return !text;
}
function validUrl(value) {
  try {
    const u = new URL(value);
    return (
      ["https:", "http:"].includes(u.protocol) &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      !/[\s"'<>\\]/.test(value)
    );
  } catch {
    return false;
  }
}
function checkFields(ids, validate) {
  const failed = ids.filter((id) => !validate(id));
  if (failed.length) $(failed[0]).focus();
  return !failed.length;
}
const options = (list) =>
  list.map((v) => "<option>" + v + "</option>").join("");
$("provider").innerHTML = options(providers.map((p) => p.title));
const modelIds = ["base", "key", "customModel"];
const mock = "demo-only-0000";
let active = {
    id: 0,
    url: providers[0].url,
    key: mock,
    name: providers[0].models[0],
  },
  testTimer;
function fillModel(value) {
  $("provider").selectedIndex = value.id;
  const p = providers[value.id];
  $("base").value = value.url;
  $("key").value = value.key;
  $("optional").textContent = p.local ? "本地服务可留空" : "";
  $("modelName").innerHTML =
    options(p.models) + '<option value="">自定义模型…</option>';
  const custom = !p.models.includes(value.name);
  $("modelName").value = custom ? "" : value.name;
  $("customModel").hidden = !custom;
  $("customModel").value = custom ? value.name : "";
  revealKey(false);
  modelIds.forEach((id) => errorFor(id, ""));
  changed();
}
function formValue() {
  return {
    id: $("provider").selectedIndex,
    url: $("base").value.trim(),
    key: $("key").value.trim(),
    name: $("modelName").value || $("customModel").value.trim(),
  };
}
function changed() {
  clearTimeout(testTimer);
  $("testModel").disabled = false;
  $("testResult").textContent = "";
  $("dirty").textContent =
    JSON.stringify(active) !== JSON.stringify(formValue()) ? "未保存" : "";
}
function revealKey(show) {
  $("key").type = show ? "text" : "password";
  $("showKey").innerHTML = icon(show ? "hide" : "eye");
  $("showKey").setAttribute(
    "aria-label",
    show ? "隐藏模拟密钥" : "显示模拟密钥",
  );
}
function renderModel() {
  const name = providers[active.id].title;
  $("activeModel").innerHTML =
    "<strong>" +
    esc(active.name) +
    "</strong><p>" +
    name +
    ' · OpenAI 兼容接口</p><a class="accent" href="#query">使用此模型查账 ' +
    icon("next") +
    "</a>";
  $("using").innerHTML =
    icon("cube") + "<span>" + esc(active.name) + "</span>" + icon("next");
  $("using").title = name + " · 前往模型设置";
}
function validateModel(id) {
  const v = formValue();
  return errorFor(
    id,
    {
      base:
        !validUrl(v.url) &&
        "请填写完整的 HTTP 或 HTTPS 地址，不含凭据或查询参数。",
      key: !providers[v.id].local && !v.key && "请填入演示密钥。",
      customModel: !v.name && "请输入模型名称。",
    }[id] || "",
  );
}
$("provider").onchange = () => {
  const id = $("provider").selectedIndex,
    p = providers[id];
  fillModel(
    id === active.id
      ? active
      : { id, url: p.url, key: "", name: p.models[0] || "" },
  );
};
$("modelName").onchange = () => {
  $("customModel").hidden = Boolean($("modelName").value);
  errorFor("customModel", "");
  if (!$("customModel").hidden) $("customModel").focus();
};
$("modelForm").oninput = changed;
modelIds.forEach((id) => {
  $(id).onblur = () => validateModel(id);
  $(id).oninput = () => errorFor(id, "");
});
$("showKey").onclick = () => revealKey($("key").type === "password");
$("mockKey").onclick = () => {
  $("key").value = mock;
  errorFor("key", "");
  changed();
};
$("testModel").onclick = () => {
  if (!checkFields(modelIds, validateModel)) return;
  $("testModel").disabled = true;
  $("testResult").className = "";
  $("testResult").textContent = "正在模拟连接…";
  testTimer = setTimeout(() => {
    $("testModel").disabled = false;
    const fail =
      formValue().key === "invalid" || formValue().url.includes(".invalid");
    $("testResult").className = fail ? "error" : "ok";
    $("testResult").textContent = fail
      ? "模拟连接失败，请核对地址与密钥。"
      : "模拟连接成功 · 186 ms · " + formValue().name;
  }, 650);
};
$("discardModel").onclick = () => fillModel(active);
$("modelForm").onsubmit = (e) => {
  e.preventDefault();
  if (!checkFields(modelIds, validateModel)) return;
  active = formValue();
  fillModel(active);
  renderModel();
  toast("已更新网页查询模型");
};
fillModel(active);
renderModel();

let enabled = false,
  token = "",
  format = "toml",
  serial = 0,
  serviceTimer;
let saved = { endpoint: $("endpoint").value, server: $("server").value };
const paramIds = Object.keys(saved);
const toolsList = {
  get_ledger_info: "账本时间范围与币种",
  list_accounts: "科目清单",
  get_statistics: "收支统计",
  query_bql: "只读查询与交易明细",
  get_query_reference: "查询示例与记账口径",
};
$("tools").innerHTML = Object.entries(toolsList)
  .map(([k, v]) => "<div><dt>" + k + "</dt><dd>" + v + "</dd></div>")
  .join("");
function issue() {
  token = "demo-readonly-" + String(++serial).padStart(4, "0");
}
function status(note = "") {
  clearTimeout(serviceTimer);
  $("checkMcp").disabled = false;
  const ready = enabled && token;
  $("toggle").setAttribute("aria-checked", enabled);
  $("service").innerHTML =
    '<span class="badge ' +
    (ready ? "" : enabled ? "warn" : "off") +
    '"><i></i>' +
    (ready ? "运行中" : enabled ? "等待授权" : "已关闭") +
    "</span><span>" +
    esc(
      note ||
        (ready
          ? "模拟服务 · 5 项只读工具"
          : enabled
            ? "令牌已撤销，外部访问已阻止"
            : "启用后可使用只读令牌接入"),
    ) +
    "</span>";
  $("token").value = token;
  $("token").placeholder = enabled
    ? "已撤销，请重新生成"
    : "启用服务后自动生成";
  $("rotate").disabled = !enabled;
  $("copyToken").disabled = $("revoke").disabled = !token || !enabled;
  renderConfig();
}
function renderConfig() {
  const toml = format === "toml",
    dirty = !$("saveParams").hidden;
  $("toml").setAttribute("aria-pressed", toml);
  $("json").setAttribute("aria-pressed", !toml);
  $("filename").textContent = toml ? "config.toml" : "mcp.json";
  const code = toml
    ? "[mcp_servers." +
      saved.server +
      ']\nurl = "' +
      saved.endpoint +
      '"\nbearer_token_env_var = "BEANCOUNT_MCP_TOKEN"'
    : JSON.stringify(
        {
          mcpServers: {
            [saved.server]: {
              type: "http",
              url: saved.endpoint,
              headers: { Authorization: "Bearer <YOUR_TOKEN>" },
            },
          },
        },
        null,
        2,
      );
  $("preview").innerHTML = highlight(code);
  $("steps").innerHTML = toml
    ? "<ol><li>复制配置，加入 <code>~/.codex/config.toml</code>。</li><li>单独复制令牌，在客户端环境中设置 <code>BEANCOUNT_MCP_TOKEN</code>。</li><li>重新加载 Codex，检查工具列表。</li></ol>"
    : "<ol><li>复制 JSON 模板，按客户端要求调整字段。</li><li>把 <code>&lt;YOUR_TOKEN&gt;</code> 换成访问令牌。请勿分享含令牌的配置。</li></ol>";
  $("configNote").textContent = dirty
    ? "参数尚未保存，当前模板使用上次保存的值。"
    : !enabled
      ? "可提前复制模板。服务已关闭，客户端暂时无法连接。"
      : !token
        ? "请先重新生成令牌，更新客户端后再连接。"
        : "复制的配置不含令牌。演示地址和令牌仅用于预览。";
}
$("toggle").onclick = () => {
  enabled = !enabled;
  if (enabled && !token) issue();
  status();
  toast(enabled ? "模拟服务已启用" : "模拟服务已关闭");
};
$("checkMcp").onclick = () => {
  $("checkMcp").disabled = true;
  $("service").textContent = "正在检查模拟服务…";
  serviceTimer = setTimeout(
    () =>
      status(
        "刚刚检查 · " +
          (enabled && token
            ? "模拟响应 32 ms"
            : enabled
              ? "缺少有效令牌"
              : "未启用"),
      ),
    550,
  );
};
$("rotate").onclick = () => {
  const replace = () => {
    issue();
    status();
    toast("已生成新的演示令牌");
  };
  if (!token) return replace();
  confirmAction(
    "重新生成令牌？",
    "原令牌将立即失效，需要同步更新客户端。",
    "重新生成",
    replace,
  );
};
$("revoke").onclick = () =>
  confirmAction(
    "撤销访问令牌？",
    "使用此令牌的 Agent 将失去读取权限，网页查询不受影响。",
    "确认撤销",
    () => {
      token = "";
      status();
      toast("演示令牌已撤销");
    },
  );
function validateParam(id) {
  const v = $(id).value.trim();
  return errorFor(
    id,
    id === "server"
      ? /^[\w-]+$/.test(v)
        ? ""
        : "仅使用英文字母、数字、下划线和短横线。"
      : validUrl(v)
        ? ""
        : "请填写完整的 HTTP 或 HTTPS 服务地址，不含凭据或查询参数。",
  );
}
function paramsChanged() {
  $("saveParams").hidden = paramIds.every(
    (id) => $(id).value.trim() === saved[id],
  );
  $("copyUrl").disabled = !$("saveParams").hidden;
  renderConfig();
}
paramIds.forEach((id) => {
  $(id).onblur = () => validateParam(id);
  $(id).oninput = () => {
    errorFor(id, "");
    paramsChanged();
  };
});
$("discardParams").onclick = () => {
  paramIds.forEach((id) => {
    $(id).value = saved[id];
    errorFor(id, "");
  });
  paramsChanged();
};
$("params").onsubmit = (e) => {
  e.preventDefault();
  if (!checkFields(paramIds, validateParam)) return;
  paramIds.forEach((id) => (saved[id] = $(id).value.trim()));
  paramsChanged();
  status();
  toast("已更新客户端配置");
};
$("copyUrl").onclick = () => copyText($("copyUrl"), saved.endpoint, "服务地址");
$("copyToken").onclick = () => copyText($("copyToken"), token, "演示令牌");
$("copyConfig").onclick = () =>
  copyText($("copyConfig"), $("preview").textContent, "客户端配置");
["toml", "json"].forEach(
  (id) =>
    ($(id).onclick = () => {
      format = id;
      renderConfig();
    }),
);
status();
