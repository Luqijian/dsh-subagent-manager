# 子智能体管理器插件 · 实施计划（PLAN）

> 写于 2026-12-23，对应插件 v1.0.0、DSH 0.3.0-rc.2。工作目录 `/media/transpeed/Business/Development/dsh_subagent_manager`。
>
> **给实施者**：先读完本文件再动手。标注约定——**【已核实】**＝本机读运行中的安装源码/契约得到；**【待验证】**＝只推断、未实测，动手前先验证，并把结论回写到第 8 节。

## 0. 目标

用户诉求：把这个插件做成"最好用的子智能体管理插件"——方便使用，并且便于针对不同强度的任务采用不同模型，提高效率、节省成本。

现在的插件只回答"子智能体**能**用哪些模型"（一个池 + 轮询）。要做到"不同强度的任务用不同模型"，缺三块：

1. 主智能体不知道池里哪个模型适合什么任务；
2. 主智能体没点名时走轮询，成本和质量都不可预测；
3. 花了多少 token、多少钱，看不见。

实施顺序：**P1 → P2 → P3**。每批做完都要跑测试、更新文档、重载插件，并请用户在真实 GUI 点一遍。

## 1. 现状（v1.0.0）

### 1.1 文件

| 文件 | 职责 |
| --- | --- |
| `index.js`（321 行） | 宿主侧：池存储、目录索引、委派钩子、RPC |
| `client.js`（657 行） | 浏览器侧：composer 插槽按钮 + 弹层面板 |
| `package.json` | `dsh-subagent-manager`，ESM，无构建步骤、无依赖 |
| `cordis.patch.yml` | `insert: id: subagent-manager` |
| `locale/zh.json`、`locale/en.json` | 仅 `meta.title/description/detail`（市场展示用） |
| `README.md`、`docs/DETAIL.md` | 说明与市场详情页 |

目录不是 git 仓库。改大块之前先自己留一份副本。

### 1.2 运行结构

- **数据流**：`client.js` 在插槽 `conversation.input.right` 渲染按钮 → 经 `connection.rpc.call('/subagent-manager', method, payload)` → `index.js` 的 RPC handler → 包装后的 `ctx.subagents.startActivation`。
- **存储**：可选的 `ctx.get('storage')` → 第一个带 `kv` 的 backend → `kv.open({ name:'subagent-manager', version:1, tables:['sessions'], hasGlobal:false })`；每个根会话一条记录 = 路由数组 `Route[]`，`Route = { provider, model, reasoningEffort? }`。无 storage 时只在内存。
- **分配**：开了团队的根会话设池后，树上任何成员的委派（含子智能体再创建的下级）都经过 `applyPool()`（`index.js:201-237`）：点名池内路由 → 尊重；否则按根会话轮询；点名池外 → 被改写为池内。fork（`subagent_fork`）同样被轮询改写。
- **切换已有子智能体**：`ctx.subagents.selectModel(childId, selection, { kind:'user' }, signal)`。
- **安全兜底**：钩子里任何异常都回退为原样透传（`index.js:243-245`），委派不会因插件而失败。

### 1.3 RPC 一览（仅 `peer.principal.kind === 'owner'`）

| method | 入参 | 返回 `value` |
| --- | --- | --- |
| `pool/get` | `{sessionId}` | `{routes}` |
| `pool/set` | `{sessionId, routes}` | `{routes}`（过滤掉目录里不存在/不可路由/重复的路由与非法强度） |
| `catalog` | `{}` | `ctx.modelController.catalog()` 原样 |
| `child/select` | `{childId, provider, model, reasoningEffort?}` | `{selected}` |

信封：`{ok:true, value}` 或 `{ok:false, error:{code, message, details}}`；客户端 `call()` 遇 `!ok` 抛 `error.message`。

### 1.4 客户端要点

- `window.__ModuleLoader__.load({ id, factory(require) })`，`require('react')` 取 React；`apply(ctx)` 里 `ctx.locale.register(NS, messages)`、注入 `<style data-dsh-plugin>`、`ctx.slots.inject('conversation.input.right', …)`。
- 文案在 `client.js:26-109` 的 `messages.zh/en`（两边 key 必须一致）；`t(key, {count})` 占位。
- 样式只用 `--dsw-*` 令牌，类名前缀 `smp-`；面板用 CSS anchor positioning，portal 到 body，宽 `min(420px, 100vw-24px)`，`max-height: min(600px, 100dvh-96px)`。
- `PoolButton`（`client.js:550-636`）持有全部池状态并乐观保存；`PoolPanel`（`442-547`）顺序为：已有子智能体 → 可用模型 → 提示；`ChildRow`（`348-435`）、`ModelRow`（`312-345`）。
- 子智能体列表来自 `appCtx.sessions.list.getSnapshot().projectionsBySession[sessionId].values.subagentCatalog`（过滤 `mode !== 'external'`）；每个子智能体的当前模型来自其 `modelSelection.next`；面板打开时每 4 s `refreshProjections`。

### 1.5 安装、重载

```
plugin_manager(action=install_bundle, target=/media/transpeed/Business/Development/dsh_subagent_manager)
plugin_manager(action=set_plugin, target=include:subagent-manager, enabled=false)
plugin_manager(action=set_plugin, target=include:subagent-manager, enabled=true)
```

已安装副本是指向本目录的符号链接（见 Mnemon 文档，搜"子智能体管理器 交接"）；只改 `index.js`/`client.js` 时用后两条重载。

### 1.6 现有已知限制（README）

轮询分配；显式点名的池外模型被改写；强度项取决于目录 `reasoningEfforts`；真实 GUI 观感需人工看。

## 2. 平台能力速查（DSH 0.3.0-rc.2）

查契约：`cordis_inspect({ query:{ platform:'host', provider:'Service', method:'listService', input:{ service:'<名>' } } })`——`service`/`event` 必须放在 `input` 里。事件用 `provider:'Event', method:'listEvents', input:{ event:'<名>' }`。

读安装内源码：`read` 工具可直接读 `/opt/DeepSeek Harness/resources/app.asar/dsh/...` 下的文件；要搜索或列目录，把脚本写成 `.cjs` 文件再跑 `ELECTRON_RUN_AS_NODE=1 "/opt/DeepSeek Harness/deepseek-harness" 脚本.cjs`（原生 `cd`/`ls`/`cat`/`find` 进 asar 路径会报"不是目录"；内联 `-e` 脚本的引号容易被 shell 破坏）。

