import {
  TextConditions,
  invalidConditions,
  permissions,
} from "./TextConditions";
import { useState } from "react";
import { Notice, Segmented } from "../ui";
import { Dialog, Icon } from "./shared";
import {
  guardName,
  duration,
  halfYear,
  interval,
  modeName,
  type Scope,
  type Options,
  type Payload,
  type Preview,
} from "./types";

interface Props {
  scope: Scope;
  options: Options;
  close: () => void;
}

export function PreviewSwitch({
  checked,
  change,
  detail = false,
  disabled,
}: {
  checked: boolean;
  change: (value: boolean) => void;
  detail?: boolean;
  disabled?: boolean;
}) {
  return (
    <label
      className={detail ? "ar-preview-pref" : "ar-toggle"}
      title="关闭后，回车或点箭头会直接发送。此浏览器会记住选择。"
    >
      <span>
        发送前预览
        {detail && <small>关闭后，下次直接发送</small>}
      </span>
      <input
        type="checkbox"
        role="switch"
        aria-label="发送前预览"
        disabled={disabled}
        checked={checked}
        onChange={(e) => change(e.target.checked)}
      />
    </label>
  );
}

export function PrivacyControls({
  scope,
  change,
  compact = false,
  disabled,
}: {
  scope: Scope;
  change: (patch: Partial<Scope>) => void;
  compact?: boolean;
  disabled?: boolean;
}) {
  const deep = scope.mode === "deep";
  const toggle = (
    key: "hide_merchant" | "hide_note" | "protect",
    label: string,
    text: string,
  ) => (
    <label
      className={compact ? "ar-toggle" : "ar-switch"}
      title={compact ? text : undefined}
    >
      <span
        className={
          compact && key === "protect"
            ? scope.protect
              ? "ar-green"
              : "ar-red"
            : undefined
        }
      >
        {label}
        {!compact && <small>{text}</small>}
      </span>
      <input
        type="checkbox"
        role="switch"
        aria-label={label}
        disabled={disabled}
        checked={scope[key]}
        onChange={(e) => change({ [key]: e.target.checked })}
      />
    </label>
  );
  return (
    <>
      <Segmented
        label="分析权限"
        options={[
          { value: "summary", label: "汇总分析", hint: "仅查询时段和科目汇总" },
          {
            value: "deep",
            label: "深度分析",
            hint: "允许查询单笔收支，可分别隐藏商家和摘要",
          },
        ]}
        disabled={disabled}
        value={scope.mode}
        onChange={(v) => {
          if (v !== scope.mode)
            change(
              v === "deep"
                ? { mode: "deep" }
                : {
                    mode: "summary",
                    memo: undefined,
                    conditions: undefined,
                    compare_period: undefined,
                  },
            );
        }}
      />
      {!compact && (
        <p>
          {deep
            ? "可查询单笔收支。商家和摘要可分别隐藏。"
            : "仅允许按日期和收支科目汇总，不发送交易明细。"}
        </p>
      )}
      <div className={compact ? "ar-toggles" : undefined}>
        {toggle(
          "protect",
          "金额保护",
          "模型只收到金额和精确比例的随机代号，本地显示真实结果。",
        )}
        {deep && (
          <>
            {toggle(
              "hide_merchant",
              "隐藏商家",
              "模型只收到代号，对话在本地显示商家原名。",
            )}
            {toggle("hide_note", "隐藏摘要", "不显示或发送交易摘要。")}
          </>
        )}
      </div>
    </>
  );
}

