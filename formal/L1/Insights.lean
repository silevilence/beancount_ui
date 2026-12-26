import L1.Statistics

namespace L1

inductive Preset where
  | five | ten | twenty
  deriving Repr, DecidableEq

-- The receipt selector is the position of a valid handle in a given
-- authorized sample. Missing/stale identifiers fail the public lookup.
inductive Insight where
  | purchase_frequency
  | purchase_size
  | expense_share
  | simulate_budget (preset : Preset) (excludedByUser : Bool)
  | exclude_expense (month : Option Nat) (receipt : Option Nat)
  deriving Repr, DecidableEq

-- Normalized words are supplied by the application. Reordering or
-- duplicating terms/clauses must not consume an additional drill-down.
def sameClause (a b : List Term) : Bool :=
  a.all b.contains && b.all a.contains

def sameFilter (a b : FilterKey) : Bool :=
  a.account == b.account && a.merchant == b.merchant && a.month == b.month &&
  a.condition == b.condition &&
  (a.filters.all fun c => b.filters.any (sameClause c)) &&
  (b.filters.all fun c => a.filters.any (sameClause c))

def allowFilter (book : Ledger) (q : Query) (b : Budget) : Option Budget := Id.run do
  let a := if q.account == some "Expenses" || q.account == some "Income" then none else q.account
  let key : FilterKey := ⟨a, q.merchant, q.month, q.filters, q.condition⟩
  let dims := [a.isSome, q.merchant.isSome, q.month.isSome,
               !q.filters.isEmpty || q.condition.isSome]
  if key == ⟨none, none, none, [], none⟩ || b.filters.any (sameFilter key) then return some b
  if b.filters.length >= 8 || dims.count true >= 3 then return none
  let ids := (book.zipIdx.filter fun p => matchesQuery q p.1).map Prod.snd
  if ids.length < 3 && ids.any b.small.contains then return none
  return some ⟨key :: b.filters, if ids.length < 3 then ids ++ b.small else b.small⟩

def scopedLimit (book : Ledger) (s : Scope) (q : Query) (b : Budget) : Option Budget :=
  if s.deep then some b else allowFilter book q b

theorem deep_limit_free (book : Ledger) (s : Scope) (deep : s.deep = true)
    (q : Query) (b : Budget) : scopedLimit book s q b = some b := by
  simp [scopedLimit, deep]

def receiptValues (ps : Ledger) : List Int :=
  let ids := (ps.map (·.key.transaction)).eraseDups
  let sums := ids.map fun n =>
    (subtotal "" (ps.filter fun p => p.key.transaction == n)).expenses
  sums.filter (· > 0)

def spanDays (s : Scope) (q : Query) (label : String) : Nat :=
  (s.calendar.filter fun (d,w,m) =>
    q.month.all (· == m) &&
    label == toString (if q.group == .month then m else if q.group == .week then w else d)).length

def purchases (s : Scope) (q : Query) (ps : Ledger) (rows : List Row)
    (includeSize : Bool) : Finding := Id.run do
  if rows.isEmpty then return {text := "没有匹配记录，无法比较"}
  let first := (rows.head?.map Row.label).getD ""
  let last := (rows.getLast?.map Row.label).getD ""
  let atTime := fun l => receiptValues (ps.filter fun p => groupKey q.group p.key == l)
  let a := atTime first
  let b := atTime last
  let shortPeriod := (q.group == .month && s.shortMonths.any (fun m => q.month.all (· == m))) ||
      (q.group == .week && rows.any (fun row => spanDays s q row.label != 7))
  let note := if shortPeriod then "，含非完整时段" else ""
  if rows.length == 1 then return {text := "只有一个时段，无法比较" ++ note}
  if a.isEmpty || b.isEmpty then return {text := "首期或末期没有正支出记录，无法比较" ++ note}
  let result := "首末期消费笔数" ++ change a.length b.length ++
    "，按天折算频率" ++ change (a.length * spanDays s q last) (b.length * spanDays s q first)
  let size := if includeSize then
      "，笔均支出" ++ change (a.sum * b.length) (b.sum * a.length) ++
      "，中位数" ++ change (twiceMedian a) (twiceMedian b) ++
      "，同期净支出" ++ change ((rows.head?.map Row.expenses).getD 0)
        ((rows.getLast?.map Row.expenses).getD 0) ++
      (if spanDays s q first == spanDays s q last then "，首末期天数相同" else "，首末期天数不同")
    else ""
  return {text := result ++ size ++ note, labels := [first,last]}