**提示注入【已核实】**
- `ctx.systemPrompt.context({ name, order, required?, interpolate?, text })`，`text` 可以是函数；内置插件（`dsh-timeline`、`dsh-sandbox-policy`、`dsh-cli-account`）都写成 `text: ({ agent, signal }) => …`，用 `context.agent?.session` 取会话，不需要内容时返回 `""`。
- `order` 可以直接写数字（`dsh-timeline` 用 `120`）；也可 `ctx.systemPrompt.getContextOrder('<平台内置名>')`。
- 可选依赖写法：`ctx.inject(['systemPrompt'], (scope) => { scope.systemPrompt.context(…) })`（`dsh-sandbox-policy`）。
- 运行时上下文每次请求前刷新，不像 section 那样固定，适合放会变的池配置（不打掉前缀缓存）。

**子智能体路由【已核实】**
- `dsh-subagent/lib/index.js` 的 `resolveChildAgentOptions(parent, requested, childDepth)`：子智能体默认继承父的 `provider/model/reasoningEffort/maxTokens`，再被 `requested`（即 `spec.agentOptions`）覆盖。
- `ForkInProcessProvider`（`dsh-subagent-fork-in-process`）：`inheritsParentContext = true`、`capabilities.agentOptions: true`、`agentPreset: false`、`continuable: true`。`SpawnInProcessProvider`（`dsh-subagent-spawn-in-process`）：`inheritsParentContext = false`、`agentPreset: true`。
- `ctx.subagents.getProvider(name)` 可取 provider，用来判断是否继承上下文（比写死 provider 名稳）。
- `ctx.subagents`：`rootOf(agent)`、`capacityOf(caller)→{running,limit}`、`namesOf(agent)`、`listDescendants(rootSessionId, signal)`、`selectModel(childId, selection, authority, signal)`、`interrupt(childId, authority)`、`prompt({ childSessionId, delivery:'queue'|'steer', content })`、`interruptByUser(childSessionId)`。
- 事件：`subagent/start`（`runId, provider, parentSessionId, id`）、`subagent/end`（同上 + `stopReason: completed|aborted|error|max-tokens|refusal` + `lastAssistantMessage`）。
- 主智能体的 `subagent` 工具参数：`description, prompt, name, provider, model, reasoning_effort`——主智能体可以显式点名路由。
- `agent/pre-step` 的 `modelSelection` 是"步骤开始时捕获、重试期间保留"的；`selectModel` 生效于子智能体的后续步骤。

**用量数据【已核实存在，汇总方式待验证】**
- `SessionEventMap['assistant/message']`：`{ turn, step, message, stream, usage?: TokenUsage }`；`TokenUsage = { inputTokens, outputTokens, totalTokens?, cacheReadTokens?, cacheWriteTokens?, reasoningTokens? }`；`message.source = { kind:'model', provider, model }`。
- `'request/header'`：`header.config`（provider/model/reasoningEffort/temperature/maxTokens/stop）+ `reason`。`'turn/end'`：`reason.kind ∈ completed|aborted|blocked|error|max-tokens|interrupted|forked`。
- `Session`：`ownEvents()`、`snapshotEvents(from?, toExclusive?)`、`readEvents(from?, to?)`、`seq`、`header`（`parentSession`、`origin:'subagent'|'side'|'rewind'`、`delegationDepth`、`agentPreset`）。`ctx.sessions.get(id)`、`ctx.sessions.list()`。
- fork 出的子会话会继承父的事件（`inheritedEventCount`），统计用量时要只算自己的事件（`ownEvents()`），否则会重复计费。

**出错重试【已核实写法，效果待验证】**
- `ctx.on('agent/request-error', ({ agent, failure, signal }, next) => …)`，返回 `Promise.resolve({ kind:'retry' })` 表示自己接管恢复，否则 `next()`（例：`dsh-compaction-image-offload`）。`failure = { message, code, status?, providerRetryAfterMs?, requestId? }`。

**其它**
- `ctx.agentTeams.setEnabled(…)`、`ctx.tokenMeter.contextPressure(session)`、`ctx.approval.setPolicy(agent, policy)`、`ctx.tools.restrict(filter)`（签名用 `cordis_inspect` 查）。
- 客户端：`appCtx.uiWorkspace.openSession(target)`、`appCtx.sessions.refreshProjections(id)`。
- 模型目录 `LlmModelInfo` 只有 `provider/id/name/description/inputModalities/badge`——**没有单价**，价格表必须由用户自填。
- 客户端能 `useProjection` 的视图（`agentTeam`、`subagentCatalog`、`modelSelection`）由平台用 `{ key, stateVersion, stateSchema, init, apply, wire:{viewSchema,view} }` 定义并在 session controller 的 typert 线缆 schema 里登记；插件新增一个此类视图成本高，**不要走这条路**，用插件自己的 RPC 传数据。

## 3. 设计

### 3.1 数据模型 v2（每个根会话一条记录，仍存表 `sessions`）

```js
{
  version: 2,
  routes: [{ provider, model, reasoningEffort?, tier? }], // tier ∈ 'light'|'medium'|'heavy'，省略 = 未分档
  assign: 'tier-first' | 'round-robin',                    // 未点名路由时的默认分配
  defaultTier: 'light' | 'medium' | 'heavy',               // assign = tier-first 时生效
  fork: 'inherit' | 'pool',                                // 继承上下文的 provider（fork）是否套用模型池
  // P2 追加：budget: { tokens?, money?, mode: 'warn'|'block' }, autoUpgrade?: 'off'|'resume'
}
```

- **迁移**：读到 v1 记录（纯数组）→ `{ version:2, routes, assign:'round-robin', fork:'pool' }`，保持老会话行为不变；写回时按 v2 落盘。
- **新默认**（用户在新面板里第一次勾选模型时）：`assign:'tier-first'`、`defaultTier:'light'`、`fork:'inherit'`。
- 全局数据（单价表、自定义方案、新会话默认方案）另存：加一张表 `settings`，用固定 key（如 `global`）。`hasGlobal:false` 的语义【待验证】，见 8.5。

### 3.2 分配算法（替换 `applyPool` 的选路部分）

记 `pool = 会话配置`，`routable = pool.routes ∩ 当前可路由`：

1. 委派点名了池内路由 → 保留；强度 = 委派给的强度 ?? 路由自带强度（不变）。
   - 增强"点名"的识别：`provider+model` 都给且命中 → 命中；只给 `model` 且池内恰好一条同 id → 命中；只给 `provider` 且池内该 provider 恰好一条 → 命中。
