import L1.Examples
import L1.Insights

namespace L1.Examples

def selected : Query := {group := .month, account := some "Expenses:Food"}
def deep : Scope := {scope with deep := true, calendar := [(1,1,1),(2,2,2),(3,3,3),(4,4,4),(5,5,5)]}
def sample : Ledger :=
  [cost 1 100, cost 1 (-20), cost 2 80, cost 3 80, cost 4 800, cost 5 40,
   {cost 5 40 with key := {(cost 5 40).key with transaction := 9}}]

def tryTool (op : Insight) (q : Query := selected) (s : Scope := deep) :=
  (insight s q op {} sample).map (·.1)

#guard (tryTool .purchase_frequency).map Finding.text ==
  some "首末期消费笔数增加，按天折算频率增加"
#guard (tryTool .purchase_size).map Finding.text ==
  some "首末期消费笔数增加，按天折算频率增加，笔均支出减少，中位数减少，同期净支出持平，首末期天数相同"
#guard (tryTool (.simulate_budget .ten false)).map Finding.slot == some .money
#guard (tryTool (.simulate_budget .ten true)).isNone
#guard (tryTool (.exclude_expense (some 4) none)).map Finding.text ==
  some "假设排除当月该科目全部净支出，结余排名上升，原结余异常，模拟后异常"
#guard (tryTool (.exclude_expense none (some 4)) {group := .transactions} scope).isNone
#guard (tryTool (.exclude_expense none (some 40)) {group := .transactions}).isNone
#guard (tryTool (.exclude_expense none (some 4)) {group := .transactions}).isSome
#guard (tryTool (.exclude_expense (some 4) none) {selected with group := .transactions}).isNone
#guard (allowFilter sample {selected with month := some 4} {small := [4]}).isNone

-- The full range is Mon 1 June to Sun 2 August 2026. Filtering down
-- to July leaves a Wednesday start and a Friday end.
def summer : Scope := {scope with
  months := [6,7,8]
  calendar := (List.range 63).map fun d =>
    (d+1, d/7+1, if d < 30 then 6 else if d < 61 then 7 else 8)}
def julyCosts : Ledger :=
  [5,9].map fun week => {cost 7 80 with key := {(cost 7 80).key with week}}
def weekly (m : Option Nat) :=
  (insight summer {group := .week, month := m} .purchase_frequency {} julyCosts).map (·.1.text)
#guard weekly (some 7) == some "首末期消费笔数持平，按天折算频率持平，含非完整时段"
#guard weekly none == some "首期或末期没有正支出记录，无法比较"

end L1.Examples