def category (q : Query) : Bool :=
  q.merchant.isNone && q.account.any (·.startsWith "Expenses:")

-- The selected preset is public input. Savings, the baseline balance and
-- the rounded local preview are deliberately not observable outputs.
def simulate (ps : Ledger) (level : Preset) : Finding :=
  let pct : Int := match level with | .five => 5 | .ten => 10 | .twenty => 20
  let numerator := (subtotal "" ps).expenses * pct
  if numerator <= 0 then {text := "所选科目没有正的净支出，无法模拟"}
  else {text := "模拟下调所选科目，其余收支不变，预计节省额见本地", slot := .money}

def position (rows : List Row) (value : Int) : Nat :=
  1 + (rows.filter fun r => r.atField .net > value).length

def simulateExclusion (s : Scope) (book : Ledger) (month : Nat)
    (items : Ledger) (single : Bool) : Option Finding := do
  let removed := (subtotal "" items).expenses
  if removed <= 0 then return {text := "没有可排除的正支出"}
  let rows := aggregate s {group := .month} book
  guard (rows.length <= 1000)
  let label := toString month
  let target ← rows.find? (·.label == label)
  let old := target.atField .net
  let adjusted := rows.map fun r => if r.label == label then
        {r with expenses := r.expenses - removed} else r
  let improved := position adjusted (old + removed) < position rows old
  let focus := if single then "该笔交易中选中的支出" else "当月该科目全部净支出"
  let heading := "假设排除" ++ focus ++ "，结余排名" ++ (if improved then "上升" else "不变")
  let status := if rows.length < 4 then "，月份不足，无法判断结余异常" else
    "，原结余" ++ (if (outliers rows .net).contains label then "异常" else "未见异常") ++
    "，模拟后" ++ (if (outliers adjusted .net).contains label then "异常" else "未见异常")
  return { text := heading ++ status, labels := [label], slot := .money }


def runInsight (s : Scope) (q : Query) (op : Insight) (b : Budget)
    (book : Ledger) : Option (Finding × Budget) := do
  guard (permitted s q)
  let selected := book.filter (matchesQuery q)
  let rows := aggregate s q selected
  guard (rows.length <= 1000)
  match op with
  | .purchase_frequency | .purchase_size =>
    guard (timeGroup q.group)
    return (purchases s q selected rows (op == .purchase_size), b)
  | .expense_share =>
    guard ((q.condition.isNone || s.comparePeriod) && (q.matched || category q))
    let period := book.filter fun p => q.month.all (· == p.key.month)
    if (subtotal "" period).expenses <= 0 || (subtotal "" selected).expenses < 0 then
      return ({text := "同期净支出非正或匹配净支出为负，无法计算占比"}, b)
    return ({text := "匹配净支出占同期全部净支出的比例，含退款", slot := .percent}, b)
  | .simulate_budget preset excluded =>
    guard ((q.condition.isNone || s.comparePeriod) && !excluded)
    if q.matched then
      if (subtotal "" selected).expenses <= 0 then
        return ({text := "匹配净支出非正，无法模拟"}, b)
      return ({text := "仅调低匹配净支出，其余收支不变", slot := .money}, b)
    guard (category q)
    return (simulate selected preset, b)
  | .exclude_expense m receipt =>
    if q.matched && receipt.isNone then
      guard ((q.condition.isNone || s.comparePeriod) && (m.isNone || m == q.month))
      if (subtotal "" selected).expenses <= 0 then
        return ({text := "匹配净支出非正，无法模拟"}, b)
      return ({text := "仅排除匹配支出分录，含匹配退款，其余收支不变", slot := .money}, b)
    guard (q.filters.isEmpty && q.condition.isNone)
    guard (m.isNone || q.month.isNone || m == q.month)
    let requested := m.orElse fun _ => q.month
    match receipt with
    | some i =>
      guard (s.deep && q.group == .transactions)
      let p ← (selected.take 40)[i]?
      guard (requested.all (· == p.key.month))
      let items := selected.filter fun item => item.key.transaction == p.key.transaction
      let result ← simulateExclusion s book p.key.month items true
      return (result, b)
    | none =>
      let month ← requested
      guard (q.group != .transactions && category q && s.months.contains month)
      let filter : Query := {group := .month, account := q.account, month := some month}
      let next ← scopedLimit book s filter b
      let result ← simulateExclusion s book month (book.filter (matchesQuery filter)) false
      return (result, next)