2. 未命中，且是继承上下文的 provider（`ctx.subagents.getProvider(spec.provider)?.inheritsParentContext === true`）且 `fork === 'inherit'` → **原样透传**（沿用主智能体模型，保住 fork 继承上下文的缓存命中）。
3. 未命中，`assign === 'tier-first'` → 候选 = `routable` 中 `tier === defaultTier` 的路由；候选为空则退回全部 `routable`；候选内按根会话轮询。
4. 未命中，`assign === 'round-robin'` → 全部 `routable` 轮询（现行为）。
5. 点名池外：`tier-first` 下当作"未命中"（进默认档）；`round-robin` 下照旧轮询。委派给的强度不带入另一档模型。

fork 的理由：fork 继承整段对话，换到别的供应商后继承的前缀要按未缓存输入重新计费，还可能遇到不兼容的回放状态。

### 3.3 提示上下文（让主智能体知道档位）

- 用 `ctx.inject(['systemPrompt'], …)` 注册一个 context：`name:'subagent:manager'`、`interpolate:false`、`text: (context) => …`；`inject` 导出数组保持不变（现有冒烟测试断言它恰为 4 项）。
- 取根会话：`const agent = context.agent ?? undefined; const root = agent && ctx.subagents.rootOf(agent)`；无池（或未开团队）返回 `""`。树里的子会话也走同一逻辑，这样下级委派也能按档位点名。
- `order`：先在 `dsh-system-prompt` 里查 `CONTEXT_ORDERS`（`SUBAGENT_DELEGATION` 等内置名的数值），选一个紧邻 `subagent:*` 的数字。
- 文案用英文（DSH 系统提示为英文），简短，草稿：

```
Subagent manager (set by the user for this session):
- light: deepseek-chat [provider deepseek], effort low — reading, searching, summarizing, formatting, small localized edits
- heavy: glm-4.6 [provider zhipu], effort high — design, cross-module refactoring, tricky debugging, security review
Tasks you do not route explicitly go to the "light" tier. To pick a tier, pass the provider and model of one of its models (and reasoning_effort when useful) to the `subagent` tool; use a higher tier only when the task needs it. Models outside the pool are rewritten to the pool.
```

- 三档的默认适用说明（后续可做成可编辑）：light＝读代码、搜索、总结、格式化、小范围改动；medium＝常规实现、写测试、评审；heavy＝方案设计、跨模块重构、疑难排查、安全审查。未分档的模型列在 `- unassigned:` 下，不参与默认档。
- `assign === 'round-robin'` 时文案改为"未点名的任务在池内轮流分配"。

### 3.4 用量与费用

- **来源**：子会话自己的 `'assistant/message'` 事件（`data.usage` + `data.message.source`），按 `(provider, model)` 累加，并记首末时间。子智能体清单用 `ctx.subagents.listDescendants(rootId, signal)`。
- **增量**：内存缓存 `childId → { processed, byRoute, firstAt, lastAt, lastModel }`，每次只扫新增事件；面板打开时按现有 4 s 节奏经 RPC `usage/get` 拉取。
- **持久化**：`subagent/end` 时把该子智能体的汇总写入表 `usage`（key = 根会话 id），宿主重启后历史仍可见。已结束且被卸载的子会话读不到时显示"未统计"，不报错。
- **费用**：`费用 = Σ tokens × 单价 / 1e6`，单价四项（输入、输出、缓存读、缓存写），每模型一条，币种符号默认 `¥`（可改）。单价缺失时费用显示 `—` 并提示填写。
- **缓存命中率**：`cacheRead / (cacheRead + 计费输入)`；`inputTokens` 是否已包含缓存读【待验证】，见 8.2。

### 3.5 RPC 增量

| method | 入参 | 返回 |
| --- | --- | --- |
| `pool/get`（扩展） | `{sessionId}` | `{ version, routes, assign, defaultTier, fork }` |
| `pool/set`（扩展） | `{sessionId, routes, assign?, defaultTier?, fork?}` | 同上；省略的策略字段保持原值 |
| `usage/get` | `{sessionId}` | `{ totals, children:[{ childId, name, activity, mode, model, tier, tokens, cost, durationMs, stopReason? }], priced: Boolean }` |
| `price/get` / `price/set` | `{}` / `{provider, model, input, output, cacheRead, cacheWrite}` | 价格表 |

P2/P3 再加：`child/interrupt`、`child/prompt`、`child/resume`（升一档继续）、`preset/*`、`settings/get|set`、`team/enable`。

### 3.6 面板结构（建议改成三个页签，避免 420px 弹层过长）

1. **模型池**：分配策略一行（`未点名的任务走 [轻量▾]`、`[按档位 | 轮询]`、`fork [跟随主模型 | 套用模型池]`）→ 可用模型（每个已勾选行：档位下拉 + 强度下拉）→ 提示（随策略变化，例如"没有模型在轻量档，未点名的任务将在全部已选模型间轮流"）。
2. **子智能体**：现有 `ChildRow` 增强（见 P2）。
3. **用量**：合计一行（tokens / 费用 / 缓存命中率）+ 每个子智能体一行 + 「单价」入口（按模型四个数字输入）。

触发按钮摘要建议带上默认档，例如 `子智能体 轻量 · 3 个模型`。

## 4. 分批任务与验收

每完成一项：跑第 5 节的测试，再在 `PLAN.md` 勾掉。

### P1 —— 补上三个缺口

- [x] **1.0 把测试收进仓库**：新建 `test/`，把 `/tmp/dshq/smoke.mjs` 改成 `test/smoke.mjs`（`node --test` 可跑），把 `/tmp/dshq/harness/`、`shot.sh` 收成 `test/harness/`（在 `package.json` 的 `scripts` 里加 `"test"`、`"ui:test"`；`test/` 不进 `files`）。`/tmp` 下的原件随时可能丢，先拷。
- [x] **1.1 数据模型 v2 + 分配算法**（`index.js`）：迁移、校验、3.2 的全部分支；钩子失败仍回退透传。
  - 验收（冒烟测试覆盖）：v1 记录迁移后行为不变；点名池内保留；只给 `model` 命中；未点名 + tier-first 在默认档内轮询；默认档为空退回全部；点名池外进默认档；fork + `inherit` 透传；fork + `pool` 套用；`pool/set` 省略策略字段不重置。
- [x] **1.2 提示上下文**（`index.js`）：3.3。
  - 验收：假 `systemPrompt` 断言——有池会话输出含各档模型与规则；无池返回 `""`；子会话（树成员）输出与根一致；目录里已消失的路由不出现。
  - 真机：见 5.3。
