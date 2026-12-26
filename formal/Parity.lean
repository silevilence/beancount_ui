import Lean.Data.Json
import L1.TextExamples

open Lean L1 L1.Examples

-- Executable example for differential tests. Never serialize the ledger or
-- canonical ticks. Only decisions shared by the two implementations are compared.
private def project (f : Finding) : Json :=
  let slot := match f.slot with
    | .absent => "absent"
    | .money => "money"
    | .percent => "percent"
  Json.arr #[toJson f.text, toJson f.labels, toJson f.fastest, toJson slot]

private def ops : List Op :=
  [.sum, .difference, .mean, .median, .min, .max, .stddev, .share, .growth,
   .mom, .yoy, .compare, .rank, .trend, .anomaly, .contribution, .concentration,
   .volatility, .recurring]

private def shortName [Repr α] (v : α) := ((reprStr v).splitOn ".").getLast?.getD ""

def main : IO Unit := do
  let days := ([31,28,31,30,31] : List Nat).zipIdx.flatMap fun (n,m) =>
    (List.range n).map fun d => (d + 1, 0, m + 1)
  let s := {deep with calendar := days}
  let byMonth : Query := {group := .month}
  let tx : Query := {group := .transactions}
  let some months := query s byMonth sample | throw (IO.userError "month")
  let some details := query s tx sample | throw (IO.userError "transactions")
  let mut pairs := [("months", toJson months.labels), ("extrema", toJson months.extrema),
    ("receipts", toJson (details.details.map Prod.fst))]
  for op in ops do
    let q := if op == .contribution || op == .recurring then {group := Group.account}
      else byMonth
    for field in [Field.income, .expenses, .net] do
      let key := shortName op ++ "." ++ shortName field
      let some f := calculation s q op field sample | throw (IO.userError key)
      pairs := (key, project f) :: pairs
  for (key,q,op) in [
      ("purchase_frequency", selected, Insight.purchase_frequency),
      ("purchase_size", selected, .purchase_size),
      ("simulate_budget", selected, .simulate_budget .ten false),
      ("exclude_expense", selected, .exclude_expense (some 4) none),
      ("single", tx, .exclude_expense none (some 4))] do
    let some (f,_) := insight s q op {} sample | throw (IO.userError key)
    pairs := (key, project f) :: pairs
  pairs := ("julyWeeks", toJson (weekly (some 7))) :: pairs
  let picked := matched.filter (matchesQuery byCategory)
  pairs := ("textSelection", toJson (picked.map (fun p => p.key.month))) :: pairs
  IO.println (Json.mkObj pairs).compress
