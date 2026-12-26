# L1 金额保护的 Lean 模型

在 `formal/` 运行 `lake build`。使用 `lean-toolchain` 固定的 Lean 4 和自带 Std，无需 Mathlib。应用的 Python 服务不载入 Lean。范围、反例和发布口径见[保护规范](../docs/ai-analysis-l1.md)。

## 为什么能共用一个证明

模型把同币种金额表示为带符号的整数刻度。用整份投影的最大公因数约去共同单位。即使包含零、退款和收入，`reconstruct` 也证明把公因数乘回去会逐笔恢复输入。`canonical_scale` 证明整体乘任意正整数后，约去单位的结果相同。此表示只在本地数学模型内使用，不能作为模型消息发出。

`Query.lean` 和 `Statistics.lean` 只对约去共同单位后的数据定义可见决策。每个操作共享同一个等式证明，证明对任意筛选、金额字段和操作成立。它不假设各分支本身安全。局部数值计算只要不改变对外的标签、可用性或输出结构，就不会影响这个命题。由此也能看出验证的边界：**Lean 不会自动证明 Python 的实现只使用了这些决策**。例如对规范化整数偷偷加固定阈值，依然可能通过尺度检查，却不符合实际工具规范。需要另查接口、实现、数值边界和真实请求。

## 工具对照

Python 文件均位于 [backend/beancount_ui/analysis](../backend/beancount_ui/analysis/)。`QueryView` 表示可见行和最高最低月份，固定列每行分配三个与金额无关的代号。`Finding.slot` 只区分无值、金额代号和比例代号。日期和已授权标签在模型中作为公开编码，月份按连续月份编号，时间段包含授权范围内的空期。

| 操作 | Python 入口 | Lean 定理和计算分支 | 核对重点 |
| --- | --- | --- | --- |
| get_statistics | queries.Book.query、privacy.Visibility.dataset | query_scale / aggregate、queryView | 分组、科目子树、缺月、越权、前 40 行、1000 行截断 |
| sum、mean、median、stddev | calculations.calculate、Finding.visible | calculation_scale / compute | 空结果、代号、商家总体合计 |
| min、max、rank | calculations.calculate | calculation_scale / ordered | 首个并列项、负值、前五项 |
| difference、compare、trend | calculations.calculate | calculation_scale / trend | 时段不足、首末相等但中途波动 |
| growth、mom、yoy | calculations.calculate | calculation_scale / change | 基期缺失或非正、增减方向 |
| share、concentration | calculations.calculate | calculation_scale / compute | 负值、零分母、正好一半、最高项占比 |
| anomaly | calculations.calculate | calculation_scale / outliers | 双倍中位数、离差阈值、四期下限 |
| volatility | calculations.calculate | calculation_scale / compute | 总体方差的整数比较、总和为零 |
| contribution、recurring | calculations.category_history | calculation_scale / history | 增额与增幅排序不同、连续三个月有非零活动 |

`Examples.lean` 用可计算的命题核对边界。`Basic.lean` 中两个反例展示直接暴露绝对阈值或舍入后的判零会导致差异。它们不属于允许操作。

直接回答还会用到 Python 返回的合计、前五项金额和占比、增长明细代号。Lean 的 `Finding.slot` 只表示主结果。额外字段、正文替换和追问时的代号复用由 [Python 成对账本测试](../tests/test_analysis_l1.py) 核对，未对这些字段的序列化做程序级证明。


## 文字条件

- [查询](L1/Query.lean)用外层全满足、内层任一满足表示有限的文字组合。交易和分录备注分别取值。可见原文支持首尾、空值、字面多选。遮蔽字段只能精确选择已签发的同字段完整代号。与 Python 的 `references` 对应，Lean 将可用代号作为元数据投影输入。`blocked_requires_grant` 证明命中需要同字段授权。会话签发、过期和随机性由实现测试独立核对。应用先做大小写折叠、空白处理和标签遮蔽，Lean 使用处理后的文字和遮蔽标记。
- 本地确认分两步。先用用户确认的原始文字执行 `confirmSelection`，再用会话代号引用整组命中集合。私有文字不作为协议输入，模型只能使用批准的汇总分组。`confirm_scale` 和 `text_selected_scale` 在原始刻度核对选择结果，`confirmed_trace_scale` 通过 `trace_scale` 核对多轮。工具请求、拒绝、细分预算、条件换序和重复条件经过会话与算例检查。深度模式由 `deep_limit_free` 取消细分上限，汇总模式保留。每轮上限与程序一致，为 48 次调用。
- [文字反例](L1/TextExamples.lean)对假设新增的可见判断给出具体见证。[排除清单](exclusions.md)记录前提、反例或备注、替代操作。CI 比对登记项目及具名结论，逐项运行拒绝或遮蔽测试。新增操作需同步维护清单及权限组合，人工复核语义是否相符。
- Python 另查实际请求的字段、别名、条件代号、追问和本地保存。跨语言样例对同一组「且」「或」「排除」条件核对命中的各条分录月份。实际模型的语言理解、文字与价格的外部关联和任意程序代码均不在此证明内。

## 消费分析和模拟

五个接口由 `Insights.lean` 的 `insight_scale` 全称量化。它证明工具结果和查询限制状态（包括重叠小样本拒绝）一起保持一致。`selected_scale`、`expense_scale` 和 `mean_direction_scale` 还单独核对未约去单位时的筛选、求和与笔均方向。对应的程序入口在 `insights.py`，接口算例在 [test_analysis_insights.py](../tests/test_analysis_insights.py)。