- [x] **1.3 面板：档位与策略**（`client.js`）：页签「模型池」、档位下拉、策略控件、触发按钮摘要、文案 zh/en。
  - 验收：离屏 harness 断言——勾选后出现档位下拉；切换策略后保存的 `pool/set` 载荷正确；未分档 + tier-first 的提示出现；窄屏不溢出。
- [x] **1.4 用量与费用**：3.4 + 3.5 的 `usage/get`、`price/*` + 页签「用量」。
  - 验收：冒烟测试用假会话事件（含 fork 继承事件）断言只计自己的事件、按模型分桶、单价缺失时 `cost === null`；`subagent/end` 后落盘；harness 断言合计行与每行数值。
- [x] **1.5 文档与版本**：`README.md`（新功能、默认值、已知限制）、`docs/DETAIL.md`、`locale/*.json` 的描述、`package.json` 版本 → `1.1.0`；重载插件。

### P2 —— 省钱与省心

- [x] **2.1 子智能体行增强**：显示模型/档位/tokens/费用/耗时/结束原因；操作：打开该会话（`appCtx.uiWorkspace.openSession`）、中断（`child/interrupt` → `ctx.subagents.interrupt(childId, {kind:'user'})`）、插话（`child/prompt` → `ctx.subagents.prompt({ childSessionId, delivery:'steer', content })`）。
- [x] **2.2 升一档继续**：先做一键（行内按钮：对已结束/`max-tokens` 的 continuable 子智能体 `selectModel` 到高一档，再 `prompt({ delivery:'queue', content:'继续' })`）；确认可用后再加自动模式（默认关，`subagent/end` 的 `stopReason === 'max-tokens'` 触发，最多升两次）。依赖 8.4。
- [x] **2.3 预算护栏**：会话预算（tokens 或金额）+ `mode`。`warn`：面板横幅 + 提示上下文追加一行"预算已用 X / Y"；`block`：钩子里超限时抛 `subagent-manager/budget-exhausted`，委派工具报错给主智能体（这是唯一有意让委派失败的路径）。
- [x] **2.4 方案切换**：内置三套策略预设（省钱＝默认档轻、均衡＝默认档中、质量＝默认档重）+ 用户把当前池配置命名保存 + 设为"新会话默认"（新会话首次读取池时套用）+ 删除已保存方案（选中后点「删除方案」，过滤后整表写回 `settings/set`）。依赖 8.5。
- [x] **2.5 一键开启团队**：未开团队时触发按钮不再只是消失，点一下经 `team/enable` 打开。依赖 8.6。

### P3 —— 进阶（做完 P1/P2 后与用户确认再做）

- [ ] 3.1 每档并发上限（钩子里按档位计数运行中的子智能体；超限时降档还是让委派等待，需先定）。
- [ ] 3.2 故障转移：`agent/request-error` 里对树内子智能体的 429/5xx 切到同档另一路由并返回 `{kind:'retry'}`，每子智能体限次。依赖 8.3。
- [ ] 3.3 关键词规则自动分档（按委派说明匹配，如"重构、排查根因"走重档），只作兜底。
- [ ] 3.4 档位绑定权限（轻档只读）与角色（档位 = 模型 + 预设 + 工具集；预设仅 spawn 类 provider 支持）。
- [ ] 3.5 导入/导出 JSON（池、档位、单价、方案）；事件驱动刷新替换轮询。

## 5. 验证方法

### 5.1 宿主冒烟测试（`test/smoke.mjs`）

现有脚本构造假 `ctx`（`logger`、`get('storage')` 的内存 kv、`effect`、`modelController.catalog`、`subagents.{rootOf,selectModel,startActivation}`、`connection.rpc.handle`）调 `apply(ctx)`，再经 RPC handler 设池/清池，断言 `startActivation` 收到的 `spec.agentOptions`。新增能力按同样方式补假服务：`subagents.getProvider`、`listDescendants`、`prompt`、`interrupt`；`sessions.get`（返回带 `ownEvents()` 的假会话）；`systemPrompt.context`；`ctx.inject`；`ctx.on`（收集监听器，测试里手动触发 `subagent/end`）。运行：`npm test`（即 `node --test test/smoke.mjs test/i18n.mjs`；Node 22 下不要用 `node --test test/`，它会把目录当模块报错，也会把 `test/harness/` 里的文件当测试）。

### 5.2 客户端离屏验收（`test/harness/`）

无头 Chrome + React 18 UMD + 假 `ctx` 渲染真实 `client.js`，输出 PNG 与 DOM 事实 JSON。做法见 rdk-docs 知识库 `docs/method/20261223-dsh-client-js-asar-css-react-18-umd-ctx-4c242e.md`。注意 harness 里是 `client.js` 的**拷贝**，改完要重新拷。每项 UI 改动都要亲自看截图：无重叠、无溢出、深浅色都可读。

### 5.3 真机验收（需用户配合点 GUI）

1. 重载插件后，在一个开了「智能体团队协作」的会话里设池；在任意会话给模型分档，切到另一个会话确认同一模型的档位保持一致、重启后仍在。
2. 用 `subagent` 工具派发：一个不点名的小任务、一个点名重档的任务、一个 `subagent_fork`。
3. 核对路由：调 `usage/get`，或读子会话的 `request/header`（`config.provider/model/reasoningEffort`）——未点名走默认档、点名的保留、fork 跟随主模型。
4. 看主智能体是否按档位点名（提示上下文生效的间接证据），用量页签数值与子会话事件一致。

## 6. 收尾清单（每批结束）

- [x] `node --test test/` 全绿；harness 截图已看。
- [x] `README.md`、`docs/DETAIL.md`、`locale/*.json`、`package.json` 版本已更新。
- [x] 插件已重载（plugin_manager set_plugin false→true，application=applied）；GUI URL `http://127.0.0.1:38455` 刷新后的界面目检待用户确认（离屏 harness 已核对）。
- [x] 本文件勾选与第 8 节结论已回写。

## 7. 约束与坑