def insight (s : Scope) (q : Query) (op : Insight) (budget : Budget) (book : Ledger) :=
  runInsight s q op budget (canonical book)

-- Quantification over the typed operation includes every preset, receipt
-- selector, invalid combination, previous filter and overlap state.
theorem insight_scale (s : Scope) (q : Query) (op : Insight) (budget : Budget)
    (book : Ledger) (k : Nat) (h : k > 0) :
    insight s q op budget (scale k book) = insight s q op budget book := by
  unfold insight
  rw [canonical_scale k h]

-- Independent checks on the *un-normalized* arithmetic used by the application.
theorem selected_scale (book : Ledger) (k : Nat) (test : Meta → Bool) :
    (scale k book).filter (fun p => test p.key) =
      scale k (book.filter (fun p => test p.key)) := by
  induction book with
  | nil => rfl
  | cons p ps ih =>
    unfold scale at *
    cases h : test p.key <;> simp [h, ih]

theorem text_selected_scale (q : Query) (book : Ledger) (k : Nat) :
    (scale k book).filter (matchesQuery q) = scale k (book.filter (matchesQuery q)) := by
  induction book with
  | nil => rfl
  | cons p ps ih =>
    have h : matchesQuery q {p with ticks := (k : Int) * p.ticks} = matchesQuery q p := rfl
    unfold scale at *
    simp only [List.map_cons, List.filter_cons, h, ih]
    split <;> rfl

theorem expense_scale (book : Ledger) (k : Nat) :
    (subtotal "" (scale k book)).expenses = (k : Int) * (subtotal "" book).expenses := by
  induction book with
  | nil => simp [subtotal, scale]
  | cons p ps ih =>
    simp only [subtotal, scale, List.map_cons, List.sum_cons] at *
    rw [ih, Int.mul_add]
    cases p.key.income <;> simp

theorem net_scale (book : Ledger) (k : Nat) :
    (subtotal "" (scale k book)).atField .net =
      (k : Int) * (subtotal "" book).atField .net := by
  have h : (subtotal "" (scale k book)).income = (k : Int) * (subtotal "" book).income := by
    induction book with
    | nil => simp [subtotal, scale]
    | cons p ps ih =>
      simp only [subtotal, scale, List.map_cons, List.sum_cons] at *
      rw [ih, Int.mul_add]
      cases p.key.income <;> simp [Int.mul_neg]
  simp only [Row.atField, h, expense_scale, Int.mul_sub]

-- Compare ratios by cross multiplication. No division or rounded decisions.
theorem period_share_scale (q : Query) (book period : Ledger) (k : Nat) :
    (subtotal "" ((scale k book).filter (matchesQuery q))).expenses *
      (subtotal "" period).expenses =
    (subtotal "" (book.filter (matchesQuery q))).expenses *
      (subtotal "" (scale k period)).expenses := by
  rw [text_selected_scale, expense_scale, expense_scale]
  simp only [Int.mul_assoc, Int.mul_left_comm]

-- Numerator in hundredths of a tick, including complete removal (pct = 100).
def scenarioNet (q : Query) (period : Ledger) (pct : Int) :=
  (subtotal "" period).atField .net * 100 +
    (subtotal "" (period.filter (matchesQuery q))).expenses * pct

theorem scenario_scale (q : Query) (period : Ledger) (pct : Int) (k : Nat) :
    scenarioNet q (scale k period) pct = (k : Int) * scenarioNet q period pct := by
  simp only [scenarioNet, text_selected_scale, net_scale, expense_scale, Int.mul_add, Int.mul_assoc]

theorem direction_scale (a b : Int) (k : Nat) (h : 0 < k) :
    change (k * a) (k * b) = change a b := by
  simp [change, rankPreserved _ _ k h]

theorem mean_direction_scale (a b : Int) (na nb k : Nat) (h : 0 < k) :
    change (k * a * nb) (k * b * na) = change (a * nb) (b * na) := by
  rw [Int.mul_assoc, Int.mul_assoc, direction_scale _ _ k h]

end L1
