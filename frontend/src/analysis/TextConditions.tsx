import type { Scope, Term } from "./types";

const labels = {
  merchant: "商家",
  narration: "摘要",
  transaction_memo: "交易备注",
  posting_memo: "分录备注",
};
export const permissions = {
  off: "禁止访问",
  local: "仅本地匹配",
  read: "允许读取",
};
const ops = {
  equals: "等于",
  contains: "包含",
  excludes: "不含",
  starts_with: "开头是",
  ends_with: "结尾是",
  is_empty: "未填写",
  in: "等于任一",
  any_contains: "包含任一",
};

function fields(s: Scope) {
  return (Object.keys(labels) as Term["field"][]).filter((f) =>
    f === "merchant"
      ? !s.hide_merchant
      : f === "narration"
        ? !s.hide_note
        : !!s.memo && s.memo !== "off",
  );
}
function multiple(op: Term["op"]) {
  return op === "in" || op === "any_contains";
}

export function invalidConditions(s: Scope) {
  const allowed = fields(s);
  return (
    (s.memo === "local" && !s.conditions?.length) ||
    s.conditions?.flat().some(
      (t) =>
        !allowed.includes(t.field) ||
        (t.op !== "is_empty" &&
          (!t.word.trim() ||
            (multiple(t.op) &&
              (t.word.split("|").length > 6 ||
                t.word
                  .trim()
                  .split("|")
                  .some((w) => !w || w.trim() !== w))))),
    )
  );
}
export function TextConditions({
  scope,
  change,
}: {
  scope: Scope;
  change: (patch: Partial<Scope>) => void;
}) {
  const clauses = scope.conditions || [];
  const allowed = fields(scope);
  const blank = (field: Term["field"]): Term => ({
    field,
    op: "contains",
    word: "",
  });
  function replace(i: number, terms: Term[]) {
    const next = clauses
      .map((c, k) => (k === i ? terms : c))
      .filter((c) => c.length);
    change({
      conditions: next.length ? next : undefined,
      compare_period: next.length ? scope.compare_period : undefined,
    });
  }
  return (
    <section className="ar-conditions">
      <label>
        备注权限
        <select
          value={scope.memo || "off"}
          onChange={(e) => {
            const memo = e.target.value as Scope["memo"];
            change({
              memo,
              ...(memo === "local" && !clauses.length
                ? { conditions: [[blank("posting_memo")]] }
                : {}),
            });
          }}
        >
          {Object.entries(permissions).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {scope.memo === "read" && (
        <p className="ar-red">
          模型可能收到交易及分录备注。请检查是否含价格、订单号或个人信息。
        </p>
      )}
      {scope.memo === "local" && (
        <p>
          把私密词填在这里，提问时可写「按月统计匹配的支出」。整组条件在本地执行。
        </p>
      )}
      <h3>本地文字筛选</h3>
      <p>
        可填写 88VIP、500ml 等原文，确认后模型只收到条件代号。「任一」用 |
        分隔，最多六个词，如牛奶|酸奶。
      </p>
      {clauses.map((clause, i) => (
        <div className="ar-clause" key={i}>
          <strong>
            {i ? "且 · " : ""}第 {i + 1} 组
          </strong>
          {clause.map((term, j) => {
            const key = i + 1 + "." + (j + 1);
            const update = (patch: Partial<Term>) =>
              replace(
                i,
                clause.map((t, k) => (k === j ? { ...term, ...patch } : t)),
              );
            return (
              <div key={j}>
                {j > 0 && <small>或</small>}
                <select
                  aria-label={"字段 " + key}
                  value={term.field}
                  onChange={(e) =>
                    update({ field: e.target.value as Term["field"] })
                  }
                >
                  {!allowed.includes(term.field) && (
                    <option disabled value={term.field}>
                      未授权
                    </option>
                  )}
                  {allowed.map((f) => (
                    <option key={f} value={f}>
                      {labels[f]}
                    </option>
                  ))}
                </select>
                <select
                  aria-label={"匹配方式 " + key}
                  value={term.op}
                  onChange={(e) =>
                    update({
                      op: e.target.value as Term["op"],
                      word: e.target.value === "is_empty" ? "" : term.word,
                    })
                  }
                >
                  {Object.entries(ops).map(([op, label]) => (
                    <option key={op} value={op}>
                      {label}
                    </option>
                  ))}
                </select>
                <input
                  aria-label={"关键词 " + key}
                  disabled={term.op === "is_empty"}
                  placeholder={
                    term.op === "is_empty"
                      ? "无需填写"
                      : multiple(term.op)
                        ? "牛奶|酸奶"
                        : "关键词"
                  }
                  maxLength={80}
                  value={term.word}
                  onChange={(e) => update({ word: e.target.value })}
                />
                <button
                  className="ar-quiet"
                  aria-label={"移除条件 " + key}
                  onClick={() =>
                    replace(
                      i,
                      clause.filter((_, k) => k !== j),
                    )
                  }
                >
                  移除
                </button>
              </div>
            );
          })}
          {clause.length < 6 && (
            <button
              className="ar-quiet ar-link"
              onClick={() => replace(i, [...clause, blank(clause[0].field)])}
            >
              + 或
            </button>
          )}
        </div>
      ))}
      {allowed.length > 0 && clauses.length < 8 && (
        <button
          className="ghost small"
          onClick={() =>
            change({ conditions: [...clauses, [blank(allowed[0])]] })
          }
        >
          {clauses.length ? "+ 且 · 添加一组" : "添加条件"}
        </button>
      )}
      {clauses.length > 0 && (
        <p>
          组内满足任一条件，组间必须全部满足。启用后只按日、周、月或科目汇总，不发送条件原文或命中流水。
        </p>
      )}
      {clauses.length > 0 && (
        <label>
          <input
            type="checkbox"
            checked={!!scope.compare_period}
            onChange={(e) => change({ compare_period: e.target.checked })}
          />
          允许用同期全部收支计算占比和模拟结余
        </label>
      )}
      {invalidConditions(scope) && (
        <p role="alert">请检查字段授权和关键词。分隔符两侧不能留空格或空词。</p>
      )}
    </section>
  );
}