- **不改 DSH 平台**（asar 只读）；一切在插件内完成。
- **委派不能因插件失败**：池逻辑任何异常回退透传（预算 `block` 是唯一的例外，且要给出清晰报错）。
- **不加构建步骤、不加依赖**；保持现有风格（2 空格、无分号、英文 JSDoc、`smp-` 前缀、只用 `--dsw-*` 令牌、`messages.zh/en` key 对齐）。
- **改客户端前先读**：`client.js` 的状态都在 `PoolButton`，乐观保存靠 `routesRef`/`confirmedRef`/`writeQueue`，新增字段要一起进这三处。
- `inject` 导出不要加 `systemPrompt`（冒烟测试断言它恰为 4 项），用 `ctx.inject([...])` 或 `ctx.get`。
- fork 子会话统计只算 `ownEvents()`。
- 内联 `-e` 脚本在 shell 里易碎：探针一律写成 `/tmp` 下的 `.cjs` 再跑。
- 旧会话迁移后仍是 `round-robin + fork:pool`，这是有意保留，不要"顺手"改成新默认。

## 8. 待验证清单 / 未决问题（验证后把结论写在这里）

1. **冷会话读取（结论：可读）**：`ctx.sessions.get(id)` 只对活跃会话可用；已卸载子会话用 `ctx.sessionQuery.readSession(id)` 读取 `{ events, inheritedEventCount }`，再 `events.slice(inheritedEventCount)` 取 own 事件（`index.js: readOwnEvents`）。同时 `subagent/end` 把摘要落盘到表 `usage` 作为兜底；`usage/get` 与 `child/resume` 先读事件、读不到再用归档。
2. **缓存 token 口径（结论：inputTokens 不含缓存）**：`TokenUsage.inputTokens` 只含未缓存输入（与 `TokenUsageProjection.uncachedInputTokens` 一致）；billed input = `inputTokens + cacheReadTokens + cacheWriteTokens`；`cacheHitRate = cacheReadTokens / billedInput`；费用四项分别 `× price / 1e6`。已写入 `index.js` 注释与 `docs/RPC.md` 第 3 节。
3. **出错后换模型重试（未验证，P3 前置）**：本次未实现 `agent/request-error` 分支。
4. **已结束子智能体能否换模型并继续（实现完成，真机未验证）**：`child/resume` 已实现（`selectModel` 成功后再 `prompt({ delivery: 'queue', content: '继续' })`），假宿主测试验证顺序与 `no-higher-tier`；DSH 对 inactive continuable 的 `CONTINUATION_UNAVAILABLE` 真实行为未在 GUI 验证。自动升档同样只经过假宿主测试。
5. **全局存储（结论：用普通表）**：`hasGlobal` 只是 KvUnitDescriptor 的能力声明；本插件未依赖它，全局设置存表 `settings` 的固定 key `global`（`currency` 默认 `¥`、`prices`、`presets`、`newSession`、`tiers`），重启后保留；模型分档自 2026-12-23 起也存于此（见第 10 节）。
6. **开启团队的宿主入口（实现完成，真机未验证）**：`team/enable` 用 `ctx.agents.get(sessionId)` 取 Agent（缺失报 `failed`），经 `ctx.subagents.rootOf(agent)` 取根后调 `agentTeams.setEnabled(root, true, signal)`。假宿主测试通过；真实点击未验证（跨桌面/会话作用域与权限）。
7. **提示是否真的改变主智能体行为（未验证）**：只能真机按 5.3 第 4 步观察；若主智能体滥用重档，收紧 3.3 文案（`buildPromptText`）。
8. **fork 的 provider 名（结论：不写死名字）**：用 `ctx.subagents.getProvider(spec.provider)?.inheritsParentContext` 判断（兼容 `provider.inheritsParentContext` 与按名索引两种形状）；无 `agentOptions` 也判断；`getProvider` 抛错/返回空按非 fork 处理，冒烟测试覆盖。

另记：2026-12-23 14:50 全量测试通过——`node --test test/smoke.mjs test/i18n.mjs` 47/47（宿主 46 + i18n 1）；`node test/ui.mjs` 593 项断言、36 张截图（无头 Chrome，含 360px 窄屏）。插件已重载（`plugin_manager set_plugin false→true`，`application: applied`）。

## 9. 修复：三档（轻量/均衡/重度）没有作用

2026-12-23 16:15 用户反馈「省钱、均衡、重度这三个档位似乎没有作用」。

**根因**：宿主 `ctx.storage` 的 KV `kv.open({ name: 'subagent-model-pool', ... })`（后改为 `subagent-manager` 后同样带连字符）被 dsh-storage-json 的 `validateDescriptor` 拒绝——`UNIT_NAME_RE = /^[a-z][a-z0-9_]*$/` 不允许连字符，抛 `StorageError('malformed-medium', "invalid unit name 'subagent-model-pool'")`。插件原先把这次失败 `logger.warn` 吞掉（`could not open pool storage: ...`）→ `unit` 永远为 null → 池只在内存里；重载/重启后 `pool/get` 读不到任何记录，所以档位、分配策略、用量全部失效（表现为「档位没作用」）。

**修复**：`index.js` 的 `UNIT_DESCRIPTOR.name` 改为 `subagent_model_pool`（新增 `UNIT_NAME` 常量 + 注释说明 UNIT_NAME_RE 约束）。旧的带连字符名字从未落盘（kv.open 之前就拒绝了），因此无需数据迁移。

**验证**：`npm test` 48/48（新增 `storage: the kv unit name matches the storage backend UNIT_NAME_RE` 断言 `opened[0].name` 匹配 `/^[a-z][a-z0-9_]*$/`）；README 已补 unit 名说明与测试数。需要在 GUI 里重载插件（`plugin_manager set_plugin false→true`）后确认 `~/.dsh/storages/subagent_model_pool` 出现。

## 10. 模型分档改为全局配置

2026-12-23 17:40 用户要求「模型的分档请存储为全局配置，而不是仅作用于当前会话」。

