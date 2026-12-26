import Std

/-!
Amounts are signed ticks in a common fixed unit. Public codes stand for the
authorized projection of labels, dates and posting/transaction identity.
`canonical` is a proof device local to the specification. Neither it nor
its divisor is part of a wire message.
-/
namespace L1

inductive TextField where
  | merchant | narration | transaction_memo | posting_memo
  deriving Repr, DecidableEq

inductive TextOp where
  | equals | contains | excludes | starts_with | ends_with | is_empty | in | any_contains
  deriving Repr, DecidableEq

structure Term where
  field : TextField
  op : TextOp
  word : String
  deriving Repr, DecidableEq

abbrev Conditions := List (List Term)

structure Meta where
  transaction : Nat
  day : Nat
  week : Nat
  month : Nat
  account : String
  merchant : String
  note : String
  income : Bool
  transactionMemo : String := ""
  postingMemo : String := ""
  -- Private preprocessing of a confirmed condition. Never a response field.
  selected : Bool := false
  blocked : List TextField := []
  -- Per-query projection of the host's field-bound alias registry.
  issued : List (TextField × String) := []
  deriving Repr, DecidableEq

structure Posting where
  key : Meta
  ticks : Int
  deriving Repr, DecidableEq

abbrev Ledger := List Posting

def scale (k : Nat) (book : Ledger) : Ledger :=
  book.map fun p => { p with ticks := (k : Int) * p.ticks }

def divisor : Ledger → Nat
  | [] => 0
  | p :: ps => p.ticks.natAbs.gcd (divisor ps)

theorem divisor_scale (k : Nat) (book : Ledger) :
    divisor (scale k book) = k * divisor book := by
  induction book with
  | nil => simp [scale, divisor]
  | cons p ps ih =>
    change Nat.gcd ((k : Int) * p.ticks).natAbs (divisor (scale k ps)) = _
    simp [ih, Int.natAbs_mul, Nat.gcd_mul_left, divisor]

-- Lean integer division is total; a ledger consisting of zeros stays zero.
def canonical (book : Ledger) : Ledger :=
  book.map fun p => { p with ticks := p.ticks / (divisor book : Int) }

theorem canonical_scale (k : Nat) (pos : 0 < k) (book : Ledger) :
    canonical (scale k book) = canonical book := by
  unfold canonical
  rw [divisor_scale]
  simp only [scale, List.map_map, Function.comp_def, Int.natCast_mul]
  have h : 0 < (k : Int) := by omega
  simp only [Int.mul_ediv_mul_of_pos _ _ h]

theorem divisor_dvd (book : Ledger) (p : Posting) (hp : p ∈ book) :
    divisor book ∣ p.ticks.natAbs := by
  induction book with
  | nil => simp at hp
  | cons a ps ih =>
    rcases List.mem_cons.mp hp with h | h
    · subst p; exact Nat.gcd_dvd_left _ _
    · exact Nat.dvd_trans (Nat.gcd_dvd_right _ _) (ih h)

-- The representative loses only the common unit. Negative refunds and
-- even the all-zero ledger round-trip without rounding a single tick.
theorem reconstruct (book : Ledger) :
    scale (divisor book) (canonical book) = book := by
  unfold scale canonical
  rw [List.map_map]
  apply Eq.trans _ (List.map_id book)
  apply List.map_congr_left
  intro p hp
  have hd : (divisor book : Int) ∣ p.ticks := by
    apply Int.natAbs_dvd_natAbs.mp
    simpa using divisor_dvd book p hp
  simp [Int.mul_ediv_cancel' hd]

theorem rankPreserved (a b : Int) (k : Nat) (pos : 0 < k) :
    (k : Int) * a < (k : Int) * b ↔ a < b := Int.mul_lt_mul_left (by omega)

-- This observable distinguishes a ledger and its double.
example : decide ((30 : Int) > 40) ≠ decide ((2 : Int) * 30 > 40) := by decide
-- Likewise, deciding positivity *after* rounding half-up to cents.
example : (4 + 5) / 10 = 0 ∧ (2 * 4 + 5) / 10 > 0 := by decide

structure Scope where
  deep : Bool
  hideNote : Bool
  hideMerchant : Bool
  months : List Nat
  -- All authorized days in order, including days without postings.
  calendar : List (Nat × Nat × Nat) := []  -- day, week, month
  shortMonths : List Nat := []
  readMemo : Bool := false
  comparePeriod : Bool := false
  condition : Option Nat := none
  deriving Repr, DecidableEq

inductive Group where
  | month | week | day | account | merchant | narration | transactions | transaction_memo | posting_memo
  deriving Repr, DecidableEq

structure Query where
  group : Group
  month : Option Nat := none
  account : Option String := none
  merchant : Option String := none
  filters : Conditions := []
  condition : Option Nat := none
  deriving Repr, DecidableEq

inductive Field where
  | income | expenses | net
  deriving Repr, DecidableEq

def Query.matched (q : Query) : Bool :=
  q.condition.isSome || !q.filters.isEmpty || q.merchant.isSome

inductive Op where
  | sum | difference | mean | median | min | max | stddev | share | growth
  | mom | yoy | compare | rank | trend | anomaly | contribution
  | concentration | volatility | recurring
  deriving Repr, DecidableEq

-- The RPC boundary never exposes the contents of an amount reference.
inductive Slot where
  | absent | money | percent
  deriving Repr, DecidableEq

structure Finding where
  text : String
  labels : List String := []
  fastest : List String := []
  slot : Slot := .absent
  deriving Repr, DecidableEq

structure FilterKey where
  account : Option String
  merchant : Option String
  month : Option Nat
  filters : Conditions
  condition : Option Nat
  deriving Repr, DecidableEq

structure Budget where
  filters : List FilterKey := []
  small : List Nat := []
  deriving Repr, DecidableEq

-- Public state stores query recipes, not amounts. A local result can be
-- recomputed from the raw ledger, but is not an input to the strategy.
structure Public where
  scope : Scope
  budget : Budget := {}
  sources : List (Nat × Query) := []
  findings : List (Nat × Finding) := []
  used : List Nat := []
  calls : Nat := 0
  failures : Nat := 0
  turns : Nat := 0
  betweenTurns : Bool := false
  created : List (Nat × Nat) := []
  stopped : Bool := false
  deriving Repr, DecidableEq

-- A tape of opaque codes drawn independently of amounts. Reuse existing
-- bindings by key. On a collision, take the next draw or reject if exhausted.
def fresh (used draws : List Nat) : Option Nat :=
  draws.find? fun n => !used.contains n

example : fresh [7] [7, 7, 3] = some 3 := by decide
example : fresh [7] [7] = none := by decide

/-- Equality for every common draw is stronger than equality in distribution.
    Pairing the same draws preserves the distribution under any common law. -/
def SafeStep {Action Obs : Type}
    (step : Ledger → Public → Action → List Nat → Obs × Public) : Prop :=
  ∀ book k, 0 < k → ∀ state action draws,
    step (scale k book) state action draws = step book state action draws

end L1
