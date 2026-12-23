import Std

/-!
Amounts are signed ticks in a common fixed unit. Public codes stand for the
authorized projection of labels, dates and posting/transaction identity.
`canonical` is a proof device local to the specification. Neither it nor
its divisor is part of a wire message.
-/
namespace L1

structure Meta where
  transaction : Nat
  day : Nat
  week : Nat
  month : Nat
  account : String
  merchant : String
  note : String
  income : Bool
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
  deriving Repr, DecidableEq

inductive Group where
  | month | week | day | account | merchant | narration | transactions
  deriving Repr, DecidableEq

structure Query where
  group : Group
  month : Option Nat := none
  account : Option String := none
  merchant : Option String := none
  deriving Repr, DecidableEq

inductive Field where
  | income | expenses | net
  deriving Repr, DecidableEq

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

-- Public state stores query recipes, not amounts. A local result can be
-- recomputed from the raw ledger, but is not an input to the strategy.
structure Public where
  scope : Scope
  sources : List (Nat × Query) := []
  findings : List (Nat × Finding) := []
  used : List Nat := []
  calls : Nat := 0
  failures : Nat := 0
  turns : Nat := 0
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