**实现**：
- **存储**：全局分档存 `settings.global.tiers`（`provider::model` → `light | medium | heavy`），默认 `{}`；`SETTINGS` 归一化只保留合法键值。会话记录、预设、`newSession` 只存 `StoredRoute`（`{ provider, model, reasoningEffort? }`，不含 `tier`）。
- **迁移**：`ready()` 读取 `settings` 后，按「会话记录 → `newSession` → 预设」顺序调用 `hoistRouteTiers` 把旧 route 的 `tier` 并入 `tiers`（同一模型先到先得），并回写；读取路径经 `withTiers` / `tierFor` 叠加全局档位后再交给分配、提示词、`child/resume`、`usage`。
- **写入**：`pool/set` 对 routes 中合法 `tier` 以覆盖语义写入 `tiers` 后剥离再存；`settings/set` 支持 `tiers` 整表替换，`presets`/`newSession` 内的 `tier` 先并入再剥离；`preset/save` 同样剥离 `tier`。
- **客户端**：档位下拉每次修改即调用 `settings/set { tiers: { ...当前全局, [key]: 值 } }`（清空则删除该键），不再写 `pool/set`；返回后用回执 `tiers` 更新本地。档位下拉新增 `title` 提示「档位为全局设置，对所有会话生效」（zh/en）。
- **测试**：`npm test` 50/50（smoke 49 + i18n 1），新增「档位跨会话生效且重启保留」「旧 route.tier 一次性迁移进全局设置」两项；`npm run ui:test` 620 断言、39 张截图通过。
- **文档**：`README.md`、`docs/DETAIL.md`、`docs/RPC.md` 已更新（`StoredRoute` vs `Route`、`settings.global.tiers` 字段与迁移顺序、测试计数）。
- **真机未验证**：重载插件后跨会话改档、重启保留，以及旧数据首次加载的迁移。

## 11. 档位/方案一键勾选全部模型

2026-12-24 10:14 用户反馈「档位切换别扭，符合直觉」：既然档位全局生效，打开新窗口启用子 Agent 或打开别的已启用子 Agent 的窗口时，点击档位快捷按钮应自动勾选该档位配置的所有模型；随后补充「不光是内置的省钱、均衡、质量三个方案，用户自定义保存的方案也要一样实现」。

**实现**（`client.js`）：
- **内置档位按钮**：点击 `.smp-presetBuiltin[data-tier]` 调用 `applyTier(tier)`：从目录中挑出 `settings.tiers[provider::model] === tier` 的全部可用模型生成 routes（已勾选的保留原 route / 思考强度，新勾选的用模型默认强度 `model.defaultEffort`），一次 `save()` 写 `pool/set`（`routes` + `assign: 'tier-first'` + `defaultTier: tier`）。目录未就绪时退回按全局 `tiers` 键解析。该档没有模型时保留原勾选，只切换默认档。按钮 `title`/`aria` 更新为「一键勾选{tier}档的全部模型，并设为默认档」。
- **自定义方案快捷按钮**：已保存方案渲染为 `.smp-presetQuick[data-preset-id]` 快捷按钮，点击即 `applyPresetById(id)` → `save(prev => normalizePolicy({ ...prev, ...preset.config }))`，自动勾选方案保存的全部模型并套用其策略字段；同时记住选中态供「删除方案 / 设为默认」使用。原下拉选择 + 「套用」流程保留。
- **i18n**：新增 `preset.quick.aria`，更新 `preset.builtin.aria`（zh/en）。

**测试**：
- `test/harness/harness.js`：新增 `presetQuick~<id>` 动作；facts 增加 `presets.quicks`；重叠检测加入 `.smp-presetQuicks button`。
- `test/ui.mjs`：内置测试更新为断言 `pool/set` 勾选了 medium 档模型（`deepseek::deepseek-v4`，`reasoningEffort: high`）且触发文案为「均衡 · 1 个模型」；新增 `preset-builtin-check`（先清空池再点 medium，验证新窗口首次点击即勾选该档模型）与 `preset-quick`（点 `p-quality` 快捷按钮，验证勾选模型、套用全部策略字段并更新选中态）；截图 41 张。
- `npm test` 50/50；`npm run ui:test` 666 断言通过。

**文档**：`README.md`、`docs/DETAIL.md`、`docs/RPC.md` 同步。

**真机未验证**：重载插件后在新窗口/其他会话点内置档位或自定义方案快捷按钮的 UI 表现。

## 12. 插件更名为「子智能体管理器」（dsh-subagent-manager）

2026-12-24 10:27 用户要求「将插件名称改为 dsh-subagent-manager，中文名为 子智能体管理器」。

**实现**：
- 包名改为无 scope 的 `dsh-subagent-manager`；`cordis.patch.yml` insert id/name 改为 `subagent-manager` / `dsh-subagent-manager`；入口导出 `name` 改为 `subagent-manager`；RPC 通道 `/subagent-manager`、错误码前缀 `subagent-manager/*`、提示上下文 `subagent:manager`、UI slot `subagent-manager`、日志前缀 `[subagent-manager]`。
- 中文名统一为「子智能体管理器」（locale 标题与描述、面板标题、README/文档）；英文名 `Subagent manager`。
- **数据兼容**：`ctx.storage` 的 KV unit 名沿用历史值 `subagent_model_pool`（`UNIT_NAME` 常量），确保改名后既有 sessions/settings/usage 仍可读；代码注释与 README 已说明原因。
- 清理已安装 profile 的旧包：先停用 `include:subagent-manager`，再用 `plugin_manager remove_bundle @local/dsh-subagent-model-pool` 移除旧依赖（`pnpm` 后仍残留的 `node_modules/@local/dsh-subagent-model-pool` 链接因不在 lockfile 中已手动删除），最后重新启用插件。profile 现仅保留 `dsh-subagent-manager`。

**测试**：`npm test` 50/50；`npm run ui:test` 666 断言、41 张截图通过。

**真机核对（2026-12-24 11:40，X11 截图）**：侧边栏行显示「子智能体」，设置页分区标题显示「子智能体管理器」；`~/.dsh/storages/subagent_model_pool.json` 中旧会话记录与全局档位仍在，数据延续正常。

## 13. 侧边栏与全局设置页

2026-12-24 11:00 用户要求「添加侧边栏和全局配置项，便于用户配置子智能体全局选项」。

**实现**（`client.js`）：
- 新增 `GlobalSettings` 组件承载全局设置，`embedded` 区分设置页区块（`.smp-gsPage--embedded`）与侧边栏独立面板（`.smp-gsPage--sidebar`）；四段 `data-section` 依次为 `tiers`、`default`、`presets`、`pricing`。
- 模型档位段按 provider 分组列出目录全部模型，逐模型下拉选择轻量 / 均衡 / 强力 / 不分档，改动即 `settings/set { tiers }`。
- 新会话默认段显示当前默认摘要（模型数 · 分配策略 · 默认档）与「按当前档位生成」模板按钮（该档没有模型时禁用），另可清除默认。
- 方案段可把当前默认策略命名保存为方案、把已保存方案设为默认、删除选中方案。
- 单价段按模型填写 input / output / cacheRead / cacheWrite（每百万 tokens），失焦即 `price/set`；货币失焦即 `settings/set { currency }`。
- 插槽注册顺序：`conversation.input.right` → `main`（key `subagent-manager`）→ `settings.section`（order 68）→ `sidebar.panellist`（order 35）；`main` 必须先于 `sidebar.panellist`，否则侧边栏行被拒。侧边栏图标为三节点 SVG（`.smp-sidebarIcon`）。
- 样式全部使用 `--dsw-*` 令牌，`smp-gs*` 系列覆盖分组 / 网格 / 方案 / 单价；560px 与 420px 两档响应式（价格 4→2 列、模型 1 列）。