export function SettingsDialog({
  options,
  scope,
  apply,
  close,
  hasReport,
}: Props & {
  apply: (scope: Scope) => void;
  hasReport: boolean;
}) {
  const [draft, set] = useState(scope);
  const deep = draft.mode === "deep";
  const invalid = !draft.start || !draft.end || draft.start > draft.end;
  const change = (patch: Partial<Scope>) =>
    set((prev) => ({ ...prev, share_amounts: false, ...patch }));
  const unchanged = JSON.stringify(draft) === JSON.stringify(scope);
  return (
    <Dialog
      title="分析设置"
      close={close}
      actions={
        <>
          <button className="ghost" onClick={close}>
            取消
          </button>
          <button
            disabled={
              invalid ||
              invalidConditions(draft) ||
              !draft.currency ||
              (!draft.protect && !draft.share_amounts)
            }
            onClick={() => (unchanged ? close() : apply(draft))}
          >
            {hasReport && !unchanged ? "开始新分析" : "应用设置"}
          </button>
        </>
      }
    >
      <h3>分析范围</h3>
      <div className="ar-date">
        <label>
          开始日期
          <input
            type="date"
            value={draft.start}
            onChange={(e) => change({ start: e.target.value })}
          />
        </label>
        <label>
          结束日期
          <input
            type="date"
            value={draft.end}
            onChange={(e) => change({ end: e.target.value })}
          />
        </label>
        <label>
          币种
          <select
            value={draft.currency}
            onChange={(e) => change({ currency: e.target.value })}
          >
            {options.currencies.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
      </div>
      {invalid && (
        <Notice tone="error">请检查日期，开始日期不能晚于结束日期。</Notice>
      )}
      <button
        className="ar-quiet ar-inline"
        onClick={() => change(halfYear(options.today))}
      >
        最近六个完整自然月
      </button>
      <h3>模型可用数据</h3>
      <PrivacyControls scope={draft} change={change} />
      {deep && <TextConditions scope={draft} change={change} />}
      {!draft.protect && (
        <label className="ar-risk">
          <input
            type="checkbox"
            checked={draft.share_amounts}
            onChange={(e) => change({ share_amounts: e.target.checked })}
          />
          我允许向所选模型发送问题中的数字、真实金额和精确比例
          {deep ? "，包括单笔收支" : ""}。
        </label>
      )}
      {hasReport && !unchanged && (
        <Notice tone="warn">
          修改权限或范围将结束当前会话。尚未保存的对话和报告会从页面移除。
        </Notice>
      )}
      <p>
        只适用于网页 AI
        分析。日期、分类、排名和趋势可能透露消费习惯。模型有时能判断金额为零，或结合公开价格推测金额。
      </p>
    </Dialog>
  );
}
function ModelTarget({ options }: { options: Options }) {
  return (
    <p className="ar-endpoint">
      {options.model.model} · {options.model.base_url}
    </p>
  );
}
export function PreviewDialog({
  options,
  scope,
  preview,
  close,
  confirm,
  adjust,
  autoPreview,
  setAutoPreview,
}: Props & {
  preview: Preview;
  confirm: () => void;
  adjust: () => void;
  autoPreview: boolean;
  setAutoPreview: (enabled: boolean) => void;
}) {
  return (
    <Dialog
      title="发送预览"
      close={close}
      actions={
        <>
          <PreviewSwitch checked={autoPreview} change={setAutoPreview} detail />
          <button className="ghost" onClick={adjust}>
            <Icon name="sliders" />
            调整设置
          </button>
          <button onClick={confirm}>确认发送</button>
        </>
      }
    >
      <ModelTarget options={options} />
      <h3 className={scope.protect ? "ar-green" : "ar-red"}>
        <Icon name={scope.protect ? "shield" : "warn"} />
        {modeName(scope)} · {guardName(scope)}
      </h3>
      <p>{interval(scope)}</p>
      {scope.mode === "deep" && (
        <p>
          备注权限 · {permissions[scope.memo || "off"]}
          {scope.memo === "read" && !scope.conditions && " · 可能外发备注原文"}
        </p>
      )}
      {preview.condition_label && (
        <>
          <h3>仅在本地执行的条件</h3>
          <pre>{preview.condition_label}</pre>
          <p>
            确认后，模型只能按日、周、月或科目汇总匹配结果。条件用代号替代，统计仍可能透露购买习惯。
            {scope.compare_period &&
              "已允许用同期全部收支计算占比和模拟结余。模型可得知占比能否计算，基准金额仅在本地展示。"}
          </p>
        </>
      )}
      {preview.stale && (
        <Notice tone="warn">账本校验失败，将使用上一次有效快照。</Notice>
      )}
      <h3>模型将看到的问题</h3>
      <pre>{preview.question}</pre>
      <p>
        {scope.protect
          ? "请核对遮蔽后的问题。请勿透露或确认金额，文字和暗语可能漏过遮蔽。"
          : "确认后允许发送真实金额与精确比例。请检查问题中的敏感信息。"}
      </p>
      <h3>后续查询示例</h3>
      <div className="ar-sample">
        <small>本地显示示例</small>
        <b>餐饮　25.50 {scope.currency}</b>
        <small>{scope.protect ? "模型收到随机代号" : "模型收到真实金额"}</small>
        <b>
          餐饮　{scope.protect ? "{{m_abcdefgh}}" : "25.50"} {scope.currency}
        </b>
        {scope.mode === "deep" && !scope.conditions && (
          <span>
            {scope.hide_merchant ? "商家代号" : "街角食堂"} ·{" "}
            {scope.hide_note ? "摘要隐藏" : "午饭"}
          </span>
        )}
      </div>
      <p>
        {scope.conditions
          ? "不提供单笔记录。"
          : scope.mode === "deep"
            ? "可查单笔记录，模型可能看出交易笔数。"
            : "工具仅提供汇总，不发送商家、摘要或单笔明细。"}
        {scope.protect &&
          "模型能看到日期、科目、排名、变化方向和模拟所选的预算档位，有时能判断零值或结合外部信息推测金额。"}
      </p>
      <p>
        确认后可连续调用工具，最多 {preview.limit} 次，最长{" "}
        {duration(preview.time_limit)}，可能消耗模型额度。
      </p>
      <details>
        <summary>查看本次提问的首个请求（不含密钥）</summary>
        <pre>{JSON.stringify(preview.request, null, 2)}</pre>
      </details>
    </Dialog>
  );
}
export function Records({
  requests,
  options,
  close,
}: {
  requests: Payload[];
  options: Options;
  close: () => void;
}) {
  return (
    <Dialog title="模型可见记录" close={close}>
      <ModelTarget options={options} />
      <p>以下为已返回步骤的实际请求正文，不含认证信息。仅在当前会话保留。</p>
      {requests.map((r, i) => (
        <details key={i} open={i === requests.length - 1}>
          <summary>
            第 {i + 1} 轮 · {r.messages.length} 条消息
          </summary>
          <pre>{JSON.stringify(r, null, 2)}</pre>
        </details>
      ))}
    </Dialog>
  );
}
