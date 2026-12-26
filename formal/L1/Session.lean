import L1.Insights

namespace L1

-- All ledger-dependent inputs to the protocol. The strategy cannot call
-- this record directly; access goes through the authorized step function.
structure Decisions where
  accounts : List String
  stats : Scope → Query → Option QueryView
  result : Scope → Query → Op → Field → Option Finding
  extra : Scope → Query → Insight → Budget → Option (Finding × Budget)
  limit : Scope → Query → Budget → Option Budget
  pie : Scope → Query → Field → Bool

def pieAllowed (book : Ledger) (s : Scope) (q : Query) (f : Field) : Bool :=
  let rows := aggregate s q (book.filter (matchesQuery q))
  let xs := rows.map (Row.atField f)
  q.group != .transactions && f != .net && rows.length <= 10 &&
    xs.all (· >= 0) && xs.any (· > 0)

def decisions (book : Ledger) : Decisions where
  accounts := (((canonical book).map (·.key.account)).eraseDups.mergeSort).take 300
  stats := fun s q => query s q book
  result := fun s q op f => calculation s q op f book
  extra := fun s q op budget => insight s q op budget book
  limit := scopedLimit (canonical book)
  pie := pieAllowed (canonical book)

theorem decisions_scale (book : Ledger) (k : Nat) (pos : 0 < k) :
    decisions (scale k book) = decisions book := by
  unfold decisions
  simp only [query_scale _ _ _ _ pos, calculation_scale _ _ _ _ _ _ pos,
    insight_scale _ _ _ _ _ _ pos, canonical_scale _ pos]

inductive Action where
  | get_ledger_info
  | list_accounts
  | get_statistics (q : Query)
  | calculate (id : Nat) (op : Op) (field : Field)
  | analyze (id : Nat) (op : Insight)
  | add_chart (id : Nat) (pie : Bool) (field : Field)
  | add_table (id : Nat)
  | add_metric (id : Nat)
  | add_section (id : Nat)
  | finish_answer (text : String)
  | finish_report
  | clarify
  | followup (question : String)
  | invalid
  | stop
  deriving DecidableEq, Repr

inductive Reply where
  | info (scope : Scope)
  | accounts (labels : List String)
  | dataset (id : Nat) (view : QueryView) (slots : List Nat)
  | finding (id : Nat) (view : Finding) (slots : List Nat)
  | accepted (kind : String)
  | retry
  | finished
  | history (sources : List (Nat × Query)) (findings : List (Nat × Finding))
  | terminated
  deriving DecidableEq, Repr

-- Random symbols are paired one by one, independently of amounts. The
-- first draw names the object, remaining draws name its fixed value slots.
def allocate (used draws : List Nat) : Nat → Option (List Nat)
  | 0 => some []
  | n+1 => do
    let id ← fresh used draws
    let rest ← allocate (id :: used) draws n
    return id :: rest

def active (p : Public) (id : Nat) : Bool :=
  p.created.any fun (key, turn) => key == id && p.turns <= turn + 3

def register (p : Public) (id : Nat) (slots : List Nat) : Public :=
  {p with used := id :: (slots ++ p.used), created := (id, p.turns) :: p.created}

def saveFinding (p : Public) (draws : List Nat) (f : Finding) : Option (Reply × Public) := do
  let id :: slots ← allocate p.used draws (if f.slot == .absent then 1 else 2) | none
  return (.finding id f slots, {register p id slots with findings := (id, f) :: p.findings})

def toolStep (d : Decisions) (p : Public) (a : Action) (draws : List Nat) :
    Option (Reply × Public) := do
  let s := p.scope
  let lookup := fun id => if active p id then p.sources.lookup id else none
  match a with
  | .get_ledger_info => return (.info s, p)
  | .list_accounts =>
    guard s.condition.isNone
    return (.accounts d.accounts, p)
  | .get_statistics q =>
    let view ← d.stats s q
    let b ← d.limit s q p.budget
    let id :: slots ← allocate p.used draws (1 + 3 * view.labels.length) | none
    return (.dataset id view slots,
            {register p id slots with budget := b, sources := (id, q) :: p.sources})
  | .calculate id op field =>
    let q ← lookup id
    guard (field != .net || (q.condition.isNone && q.filters.isEmpty))
    let filteredNet := field == .net && (q.account.isSome || q.merchant.isSome)
    let full : Query := {group := .month, month := q.month}
    if filteredNet then
      guard (q.group == .month && p.sources.any (fun (key, old) => active p key && old == full))
    let f ← d.result s (if filteredNet then full else q) op field
    saveFinding p draws f
  | .analyze id op =>
    let q ← lookup id
    let (result, budget) ← d.extra s q op p.budget
    saveFinding {p with budget} draws result
  | .add_chart id isPie f =>
    let q ← lookup id
    let supported := !isPie || d.pie s q f
    return (.accepted (if supported then "chart" else "table"), p)
  | .add_table id | .add_metric id =>
    let _ ← lookup id
    return (.accepted "layout", p)
  | .add_section id =>
    guard (active p id && (p.findings.lookup id).isSome)
    return (.accepted "section", p)
  | .finish_answer _ | .finish_report | .clarify =>
    return (.finished, {p with betweenTurns := true, turns := p.turns + 1})
  | .invalid | .stop | .followup _ => none

-- The transport encodes a failed validation as an invalid action. This
-- over-approximates arbitrary retries chosen from the entire public trace.
def transition (d : Decisions) (p : Public) (a : Action) (draws : List Nat) :
    Reply × Public := Id.run do
  let halt : Reply × Public := (.terminated, {p with stopped := true})
  if p.stopped || a == .stop || p.turns >= 12 then return halt
  if p.betweenTurns then
    if let .followup _ := a then
      let sources := p.sources.filter (fun x => active p x.1)
      let facts := p.findings.filter (fun x => active p x.1)
      return (.history sources facts,
        {p with sources, findings := facts, calls := 0, failures := 0, betweenTurns := false})
    return halt
  if p.calls >= 48 || p.failures >= 3 then return halt
  let next := {p with calls := p.calls + 1}
  match toolStep d next a draws with
  | none => return (.retry, {next with failures := p.failures + 1})
  | some result => return result

def step (book : Ledger) := transition (decisions book)

theorem step_safe : SafeStep step := by
  intro book k pos p a draws
  unfold step
  rw [decisions_scale book k pos]

end L1
