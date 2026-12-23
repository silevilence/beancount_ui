import L1.Basic

namespace L1

def timeGroup (g : Group) : Bool := [.month, .week, .day].contains g

def permitted (s : Scope) (q : Query) : Bool :=
  (q.month.all s.months.contains) && (s.deep || q.merchant.isNone) &&
  match q.group with
  | .narration => s.deep && !s.hideNote
  | .merchant | .transactions => s.deep
  | _ => true

def matchesQuery (q : Query) (p : Posting) : Bool :=
  (q.month.all (· == p.key.month)) && (q.merchant.all (· == p.key.merchant)) &&
  q.account.all fun a => p.key.account == a || p.key.account.startsWith (a ++ ":")

-- String labels have already been mapped to public labels. The source
-- metadata is never serialized for an aggregate.
def groupKey (g : Group) (m : Meta) : String :=
  match g with
  | .month => toString m.month
  | .week => toString m.week
  | .day | .transactions => toString m.day
  | .account => m.account
  | .merchant => m.merchant
  | .narration => m.note

def calendarKeys (s : Scope) (q : Query) : List String :=
  let days := s.calendar.filter fun (_, _, m) => q.month.all (· == m)
  match q.group with
  | .day => days.map fun d => toString d.1
  | .week => (days.map fun d => toString d.2.1).eraseDups
  | _ => (s.months.filter fun m => q.month.all (· == m)).map toString

structure Row where
  label : String
  income : Int
  expenses : Int
  deriving Repr, DecidableEq

def Row.atField (f : Field) (row : Row) : Int :=
  match f with
  | .income => row.income
  | .expenses => row.expenses
  | .net => row.income - row.expenses

def subtotal (label : String) (ps : Ledger) : Row :=
  ⟨label, (ps.map fun p => if p.key.income then -p.ticks else 0).sum,
    (ps.map fun p => if p.key.income then 0 else p.ticks).sum⟩

def aggregate (s : Scope) (q : Query) (ps : Ledger) : List Row :=
  if ps.isEmpty then [] else
  if q.group == .transactions then
    ps.map fun p => subtotal (toString p.key.day) [p]
  else
    let labels := if timeGroup q.group then calendarKeys s q else
      ((ps.map fun p => groupKey q.group p.key).eraseDups).mergeSort
    labels.map fun l => subtotal l (ps.filter fun p => groupKey q.group p.key == l)

def ordered (f : Field) (rows : List Row) : List Row :=
  rows.mergeSort fun a b => a.atField f >= b.atField f

def extremes (f : Field) (rows : List Row) : Option (String × String) := do
  let hi ← (ordered f rows).head?
  let lo ← (rows.mergeSort fun a b => a.atField f <= b.atField f).head?
  if hi.atField f == lo.atField f then none else some (hi.label, lo.label)

structure QueryView where
  labels : List String
  -- The first matching position encodes equivalence of opaque receipt
  -- handles within this dataset. It is not the original transaction id.
  details : List (Nat × String × String × Option String)
  truncated : Bool
  sampleOnly : Bool
  extrema : List (Option (String × String))
  deriving Repr, DecidableEq

-- A row always has three fresh slots, even if the values coincide or are zero.
-- The per-row fields and query id are allocated by the public protocol.
def queryView (s : Scope) (q : Query) (ps : Ledger) : Option QueryView :=
  if !permitted s q then none else
  let selected := ps.filter (matchesQuery q)
  let rows := aggregate s q selected
  let details := if q.group == .transactions then
      (selected.take 40).map fun p =>
        (selected.findIdx fun x => x.key.transaction == p.key.transaction,
          p.key.account, p.key.merchant, if s.hideNote then none else some p.key.note)
    else []
  let extrema := if q.group == .month && q.account.isNone && q.merchant.isNone &&
      rows.length <= 40 && rows.length >= 2 then
      [.income, .expenses, .net].map fun f => extremes f rows
    else []
  some ⟨(rows.take 40).map Row.label, details, rows.length > 1000, rows.length > 40, extrema⟩

def query (s : Scope) (q : Query) (book : Ledger) :=
  queryView s q (canonical book)

theorem query_scale (s : Scope) (q : Query) (book : Ledger) (k : Nat) (h : k > 0) :
    query s q (scale k book) = query s q book := by
  unfold query
  rw [canonical_scale k h]

end L1
