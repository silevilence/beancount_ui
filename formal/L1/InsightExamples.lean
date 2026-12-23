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

end L1.Examples
