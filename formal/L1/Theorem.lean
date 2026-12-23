import L1.Session

namespace L1

abbrev History := List (Action × Reply)
abbrev Strategy := History → Action
abbrev Tape := List (List Nat)

-- Newest public event first. A strategy may branch on any previous
-- request, public handle, success, failure, or regenerated history.
def trace (book : Ledger) (ask : Strategy) : Tape → Public → History → History
  | [], _, h => h
  | draws :: more, p, h =>
    if p.stopped then h else
    let a := ask h
    let (reply, next) := step book p a draws
    trace book ask more next ((a, reply) :: h)

theorem trace_scale (book : Ledger) (k : Nat) (pos : 0 < k) (ask : Strategy)
    (tape : Tape) (p : Public) (h : History) :
    trace (scale k book) ask tape p h = trace book ask tape p h := by
  induction tape generalizing p h with
  | nil => rfl
  | cons d ds ih =>
    simp only [trace, step_safe book k pos, ih]

-- The same witness works for every history-dependent strategy and for
-- every choice of the random tape, not just for one sampled execution.
def Equivalent (x y : Ledger) : Prop :=
  ∀ ask tape p h, trace x ask tape p h = trace y ask tape p h

theorem paired (x : Ledger) : Equivalent x (scale 2 x) :=
  fun ask tape p h => (trace_scale x 2 (by decide) ask tape p h).symm

-- A bounded statement uses a concrete tick domain. A small book and its
-- double both fit the same cap, and exactly the same predicates apply to both.
def mass : Ledger → Nat
  | [] => 0
  | p :: ps => p.ticks.natAbs + mass ps

theorem mass_scale (x : Ledger) (k : Nat) :
    mass (scale k x) = k * mass x := by
  induction x with
  | nil => simp [mass, scale]
  | cons p ps ih =>
    change ((k : Int) * p.ticks).natAbs + mass (scale k ps) = _
    simp [Int.natAbs_mul, ih, mass, Nat.mul_add]

def Legal (cap : Nat) (x : Ledger) : Prop :=
  2 * mass x ≤ cap ∨ ∃ base, 2 * mass base ≤ cap ∧ x = scale 2 base

theorem fits (cap : Nat) (x : Ledger) (h : Legal cap x) : mass x ≤ cap := by
  rcases h with h | ⟨base, bound, rfl⟩
  · omega
  · rw [mass_scale]; exact bound

-- An integer target may also represent a rational amount with a fixed
-- public denominator. Ratios that do not scale with money are not targets.
def Homogeneous (value : Ledger → Int) : Prop :=
  ∀ x, value (scale 2 x) = 2 * value x

def atIndex (i : Nat) (x : Ledger) : Int := (x[i]?.map Posting.ticks).getD 0

theorem atIndex_homogeneous (i : Nat) : Homogeneous (atIndex i) := by
  intro x
  simp only [atIndex, scale, List.getElem?_map]
  cases x[i]? <;> simp

def amount (weight : Meta → Int) (x : Ledger) : Int :=
  (x.map fun p => weight p.key * p.ticks).sum

theorem amount_homogeneous (weight : Meta → Int) : Homogeneous (amount weight) := by
  intro x
  induction x with
  | nil => simp [amount, scale]
  | cons p ps ih =>
    simp only [amount, scale, List.map_cons, List.sum_cons] at *
    rw [ih, Int.mul_add]
    simp [Int.mul_left_comm]

theorem L1_unbounded (x : Ledger) (value : Ledger → Int)
    (scales : Homogeneous value) (nonzero : value x ≠ 0) :
    ∃ y, value y ≠ value x ∧ Equivalent x y := by
  refine ⟨scale 2 x, ?_, paired x⟩
  rw [scales x]
  omega

theorem L1_bounded (cap : Nat) (x : Ledger) (allowed : Legal cap x)
    (value : Ledger → Int) (scales : Homogeneous value) (nonzero : value x ≠ 0) :
    ∃ y, Legal cap y ∧ mass y ≤ cap ∧ value y ≠ 0 ∧ value y ≠ value x ∧ Equivalent x y := by
  rcases allowed with small | ⟨base, bound, rfl⟩
  · have valid : Legal cap (scale 2 x) := .inr ⟨x, small, rfl⟩
    refine ⟨scale 2 x, valid, fits _ _ valid, ?_, ?_, paired x⟩
    rw [scales x]; omega
    rw [scales x]; omega
  · have valid : Legal cap base := .inl bound
    rw [scales base] at nonzero
    refine ⟨base, valid, fits _ _ valid, by omega, ?_, fun a t p h => (paired base a t p h).symm⟩
    rw [scales base]
    omega

-- No assumption on the target function is left in this per-posting result.
theorem protectedPosting (cap : Nat) (x : Ledger) (allowed : Legal cap x)
    (i : Nat) (nonzero : atIndex i x ≠ 0) :
    ∃ y, Legal cap y ∧ atIndex i y ≠ atIndex i x ∧ Equivalent x y := by
  obtain ⟨y, valid, _, _, diff, same⟩ :=
    L1_bounded cap x allowed _ (atIndex_homogeneous i) nonzero
  exact ⟨y, valid, diff, same⟩

theorem noDecoder (cap : Nat) (x : Ledger) (allowed : Legal cap x)
    (w : Meta → Int) (nonzero : amount w x ≠ 0)
    (ask : Strategy) (tape : Tape) (p : Public) (guess : History → Int) :
    ¬ ∀ b, Legal cap b → amount w b ≠ 0 → guess (trace b ask tape p []) = amount w b := by
  obtain ⟨y, valid, _, nz, diff, same⟩ :=
    L1_bounded cap x allowed _ (amount_homogeneous w) nonzero
  intro success
  have hx := success x allowed nonzero
  rw [same ask tape p [], success y valid nz] at hx
  exact diff hx

-- A second formulation covers arbitrary post-processing of the decision
-- interface (including other schedules for batching, expiration and retries).
-- It cannot observe raw time, local display columns or private state.
theorem postProcessing {Output : Type} (protocol : Decisions → Output)
    (x : Ledger) (k : Nat) (pos : k > 0) :
    protocol (decisions (scale k x)) = protocol (decisions x) := by
  rw [decisions_scale _ _ pos]

end L1