| 工具 | 分支 | 权限和对照样例 |
| --- | --- | --- |
| purchase_frequency | purchases、receiptValues | 时间分组，按交易合并，净额非正不计。首末期天数来自公开日历，部分时段标识取自实际查询区间。 |
| purchase_size | purchases、twiceMedian | 复用消费笔数，只比较交叉乘积和双倍中位数，空期不猜测。 |
| expense_share | runInsight | 分母取授权期内同币种全部净支出，拒绝非正分母或负分子。 |
| simulate_budget | simulate、runInsight | 用户限制依据公开问题，预设档位来自请求。没有正净支出时拒绝模拟，本地四舍五入不影响外发判断。 |
| exclude_expense | runInsight、simulateExclusion | 单笔需深度权限及已显示的交易代号，选择器在模型内表示为对应样例行位置。汇总模式整类模拟再次检查月度细分限制。商品模式只排除匹配支出，不扩展为整单。每次以原始账本重算。 |

本地条件使用同期基准必须有 `comparePeriod` 授权。`net_scale`、`period_share_scale`、`scenario_scale` 核对原始净额、比例交叉乘积和精确的模拟结余分子。后者仅针对舍入前的计算。显示节省额按分舍入，显示结余与其保持一致。模型没有观察舍入后金额的分支。`baseline_leaks` 说明分母是否为正可以暴露未选中部分的信息。

模型的交易序号只用于本地合并同笔分录。对外只保留同一查询中哪些行使用了同一随机代号。不会把原始交易序号、金额或净支出比例发给模型。


## 多轮定理

- [Session.lean](L1/Session.lean) 中 `decisions_scale` 调用查询、计算、新工具三个等式和 `canonical_scale`。所有依赖金额的模型输入集中在 `Decisions`，包括饼图是否可用、样本重叠和失败。 `step_safe` 比较一对步骤的回复和后继状态。金额代号用分配顺序和抽象随机符号表示，表格数据行有固定数量的引用，已知引用可以复用。
- [Theorem.lean](L1/Theorem.lean) 中 `trace_scale` 对随机输入列表做归纳，策略下一步可以读取全部历史，停止和失败也属于观察。任意相同随机输入逐点得到相同记录，因而用同一独立分布采样时结果同分布。无需假设某个特定大模型会遵守提示词。
- `L1_unbounded` 使用两倍副本。`L1_bounded` 从 `Legal cap` 的两种情形分别构造两倍或一半的副本，并用 `fits` 证明没有越界。目标值和副本值都非零。`protectedPosting` 覆盖任意非零分录，`noDecoder` 覆盖非零加权和，包括按固定元数据选取的收支、结余、差额。没有声称有限货币域的每个边界输入都满足 `Legal`。
- 会话是公开逻辑协议的抽象，按步骤展开批量请求，外部取消和超时作为共同输入，文本规则、日期映射、代号实际字符串、工具分批、历史裁剪与过期不逐行复刻。`postProcessing` 允许改变这些处理方式，前提是它们只依赖相同的公开输入与 `Decisions`。Python 是否满足这个前提仍需单独验证。
- [SessionExamples.lean](L1/SessionExamples.lean) 检查依赖前一步编号的自适应追问、碰撞、失败和有限边界。`L1.lean` 打印定理的公理依赖，基础逻辑允许 `propext`、`Classical.choice`、`Quot.sound`。不使用占位证明。


## 复现 CI 检查

在仓库根目录使用项目锁定的 Python 环境和 `lean-toolchain` 指定的 Lean 版本运行以下命令。日常运行应用和默认的 Python 测试都不依赖 Lean。

```sh
uv run --locked pytest -q -s formal/test_l1.py tests/test_analysis_l1.py
uv run --locked pytest -q tests/test_analysis_l1.py -k "generated_pairs and 301"
```

- [formal/test_l1.py](test_l1.py) 构建 Lean，核对 37 个具名结论的公理依赖，检查缺项、额外公理和占位证明。[Parity.lean](Parity.lean) 和 Python 从相同的五个月样例计算月份、极值、交易归属、19 种操作各三列的判断及五种分析工具的结果。比较的是可见标签、说明和代号类型。
- [test_analysis_l1.py](../tests/test_analysis_l1.py) 比较受保护的工具名、参数名、权限、分组、计算和模拟选项与 Lean 枚举。新增工具要登记请求、可观察判断和对应算例。三个会话入口分别是 `get_ledger_info`、`list_accounts` 和 `get_statistics`，计算入口是 `calculate` 和上表五个工具。报告组件 `add_table`、`add_metric`、`add_chart`、`add_section` 以及 `finish_answer`、`finish_report` 和 `clarify` 由 `step_safe` 覆盖。保护开启时不提供 `query_bql`。
- 成对账本用固定种子和倍数生成。测试编号保留种子、倍数和权限，如 `301-100-deep`。复现失败时按第二条命令替换种子，将触发数据和操作顺序保留为回归用例。两次运行在随机源配对，逐字比较实际请求，连同引用复用、图表降级、拒绝、重试和历史一起检查。检查器自测会注入明文、绝对门槛、错误差异、错误复用及未登记工具。

这些是有限样例。调整已有工具的业务含义仍需人工复核，不应从 CI 通过推断整个应用已经得到程序级证明。