**测试**（`test/harness/` + `test/ui.mjs`）：
- harness 新增 `surface` 参数（popover/main/settings）与 `.harnessShell` 外壳，新增 `g*` 动作（改档、模板、方案保存 / 设为默认 / 删除、清默认、货币、单价）与 `collectSurface()` 汇总。
- 新增 5 组场景：`settings-page`、`sidebar-global-flow`、`sidebar-preset-delete-clear`、`settings-en`、`sidebar-dark`，另有 `narrow-sidebar`、`narrow-settings-en-dark` 两组窄屏。
- `npm test` 50/50；`npm run ui:test` 718 断言、48 张截图通过。

**文档与版本**：`README.md`、`docs/RPC.md`（第 6 节 DOM 钩子）、`docs/DETAIL.md` 同步；版本 → 1.2.0。

**真机核对（2026-12-24 11:40–11:43，X11 截图 + xdotool）**：窗口 50855940；侧边栏入口在工作区列表下方，点击后主区切换为插件面板，档位映射 / 新会话默认 / 方案 / 单价四段均渲染；设置页分区列表出现「子智能体管理器」（4 个模型已勾选为重度），滚动后方案、默认策略与单价区块正常。未逐项点击写入后重启复核，持久化由 `tables.settings.global` 落盘与离屏 harness 断言覆盖。

## 14. README 开源化与 GitHub 发布

2026-12-24 11:56 用户要求「优化一下 README，使之美观大方，像一个成熟的开源项目，要有截图和图标。然后提交推送到 git@github.com:Luqijian/dsh-subagent-manager.git」。

**README**（183 行）：
- 居中头部：`icon.svg` 76×76 + 中文标题 + 一句话定位（模型分档 / 模型池 / 用量计费 / 预算治理）。
- 5 枚 shields.io 静态徽章：version 1.2.0、DSH `^0.3.0-rc.2`、MIT、host tests 50/50、UI assertions 718（不引入 CI 依赖）。
- 锚点目录行：功能 / 界面预览 / 安装启用 / RPC 契约 / 实现原理 / 开发与测试 / 已知限制。
- 界面预览为 2×3 `<table>`：`pool`、`children`、`usage`、`settings`、`dark`、`narrow`，每张 420 宽并配一行说明。
- 正文含安装启用（profile `cordis.patch.yml` + 重载）、13 个 RPC 方法表、实现原理（含 ASCII 数据流）、`npm test` / `npm run ui:test` 命令、文件清单、已知限制、MIT 许可。

**截图资产**：`convert test/harness/shots/<src>.png -trim +repage docs/screenshots/<dst>.png`，映射 `01-pool-default`→`pool`、`10-children-default`→`children`、`07-usage-prices-filled`→`usage`、`50-settings-zh`→`settings`、`41-children-dark`→`dark`、`narrow-pool`→`narrow`；均为 876×720（`narrow` 360×720），合计约 492 KB。harness 原始截图（3.5 MB、48 张）不入库。

**字体缺陷排查**：截图中 `·`（U+00B7）在 600 字重渲染为方框。`fc-match` 显示本机无 Segoe UI / PingFang SC，600 字重回退到缺该字形的粗体面；canvas ink 探针与 9 种分隔符 × 400/600 对照确认与插件样式无关。修复仅落在 harness：`test/harness/index.html` 的 `body` 规则前置 `'Noto Sans'`，缺该字体的机器自然回退。修复后 `ui:test` 复跑 48 张截图、718 断言通过。

**仓库**：`git init`（原目录非仓库）、分支 `master`→`main`、身份 `Qijian Lu <lqj2493886314@outlook.com>`；新增 `LICENSE`（MIT, Copyright (c) 2026 Qijian Lu）与 `.gitignore`（`node_modules/`、`package-lock.json`、`/test/harness/client.js`、`/test/harness/shots/`、`.DS_Store`、`Thumbs.db`、`*.log`）。首次提交 `7cf1d6e feat: 侧边栏与全局设置页 + README 开源化`（40 文件），`git remote add origin git@github.com:Luqijian/dsh-subagent-manager.git` 后 `git push -u origin main` 成功，`git ls-remote --heads origin` 与本地 HEAD 同为 `7cf1d6e`。

**回归**：`npm test` 50/50；`npm run ui:test` 718 断言、48 张截图；README 内 7 个图片引用逐一核对存在。

## 15. 上架 dsh-market（awesome-dsh-plugin PR）

2026-12-24 12:20 用户问「如何让这个插件上架 dsh-market」；12:53 补充「我刚安装了 gh cli，你帮我发布吧」。

**机制**：dsh-market（`dshmarket` 1.88.4）本身不收条目，它每晚同步精选仓库 `awesome-dsh-plugin/awesome-dsh-plugin` 的 `data/plugins/*.yml`（17144 个）。上架 = 向上游提一个只加单文件的 PR。

**仓库侧资产**：
- `assets/icon-180.png`（180×180、8 位、5652 B）：由 `rsvg-convert -w 180 -h 180 -o /tmp/icon_rsvg.png icon.svg` + `convert -depth 8 -strip` 生成。
- `screenshots.json`：`pool`、`children`、`usage`、`settings`、`dark` 五张相对路径。
- 两者随 `b5e46bd` 推送；raw 地址 200，本地与 raw md5 一致。

**图标坑**：`convert -background none icon.svg`（ImageMagick 内置 SVG 渲染器）忽略 `<g fill="#fff">` 继承，给三个白色节点加了黑描边（64×64 下 286 个暗像素）。显式写 `stroke="none"` 或用 `rsvg-convert` 都能消除；最终改用后者，判定标准为「alpha>40 且 rgb 和 <180 的像素数 = 0」，现为 0（`c93e4fc`）。

