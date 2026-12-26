import L1.SessionExamples

namespace L1

-- Hypothetical observations, never constructors of Action.
-- One entry and its double are legal inputs in both examples.
theorem threshold_leaks :
    decide ((30 : Int) > 40) ≠ decide ((2 : Int) * 30 > 40) := by decide

theorem equality_leaks :
    decide ((30 : Int) = 30) ≠ decide ((2 : Int) * 30 = 30) := by decide

theorem interval_leaks :
    decide (20 ≤ (30 : Int) ∧ (30 : Int) ≤ 40) ≠
    decide (20 ≤ (2 : Int) * 30 ∧ (2 : Int) * 30 ≤ 40) := by decide

theorem rounding_leaks :
    (4 + 5) / 10 = 0 ∧ (2 * 4 + 5) / 10 > 0 := by decide

theorem numeric_text_leaks :
    (toString (30 : Nat)).toList.contains '3' ≠ (toString (2 * 30 : Nat)).toList.contains '3' := by decide

-- The paired inputs agree on authorized data, but differ in private text.
theorem hidden_search_leaks :
    ("牛奶500ml".toList.contains '奶') ≠ ("面包".toList.contains '奶') := by decide

theorem raw_memo_leaks :
    ("商品 30 元" : String) ≠ "商品 60 元" := by decide

-- The total is identical. Sending the matching individual rows reveals
-- which purchase was selected even though the only grant was an aggregate.
theorem matched_row_leaks :
    ([("甲", 30)].map Prod.snd).sum = ([("乙", 30)].map Prod.snd).sum ∧
    (["甲"] : List String) ≠ ["乙"] := by decide

theorem confirmed_trace_scale (cs : Conditions) (book : Ledger) (k : Nat)
    (pos : 0 < k) (ask : Strategy) (tape : Tape) (p : Public) (h : History) :
    trace (confirmSelection cs (scale k book)) ask tape p h =
    trace (confirmSelection cs book) ask tape p h := by
  rw [confirm_scale, trace_scale _ k pos]

-- The predicate may inspect any metadata, never the monetary ticks.
theorem metadata_trace_scale (test : Meta → Bool) (book : Ledger) (k : Nat)
    (pos : 0 < k) (ask : Strategy) (tape : Tape) (p : Public) (h : History) :
    trace ((scale k book).filter fun x => test x.key) ask tape p h =
    trace (book.filter fun x => test x.key) ask tape p h := by
  rw [selected_scale, trace_scale _ k pos]

-- Same authorized selection, different unselected refunds. Even the
-- presence of a ratio slot may reveal the sign of the period denominator.
theorem baseline_leaks :
    let selected : Int := 30
    decide (0 < selected + 10) ≠ decide (0 < selected - 40) := by decide

theorem matched_not_whole :
    let selected : Int := 30
    (0 : Int) - selected ≠ 100 - (selected + 10) := by decide

theorem guessed_price_leaks :
    ("价格30元".toList.contains '3') ≠ ("价格60元".toList.contains '3') := by decide

namespace Examples

def terms : Conditions :=
  [[⟨.merchant, .equals, "Cafe"⟩],
   [⟨.posting_memo, .contains, "500ml"⟩, ⟨.narration, .contains, "88VIP"⟩],
   [⟨.transaction_memo, .excludes, "取消"⟩]]

#guard sameFilter ⟨none, none, none, terms, none⟩
  ⟨none, none, none, (terms ++ terms).reverse.map (fun c => c.reverse ++ c), none⟩

def orders : Ledger :=
  sample.map fun p => {p with key := {p.key with
    transactionMemo := "采购"
    postingMemo := if p.key.month == 1 then "牛奶500ml" else "面包"
    note := if p.key.month == 3 then "88VIP" else "午饭"}}

#guard textMatches (orders[0]).key ⟨.posting_memo, .ends_with, "ml"⟩
#guard textMatches (orders[0]).key ⟨.posting_memo, .starts_with, "牛奶"⟩
#guard textMatches (orders[0]).key ⟨.merchant, .in, "Cafe|便利店"⟩
#guard textMatches (orders[0]).key ⟨.posting_memo, .any_contains, "牛奶|面包"⟩
#guard textMatches (sample[0]).key ⟨.posting_memo, .is_empty, ""⟩

def aliasRow : Meta := {(orders[0]).key with
  postingMemo := "token", blocked := [.posting_memo], issued := [(.posting_memo,"token")]}
def aliasTerm : Term := ⟨.posting_memo, .equals, "token"⟩

#guard textMatches aliasRow aliasTerm
#guard !textMatches {aliasRow with issued := []} aliasTerm
#guard !textMatches {aliasRow with issued := [(.merchant,"token")]} aliasTerm
#guard !textMatches aliasRow {aliasTerm with op := .starts_with}

def locked : Scope := {deep with condition := some 11}
def byCategory : Query := {group := .account, condition := some 11}
def matched := confirmSelection terms orders

#guard (matched.filter (matchesQuery byCategory)).length == 3
#guard (subtotal "" (matched.filter (matchesQuery byCategory))).expenses == 160
#guard (query locked byCategory matched).isSome
#guard (query locked {byCategory with condition := some 12} matched).isNone
#guard (query locked {byCategory with group := .transactions} matched).isNone
#guard (query locked {byCategory with filters := terms} matched).isNone
#guard (query deep {group := .month, filters := terms} orders).isNone
#guard (query {deep with readMemo := true} {group := .posting_memo} orders).isSome
#guard (step matched {scope := locked} (.get_statistics byCategory) [1,2,3,4]).1 != .retry

end Examples
end L1
