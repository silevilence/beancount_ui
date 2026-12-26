import L1.Statistics

namespace L1.Examples

def scope : Scope := {deep := false, hideNote := true, hideMerchant := true, months := [1,2,3,4,5]}

def cost (m : Nat) (x : Int) (a : String := "Expenses:Food") : Posting :=
  ⟨⟨m,m,m,m,a,"Cafe","lunch",false,"","",false,[],[]⟩,x⟩

def data : Ledger := [cost 1 50, cost 2 50, cost 4 600, cost 5 50]

def monthly (op : Op) (b : Ledger := data) :=
  calculation scope {group := .month} op .expenses b

#guard (monthly .rank).any (·.labels == ["4","1","2","5","3"])
#guard (monthly .anomaly).any (·.labels == ["3","4"])
#guard (monthly .concentration).any (·.text == "最高项占比过半")
#guard (monthly .growth [cost 5 10]).any (·.slot == .absent)
#guard (monthly .share [cost 1 50, cost 3 (-1)]).any (·.slot == .absent)
#guard (monthly .mom).any (·.text == "减少")
#guard (monthly .yoy).any (·.slot == .absent)
#guard (monthly .volatility).any (·.text == "波动较大")
#guard (monthly .trend).any (·.text == "波动后持平")
#guard (query scope {group := .merchant} data) == none
#guard (query scope {group := .day, month := some 6} data) == none
#guard (calculation scope {group := .account} .contribution .expenses
  [cost 1 100, cost 5 130, cost 1 1 "B", cost 5 3 "B"]).any (·.fastest == ["B"])
#guard (calculation scope {group := .account} .recurring .expenses
  [cost 1 1, cost 2 1, cost 3 1]).any (·.labels == ["Expenses:Food"])

#guard (calculation scope {group := .merchant} .sum .expenses data).isNone

end L1.Examples
