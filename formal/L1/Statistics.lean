import L1.Query

namespace L1

-- Keep half-tick medians exact; comparisons use cross-products.
def twiceMedian (values : List Int) : Int :=
  let xs := values.mergeSort
  xs[(xs.length - 1) / 2]?.getD 0 + xs[xs.length / 2]?.getD 0

def outliers (rows : List Row) (f : Field) : List String :=
  let center := twiceMedian (rows.map (Row.atField f))
  let distance := fun r : Row => ((2 * r.atField f - center).natAbs : Int)
  let spread := twiceMedian (rows.map distance)
  (rows.filter fun r =>
    2 * distance r > 3 * spread && 10 * distance r > 3 * (center.natAbs : Int)).map Row.label

def trend (xs : List Int) : String :=
  let slopes := xs.zipWith (fun a b => b - a) xs.tail
  if slopes.all (· == 0) then "持平"
  else if slopes.all (· >= 0) then
    if slopes.contains 0 then "稳中有升" else "持续上升"
  else if slopes.all (· <= 0) then
    if slopes.contains 0 then "稳中有降" else "持续下降"
  else if xs.getLast?.getD 0 > xs.head?.getD 0 then "波动上升"
  else if xs.getLast?.getD 0 < xs.head?.getD 0 then "波动下降" else "波动后持平"

def change (a b : Int) : String :=
  if b > a then "增加" else if b < a then "减少" else "持平"

def history (s : Scope) (q : Query) (ps : Ledger) (rows : List Row)
    (op : Op) (f : Field) : Finding := Id.run do
  if timeGroup q.group || q.group == .transactions || q.month.isSome then
    return {text := "需要跨月的分类或商家汇总"}
  if s.months.length < 2 then return {text := "需要至少两个月"}
  let value := fun (label : String) (m : Nat) =>
    (subtotal label (ps.filter fun p =>
      p.key.month == m && groupKey q.group p.key == label)).atField f
  let names := rows.map Row.label
  if op == .recurring then
    let active := names.filter fun l =>
      s.months.any fun m => [m, m+1, m+2].all fun t => value l t != 0
    return {text := if active.isEmpty then "未发现连续三个月的记录" else "连续至少三个月有记录",
            labels := active.take 5}
  let first := fun l => value l (s.months.head?.getD 0)
  let delta := fun l => value l (s.months.getLast?.getD 0) - first l
  let rising := names.filter fun l => delta l > 0
  let leaders := rising.mergeSort fun a b => delta a >= delta b
  let growing := rising.filter fun l => first l > 0
  let fastest := growing.filter fun l =>
    growing.all fun v => delta l * first v >= delta v * first l
  let note := if leaders.isEmpty then "首末月无增长项" else "按首末月增量从高到低"
  let suffix := if (names.map delta).sum <= 0 then "，总增量非正，不计算贡献比例" else ""
  return {text := note ++ suffix, labels := leaders.take 5, fastest := fastest.take 5, slot := .money}

def needsTime (op : Op) : Bool :=
  [.difference, .growth, .compare, .mom, .yoy, .trend, .anomaly].contains op

-- Values bound to opaque slots are computed only for the local report.
-- Only branches affecting the model projection appear in this definition.
def compute (s : Scope) (q : Query) (op : Op) (f : Field) (ps : Ledger)
    (rows : List Row) : Finding := Id.run do
  if rows.isEmpty then return {text := "没有匹配的收支"}
  let n := rows.length
  if needsTime op && (!timeGroup q.group || n < 2) then
    return {text := "需要至少两个时段的汇总"}
  let xs := rows.map (Row.atField f)
  let first := xs.head?.getD 0
  let last := xs.getLast?.getD 0
  let total := xs.sum
  let ranked := ordered f rows
  let largest := xs.max?.getD 0
  let high := (ranked.take 1).map Row.label
  match op with
  | .sum =>
    return {text := if q.group == .merchant && q.merchant.isNone then "全部商家合计" else "",
            slot := .money}
  | .difference | .mean | .median | .stddev => return {text := "", slot := .money}
  | .min =>
    let low := rows.mergeSort fun a b => a.atField f <= b.atField f
    return {text := "", slot := .money, labels := (low.take 1).map Row.label}
  | .max => return {text := "", slot := .money, labels := high}
  | .rank => return {text := "从高到低，最多五项", labels := (ranked.take 5).map Row.label}
  | .growth | .mom | .yoy =>
    let lag := if op == .yoy then 12 else 1
    if op != .growth && (q.group != .month || n <= lag) then
      return {text := "缺少可比较的基期月份"}
    let i := if op == .growth then 0 else n - 1 - lag
    let base := xs[i]?.getD 0
    let names := if op == .growth then [] else
      ([i, n-1].filterMap fun j => rows[j]?).map Row.label
    if base <= 0 then return {text := "基期非正，不计算增幅", labels := names}
    return {text := change base last, labels := names, slot := .percent}
  | .compare =>
    return {text := if last > first then "末期高于首期"
      else if last < first then "末期低于首期" else "首末持平"}
  | .share | .concentration =>
    if total <= 0 || xs.any (· < 0) then
      return {text := "存在负值或合计非正，不计算占比"}
    let note := if op == .share then "最高项占比"
      else if 2 * largest > total then "最高项占比过半" else "最高项占比不超过一半"
    return {text := note, labels := high, slot := .percent}
  | .trend => return {text := trend xs}
  | .anomaly =>
    if n < 4 then return {text := "少于四个时段，样本不足"}
    let hits := outliers rows f
    return {text := if hits.isEmpty then "未发现明显异常" else "偏离中位数，建议核对",
            labels := hits.take 5}
  | .contribution | .recurring => return history s q ps rows op f
  | .volatility =>
    if n < 3 || total == 0 then return {text := "样本不足或均值为零"}
    let large := 4 * ((n : Int) * (xs.map fun x => x*x).sum - total*total) > total*total
    return {text := if large then "波动较大" else "波动较小"}

def calculation (s : Scope) (q : Query) (op : Op) (f : Field)
    (book : Ledger) : Option Finding := do
  guard (permitted s q)
  let ps := (canonical book).filter (matchesQuery q)
  let rows := aggregate s q ps
  guard (rows.length <= 1000)
  let result := compute s q op f ps rows
  if f == .net && q.matched then
    return {result with text := "匹配净收支 · " ++ result.text}
  return result

theorem calculation_scale (s : Scope) (q : Query) (op : Op) (f : Field)
    (book : Ledger) (k : Nat) (h : k > 0) :
    calculation s q op f (scale k book) = calculation s q op f book := by
  unfold calculation
  rw [canonical_scale k h]

end L1
