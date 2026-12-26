import L1.Basic

namespace L1

def timeGroup (g : Group) : Bool := [.month, .week, .day].contains g

-- Text is case folded before matching. Blocked fields cannot be probed,
-- even through negation. A blocked field holds only its issued public alias.
def textMatches (m : Meta) (t : Term) : Bool :=
  let value := match t.field with
    | .merchant => m.merchant
    | .narration => m.note
    | .transaction_memo => m.transactionMemo
    | .posting_memo => m.postingMemo
  if m.blocked.contains t.field then
    t.op == .equals && !value.isEmpty && value == t.word && m.issued.contains (t.field,t.word)
  else if t.op == .is_empty then value.isEmpty
  else !value.isEmpty && match t.op with
    | .equals => value == t.word
    | .contains => value.contains t.word
    | .excludes => !value.contains t.word
    | .starts_with => value.startsWith t.word
    | .ends_with => value.endsWith t.word
    | .is_empty => false
    | .in => (t.word.splitOn "|").contains value
    | .any_contains => (t.word.splitOn "|").any fun w => value.contains w

theorem blocked_requires_grant (m : Meta) (t : Term)
    (hidden : m.blocked.contains t.field = true) (hit : textMatches m t = true) :
    t.op = .equals ∧ m.issued.contains (t.field, t.word) = true := by
  simp only [textMatches, hidden, if_true, Bool.and_eq_true, beq_iff_eq] at hit
  exact ⟨hit.1.1.1, hit.2⟩

def matchesAll (cs : Conditions) (m : Meta) :=
  cs.all fun clause => clause.any (textMatches m)

-- Apply the user's private predicates before substituting public labels.
def confirmSelection (cs : Conditions) (ps : Ledger) : Ledger :=
  ps.map fun p => {p with key := {p.key with selected := matchesAll cs p.key}}

theorem confirm_scale (cs : Conditions) (ps : Ledger) (k : Nat) :
    confirmSelection cs (scale k ps) = scale k (confirmSelection cs ps) := by
  simp [scale, confirmSelection, Function.comp_def]

def termAllowed (s : Scope) (t : Term) : Bool :=
  s.deep && (t.word.isEmpty == (t.op == .is_empty)) && t.word.length <= 80 &&
    (![TextOp.in, .any_contains].contains t.op ||
      ((t.word.splitOn "|").length <= 6 && !(t.word.splitOn "|").contains "")) &&
    match t.field with
    | .merchant => !s.hideMerchant
    | .narration => !s.hideNote
    | .transaction_memo | .posting_memo => s.readMemo

def permitted (s : Scope) (q : Query) : Bool :=
  s.condition == q.condition &&
  (s.condition.isNone || (s.deep && q.filters.isEmpty && q.account.isNone &&
    q.month.isNone && q.merchant.isNone && (timeGroup q.group || q.group == .account))) &&
  q.filters.length <= 8 &&
  (q.filters.all fun c => !c.isEmpty && c.length <= 6 && c.all (termAllowed s)) &&
  (q.month.all s.months.contains) && (s.deep || q.merchant.isNone) &&
  match q.group with
  | .narration => s.deep && !s.hideNote
  | .merchant | .transactions => s.deep
  | .transaction_memo | .posting_memo => s.deep && s.readMemo
  | _ => true

def matchesQuery (q : Query) (p : Posting) : Bool :=
  (q.condition.isNone || p.key.selected) && matchesAll q.filters p.key &&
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
  | .transaction_memo => m.transactionMemo
  | .posting_memo => m.postingMemo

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
  memos : List (String × String)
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
  let memos := if s.readMemo && q.group == .transactions then
      (selected.take 40).map fun p => (p.key.transactionMemo, p.key.postingMemo)
    else []
  let extrema := if q.filters.isEmpty && q.condition.isNone && q.group == .month && q.account.isNone && q.merchant.isNone &&
      rows.length <= 40 && rows.length >= 2 then
      [.income, .expenses, .net].map fun f => extremes f rows
    else []
  some ⟨(rows.take 40).map Row.label, details, memos, rows.length > 1000, rows.length > 40, extrema⟩

def query (s : Scope) (q : Query) (book : Ledger) :=
  queryView s q (canonical book)

theorem query_scale (s : Scope) (q : Query) (book : Ledger) (k : Nat) (h : k > 0) :
    query s q (scale k book) = query s q book := by
  unfold query
  rw [canonical_scale k h]

end L1
