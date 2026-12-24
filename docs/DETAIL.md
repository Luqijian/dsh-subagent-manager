# 子智能体管理器 / Subagent manager

在对话输入区的模型选择器旁放置「子智能体」按钮：管理当前会话子智能体的**模型池**、**已有子智能体的操作**和**用量费用**，以及全局的**模型分档**。团队协作未开启时点击按钮会先开启团队协作。

## 模型池与分档

- 勾选若干模型作为可用池，为每个模型选择思考强度。
- 模型的分档（轻量 / 中 / 重或未分档）是全局配置，对所有会话、方案与新会话默认生效；在任意会话为某个模型改档，其他会话里同一模型的档位同步变化。
- 未点名的委派按策略分配：默认「按档位」只在默认档内轮询（默认档为空时退回全部已选模型轮流），可改为「轮询」。
- 主智能体显式点名池内模型时尊重其选择；点名池外模型会被改写为池内模型。
- `fork` 默认跟随主模型（不消耗轮询计数），可改为同样套用模型池。
- 分档说明会注入主智能体提示（`subagent:manager`），仅在团队协作开启且池非空时出现。
- 池内模型与策略按根会话保存并持久化，档位全局保存；池内模型从目录消失时自动回退，不会让委派失败。

## 子智能体

- 列出每个子智能体：模型、档位、tokens、费用、耗时、结束原因、是否可继续。
- 操作：打开该会话、中断、插话（`steer`）、逐个切换模型与思考强度（不打断运行中的任务）。
- 升一档继续：对可继续的子智能体切到池内更高一档并排队「继续」；没有更高档时给出提示。
- 自动升档（默认关）：子智能体以 `max-tokens` 结束时自动升一档继续，最多两次。

## 用量与预算

- 合计和逐子行显示 tokens、费用、缓存命中率；只统计子会话自己的事件（fork 继承的不计），根会话用量计入合计。
- 单价由用户按模型填写（每百万 tokens）；模型目录不含价格。缺单价时费用显示 `—` 并提示补价。
- 预算支持 tokens 上限、金额上限或两者：`warn` 只在横幅与提示里提示；`block` 在用量达到上限时拒绝新的委派并报错。
- 内置三套档位方案：省钱（轻量）、均衡（中）、质量（重度）；点击按钮即自动勾选全局分档中该档的全部可用模型（已勾选模型保留思考强度，新勾选取默认强度），并设 `assign: tier-first` 与对应 `defaultTier`；该档暂无模型时保留原勾选。可把当前配置命名保存并设为新会话默认；已保存方案以快捷按钮列出，点击立即套用并勾选方案内的全部模型；也可选中后点「套用」或「删除方案」（删除后清空选中并提示「方案已删除」）。

## 侧边栏与全局设置

- 侧边栏新增「子智能体」入口，打开即是完整的全局设置页；输入区的「子智能体」按钮仍管理当前会话的模型池、子智能体与用量。
- 设置页也新增「子智能体」区块，包含：模型档位（按 provider 分组列出全部模型，逐模型选择档位）、新会话默认策略（摘要 + 三档模板一键生成 + 从方案设为默认 + 清除默认）、方案（命名保存当前默认、设为默认、删除）、模型单价与货币。
- 所有改动直接写入全局设置（`settings.global`）与价格表，对全部会话立即生效，无需进入具体会话。

## 作用范围与限制

- 池内模型与策略按根会话持久化，档位全局持久化；重启后仍然有效，对子智能体树中的所有委派生效。
- 「新会话默认」只套用于尚无记录的根会话。
- 金额预算依赖单价完整；tokens 预算按 input+output+cacheRead+cacheWrite 总和比较。
- 真机提示效果与冷会话用量需在 GUI 中人工确认（见仓库 PLAN 第 5.3 节）。

## English

A "Subagents" chip sits beside the model selector in the composer. It manages the
model pool for a session's subagents (three tabs: pool, children, usage), and also
opens Agent Teams when they are still disabled.

- Pool & tiers: pick catalog models and reasoning effort; each model's tier
  (light / medium / heavy or unassigned) is a global setting shared by every
  session, preset and new-session default. Tasks without an explicit route go to the
  default tier (`tier-first`, round-robin inside that tier, falling back to all
  routes when the tier is empty) or across all routes (`round-robin`). Explicit
  in-pool routes are honored; out-of-pool routes are rewritten into the pool.
  Forks inherit the lead's model by default (or use the pool if configured). The
  tier description is injected into the lead's system prompt only while teams are
  enabled and the pool is non-empty.
- Children: list model, tier, tokens, cost, duration, stop reason and whether the
  child is continuable; open the child session, interrupt it, send a steering
  prompt, switch model/effort per child, or "upgrade one tier and continue".
  Optional auto-upgrade on `max-tokens` stops (off by default, at most twice).
- Usage & budget: per-child and total tokens, cost, cache hit rate and duration
  from children's own events (fork-inherited events excluded). Prices are entered
  per model (per million tokens); missing prices show "—". Budgets in tokens or
  money (or both) work as `warn` (banner + prompt line) or `block` (refuse new
  delegations once exceeded — the only path that may fail delegation).
- Presets: three built-ins (economy / balanced / quality) and named presets that
  can be applied or set as the default for new sessions.
- Sidebar & global settings: a "Subagents" entry in the sidebar and a "Subagents"
  section in Settings open the same global page (model tiers, new-session
  default, presets, model prices and currency). Changes write to the global
  settings and apply to every session immediately.

Only the local owner may call the plugin RPC. All hook failures fall back to
pass-through, except the budget `block` error.
