import L1.Statistics

namespace L1.Examples

def scope : Scope := {deep := false, hideNote := true, hideMerchant := true, months := [1,2,3,4,5]}

def cost (m : Nat) (x : Int) (a : String := "Expenses:Food") : Posting :=
  ⟨⟨m,m,m,m,a,"Cafe","lunch",false⟩,x⟩

def data : Ledger := [cost 1 50, cost 2 50, cost 4 600, cost 5 50]

def monthly (op : Op) (b : Ledger := data) :=
  calculation scope {group := .month} op .expenses b

#guard (monthly .rank).labels == ["4","1","2","5","3"]
#guard (monthly .anomaly).labels == ["3","4"]
#guard (monthly .concentration).text == "最高项占比过半"
#guard (monthly .growth [cost 5 10]).slot == .absent
#guard (monthly .share [cost 1 50, cost 3 (-1)]).slot == .absent
#guard (monthly .mom).text == "减少"
#guard (monthly .yoy).slot == .absent
#guard (monthly .volatility).text == "波动较大"
#guard (monthly .trend).text == "波动后持平"
#guard (query scope {group := .merchant} data) == none
#guard (query scope {group := .day, month := some 6} data) == none
#guard (calculation scope {group := .account} .contribution .expenses
  [cost 1 100, cost 5 130, cost 1 1 "B", cost 5 3 "B"]).fastest == ["B"]
#guard (calculation scope {group := .account} .recurring .expenses
  [cost 1 1, cost 2 1, cost 3 1]).labels == ["Expenses:Food"]

end L1.Examples
