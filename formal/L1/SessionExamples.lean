import L1.InsightExamples
import L1.Theorem

namespace L1.Examples

-- Choose the next request *after* seeing the actual reply and handle.
def adaptive : Strategy
  | [] => .get_statistics selected
  | (_, .dataset id _ _) :: _ => .analyze id .purchase_size
  | (_, .finding id _ _) :: _ => .add_section id
  | (_, .accepted _) :: _ => .finish_report
  | (_, .finished) :: _ => .followup "这次该怎么做"
  | (_, .history ((id, _) :: _) _) :: _ => .analyze id (.simulate_budget .ten false)
  | _ => .stop

def initial : Public := {scope := deep}
def tape : Tape := [List.range 18, [0,1,18], [], [], [], [18,19,20]]
def runExample (x : Ledger) := trace x adaptive tape initial []

#guard (runExample sample).length == 6
#guard (runExample sample) == (runExample (scale 7 sample))
#guard (runExample sample).head?.any (fun event => match event.2 with
  | .finding 19 f [20] => f.slot == .money
  | _ => false)
#guard (step sample initial (.analyze 0 .purchase_frequency) []).1 == .retry
#guard (step sample {initial with failures := 3} .invalid []).1 == .terminated
#guard (step sample {initial with calls := 20} .list_accounts []).1 == .terminated
#guard (step sample initial (.get_statistics selected) [2,2]).1 == .retry

-- A two-tick cap allows either one or two ticks.
example : Legal 2 [cost 1 1] := .inl (by decide)
example : Legal 2 [cost 1 2] := .inr ⟨[cost 1 1], by decide, by decide⟩

end L1.Examples
