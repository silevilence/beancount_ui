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
  const toggle = (
    key: "hide_merchant" | "hide_note" | "protect",
    label: string,
    text: string,
  ) => (
    <label className="ar-switch">
      <span>
        {label}
        <small>{text}</small>
      </span>
      <input
        type="checkbox"
        role="switch"
        aria-label={label}
        checked={draft[key]}
        onChange={(e) => change({ [key]: e.target.checked })}
      />
    </label>
  );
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
      <Segmented
        label="分析权限"
        options={[
          { value: "summary", label: "汇总分析" },
          { value: "deep", label: "深度分析" },
        ]}
        value={draft.mode}
        onChange={(v) => change({ mode: v === "deep" ? "deep" : "summary" })}
      />
      <p>
        {deep
          ? "可查询单笔收支。商家和摘要可分别隐藏。"
          : "仅允许按日期和收支科目汇总，不发送交易明细。"}
      </p>
      {toggle(
        "protect",
        "金额保护",
        "发给模型的账本金额和计算出的精确比例用随机代号替代。本地仍显示真实结果。",
      )}
      {deep && (
        <>
          {toggle("hide_merchant", "隐藏商家", "用本次分析专用的代号分组。")}
          {toggle("hide_note", "隐藏摘要", "不显示或发送交易摘要。")}
        </>
      )}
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
}: Props & {
  preview: Preview;
  confirm: () => void;
  adjust: () => void;
}) {
  return (
    <Dialog
      title="发送预览"
      close={close}
      actions={
        <>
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
        {scope.mode === "deep" && (
          <span>
            {scope.hide_merchant ? "商家代号" : "街角食堂"} ·{" "}
            {scope.hide_note ? "摘要隐藏" : "午饭"}
          </span>
        )}
      </div>
      <p>
        {scope.mode === "deep"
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