**提交**：`gh repo fork awesome-dsh-plugin/awesome-dsh-plugin --clone=false` → `/tmp/awesome-dsh-plugin` 稀疏克隆（`--depth 1 --filter=blob:none --sparse`，`sparse-checkout set data/plugins`，`.git` 18 M）→ 分支 `add-dsh-subagent-manager` → 新增 `data/plugins/Luqijian__dsh-subagent-manager.yml`（`category: model`，en/zh 描述加引号，icon 指 raw main 的 `assets/icon-180.png`）→ 推送 → PR [#26052](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/26052)。

**检查**：
- `check`（PR Check）2 分 39 秒通过。
- `Submission gate` 失败，唯一原因「repository is 0.8 days old (needs 1)」——门禁按 UTC 创建时间（2026-12-23T09:35:07Z）算天，年龄线 2026-12-24T09:35Z（北京 17:35）已过；但失败结论不会到点自动重算，见下「门禁重跑机制」。官方说明明确「无需重提交、推送或 close/reopen」。
- 结论全文在 `gh api repos/awesome-dsh-plugin/awesome-dsh-plugin/check-runs/<id> -q '.output.summary'`，`annotations` 为空。
- **最终结果（2026-12-25 09:25 北京时间）：两条 check 全绿。** 推送空提交 `1b9b9afb` 后新 `check` 2 分 28 秒 pass（run 51700892704 / job 159821758545），`pr-gate.yml` 随即重跑，`Submission gate` pass（check-run 159823704072，`completed_at 2026-12-25T01:25:17Z`），summary 原文「All 1 submitted entry passes: `dsh.bundle` declared, repo old enough, enough commits.」。PR 现为 `mergeStateStatus: CLEAN` / `mergeable: MERGEABLE` / `state: OPEN` / 无标签 / `reviewDecision` 空 —— 只剩维护者人工合并，我不自行 merge。

**门禁重跑机制（2026-12-24 17:45 查清，纠正此前「到点自动转绿」的判断）**：

- `Submission gate` 由 `.github/workflows/pr-gate.yml` 以 `workflow_run`（'PR check' completed）触发，跑 `scripts/check-submission.mjs`；`check-submission.mjs` 关键行：`const MIN_AGE_DAYS = 1`、`const ageDays = (Date.now() - new Date(meta.body.created_at).getTime()) / 86400000`，仅当 `ageDays < MIN_AGE_DAYS` 才追加该条 problem。commit 数下限已于 2026-09-03 移除（原 `MIN_COMMITS = 10` 取消）。
- 重扫由 `regate.yml`（Re-check gated submissions，cron `19 */6 * * *`，`MAX_RERUNS` 20）负责。其 `aged` 规则原文：`gate?.conclusion === 'failure' && /days old|commit\(s\)/.test(gate.output?.summary ?? '') && (!ranAt || Date.now() - ranAt >= 24 * 3600 * 1000)` —— **以失败结论的 `completed_at` 起算 24 h 冷却**，到龄不触发，冷却满且关键词命中才用 `actions.reRunWorkflow` 重放 PR check。
- 本轮失败结论 `completed_at = 2026-12-24T05:01:57Z` → 最早可重跑 `2026-12-25T05:01:57Z`（北京 13:01）；下一次 cron 是 `06:19Z`（北京 14:19），届时仓库已 2 天，必然通过。
- 我的权限：`gh api repos/awesome-dsh-plugin/awesome-dsh-plugin -q '.permissions'` = `{admin:false, maintain:false, pull:true, push:false, triage:false}`，`gh run rerun 51513417282` 报 `run 51513417282 cannot be rerun; Must have admin rights to Repository.` → 无法手动重跑，也无法自行 merge。
- 12-24 17:45 当时的处置：按 `contributing.md:230`「You do not need to push an empty commit to re-trigger anything.」不推送、不 close/reopen；定时任务 `schedule-59c868b4-cb8e-43d7-8a95-37b402cd1920` 于 17:40 复查（PR 仍 OPEN / MERGEABLE / UNSTABLE）。
- **12-25 09:20 改推空提交 `1b9b9afb`，立刻生效**：`pull_request` 事件重新触发 `check`，`check` 完成又经 `workflow_run` 带动 `pr-gate.yml`，新门禁在仓库 1.97 天时判定 pass。所以两条路都通——等 `regate.yml` 冷却满（北京 13:01 之后首个 cron 14:19）会自动重跑，推空提交则是马上拿到新结论；`contributing.md` 那句是「你不必推」，不是「推了没用」。
- 推空提交的代价：只多一条无改动的 commit（未 force-push、未 close/reopen），会写进 PR 历史。若分支已与 `main` 冲突（`gate` 列显示 `—`），推提交无效，只能等维护者 rebase。

**最终状态（2026-12-27 19:25 北京时间核验）**：PR [#26052](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/26052) 已于 2026-12-25T16:29:18Z 被维护者合并（merge_commit `ba7ccdd`）。线上 registry `awesome-dsh-plugin.com/plugins.json`（updated 2026-12-26，共 17665 条）在 `plugins[5714]` 收录 `dsh-subagent-manager`：`npm` 名一致、install 命令 `dsh plugin --profile web add dsh-subagent-manager`、图标与 5 张截图均指向 raw main；详情页 `awesome-dsh-plugin.com/p/Luqijian/dsh-subagent-manager/` HTTP 200。registry 条目不锁版本（安装时取 npm latest），1.3.0 发布后无需再改 yml。

**方法沉淀**：rdk-docs `docs/method/20261224-dsh-market-awesome-dsh-plugin-yaml-pr-su-33fea5.md`。

## 附：参考资料

- rdk-docs 知识库（`search_knowledge` 可搜）：
  - `docs/knowledge/20261223-dsh-0-3-0-rc-2-systemprompt-context-assi-f4e45f.md`——本计划第 2 节的来源与命令。
  - `docs/method/20261223-dsh-ctx-subagents-startactivation-connec-3e0a95.md`——v1 插件的实现方法（包装 `startActivation` + RPC）。
  - `docs/method/20261223-dsh-client-js-asar-css-react-18-umd-ctx-4c242e.md`——离屏验收 harness。
- Mnemon Documents（`mnemon_document_search` 搜"子智能体管理器"）：v1 实现交接、离屏验收记录。
- DSH 开发文档：`dsh-doc` skill（`/opt/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-agent-preset/skills/dsh-doc/references/`，重点 `host-plugin.md`、`ui-plugin.md`、`verification.md`）。
- 临时产物（可能丢失，P1 1.0 收进仓库）：`/tmp/dshq/smoke.mjs`、`/tmp/dshq/harness/`、`/tmp/dshq/shot.sh`、`/tmp/dshq/vendor/`（React 18 UMD）、`/tmp/dshq/theme/`、`/tmp/dshq/shots/`。
