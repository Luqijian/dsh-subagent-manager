# 插件 RPC 契约（v2 / 插件 1.3.0）

宿主侧 `index.js` 在 `ctx.inject(['connection', 'webServer'], …)` 作用域内注册 `connection.rpc.handle('/subagent-manager', handler)`（DSH ≥ 0.3.0-rc.5：RPC 通道仅在 `webServer` 处于作用域内时可解析，旧版宿主同样成立）暴露以下方法；浏览器侧 `client.js` 经 `connection.rpc.call('/subagent-manager', method, payload, signal)` 调用。
信封统一为 `{ ok: true, value }` 或 `{ ok: false, error: { code, message, details } }`；只有 `peer.principal.kind === 'owner'` 可调用，其余一律返回 `forbidden`。

## 1. 数据结构

```js
StoredRoute = { provider, model, reasoningEffort? }       // 会话/方案/新会话默认里只存这些字段
Route  = StoredRoute & { tier? }                          // RPC 视图与入参可带 tier（全局分档的投影）；省略 = 未分档
Policy = {
  routes: Route[],
  assign: 'tier-first' | 'round-robin',   // 未点名路由时的默认分配
  defaultTier: 'light' | 'medium' | 'heavy',
  fork: 'inherit' | 'pool',               // fork（继承上下文的 provider）是否套用模型池
  budget: { tokens?: number, money?: number, mode: 'warn' | 'block' } | null,
  autoUpgrade: 'off' | 'resume',          // max-tokens 后是否自动升一档继续
  version: 2,
}
TokenSummary = { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens, totalTokens, requests }
```

- 会话记录存表 `sessions`，key = 根会话 id，值 = `Policy`（其中 `routes` 为 `StoredRoute[]`，不含 `tier`）。`pool/get` / `pool/set` 返回的 `routes` 会按全局分档 `settings.global.tiers` 叠加 `tier` 字段。无记录时 `pool/get` 返回新默认：`{ routes: [], assign: 'tier-first', defaultTier: 'light', fork: 'inherit', budget: null, autoUpgrade: 'off', version: 2 }`；若全局设置了「新会话默认」（`settings.newSession`）则返回该配置（routes 同样经过目录校验与策略归一，并叠加全局档位）。
- v1 记录（纯 `Route[]` 数组）读取时迁移为 `{ version: 2, routes, assign: 'round-robin', defaultTier: 'light', fork: 'pool', budget: null, autoUpgrade: 'off' }`（有意保持 v1 行为）；写回后落盘为 v2 对象。
- 全局设置存表 `settings`，key `global`：`{ currency, prices, presets, newSession, tiers }`，默认 `currency: '¥'`、`tiers: {}`。
  - `prices`: `{ ["provider::model"]: { input, output, cacheRead, cacheWrite } }`，单位：每百万 tokens，数字 ≥ 0（字段可缺，缺省按 0）。
  - `presets`: `[{ id, name, config: PolicyWithoutVersion }]`（用户命名保存的方案；`id` 由客户端生成，宿主只校验结构）。
  - `newSession`: `PolicyWithoutVersion | null`；`null` 表示清除。
  - `tiers`: `{ ["provider::model"]: 'light' | 'medium' | 'heavy' }`，全局模型分档；键必须是 `provider::model`，值非法或空字符串的条目会被忽略。旧数据里携带的 `route.tier` 在首次加载时按「会话记录 → `newSession` → 预设」顺序合并进 `tiers`（同一模型先到先得，`pool/set` 显式传入的 `tier` 则覆盖）并从存储的 route 中剥离。
- 用量归档存表 `usage`，key = 根会话 id，值 `{ children: { [childId]: entry } }`，`entry = { name?, model, routes: { [routeKey]: bucket }, firstAt, lastAt, durationMs, stopReason, continuable, parentRootId }`；`bucket = { provider, model, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens, requests }`（无 `tokens` 顶层字段）。`routeKey = provider + '\0' + model`。
- 模型目录没有价格字段，价格全部由用户自填。

## 2. 方法

| method | 入参 | 返回 `value` |
| --- | --- | --- |
| `pool/get` | `{ sessionId }` | `Policy` |
| `pool/set` | `{ sessionId, routes?, assign?, defaultTier?, fork?, budget?, autoUpgrade? }` | `Policy`（见下方语义） |
| `catalog` | `{}` | `ctx.modelController.catalog()` 原样：`{ routableProviders: string[], groups: [{ id, name, models: [{ id, name, reasoning: { efforts: [{ id }], defaultEffort } }] }] }` |
| `child/select` | `{ childId, provider, model, reasoningEffort? }` | `{ selected }` |
| `usage/get` | `{ sessionId }` | `Usage`（见下） |
| `price/get` | `{}` | `{ prices, currency }` |
| `price/set` | `{ provider, model, input, output, cacheRead, cacheWrite }` | `{ prices, currency }`；四项全空（`null`/`''`/省略）= 删除该模型价格 |
| `settings/get` | `{}` | `{ currency, prices, presets, newSession, tiers }` |
| `settings/set` | `{ currency?, presets?, newSession?, tiers? }` | 同 `settings/get`（只覆盖传入的字段；`newSession: null` 清除；`tiers` 整表替换，`{}` 清空全部分档；传入的 `presets` / `newSession` 中 route 的 `tier` 会先并入 `tiers` 再剥离） |
| `child/interrupt` | `{ childId }` | `{ interrupted: true }`（`ctx.subagents.interrupt(childId, { kind: 'user' })`） |
| `child/prompt` | `{ childId, content, delivery? }` | `{ prompted: true }`（`ctx.subagents.prompt({ requestId, childSessionId, delivery, content: [{ type: 'text', text }] }, signal)`；`delivery` 仅接受 `'queue'`，其余按 `'steer'`） |
| `child/resume` | `{ sessionId, childId }` | `{ upgraded: true, tier, fromTier, selection }`（升一档 `selectModel` + 队列「继续」；无更高档报 `no-higher-tier`） |
| `team/enable` | `{ sessionId }` | `{ enabled: true }`（`agents.get(sessionId)` → `ctx.subagents.rootOf` → `agentTeams.setEnabled(root, true, signal)`；会话不在宿主中报 `failed`） |

### `pool/set` 语义（按实际实现）

1. 先把 `assign` / `defaultTier` / `fork` / `autoUpgrade` / `budget` 中**合法**的字段应用到候选策略（`budget: null` 为合法：清除预算；`budget.tokens` / `budget.money` 必须是非负有限数，全空即 `null`）。记是否有合法策略字段为 `applied`。
2. 无记录且 `routes` 省略且未 `applied` → 不落盘，返回当前有效值（新默认/新会话默认）。
3. `routes` 给出且校验后为空数组：
   - 未 `applied`：若已有记录则删除记录并返回有效默认；无记录返回当前有效值（即保留“新会话默认”）；
   - 已 `applied`：保存 `routes: []` + 该策略（用于“清空池但保留策略/预算”）。
4. `routes` 给出且非空：校验每条路由（provider+model 在目录中且 `routable`；`reasoningEffort` 必须被该模型支持，否则丢弃；`tier` 合法时写入全局 `settings.global.tiers` 并覆盖旧值，非法则丢弃），写入时去掉 `tier` 并按 `version: 2` 持久化。
5. `routes` 省略且 `applied`：只更新策略字段，保留原路由；`routes` 省略且未 `applied`：不改动，返回当前有效值。

### `child/select`

- 校验 provider+model 在目录中存在且 `routable`；`reasoningEffort` 仅当该模型 `efforts` 支持时附带；调用 `ctx.subagents.selectModel(childId, selection, { kind: 'user' }, signal)`，返回其记录（或 selection）。`selectModel` 抛错时信封为 `failed`（由客户端按行显示）。

### `child/resume`

- 读取该子会话最后一个模型（`ownEvents` / 冷读 `sessionQuery.readSession` 的 `lastModel`，否则归档 `model`）；该模型在全局 `tiers` 中的档位作为当前档（未分档按 `light` 计）；选池内**最低的更高档**（该档内按目录与路由顺序取第一条）；无更高档 → `no-higher-tier` 且不调用任何写操作；成功则 `selectModel` 后 `prompt({ delivery: 'queue', content: '继续' })`。
- 返回 `selection` 为 `selectModel` 的返回值（缺失时回退所设 selection）。

### `team/enable`

- 需要 `agents.get(sessionId)` 返回 Agent（不存在报 `failed`）；`setEnabled` 的对象取 `ctx.subagents.rootOf(agent) ?? agent`；`agentTeams.setEnabled(root, true, signal)` 成功后返回 `{ enabled: true }`。

## 3. `Usage`

```js
{
  totals: { ...TokenSummary, cost: number | null, cacheHitRate: number | null },  // 根 + 全部子会话
  children: [{
    childId, name, activity: 'running' | 'inactive', mode: string | null,
    model: { provider, model } | null,      // 最后一个带 usage 的模型（否则归档 model）
    tier: 'light' | 'medium' | 'heavy' | null,
    tokens: TokenSummary,
    cost: number | null,                    // 任一使用过的路由缺单价 → null
    durationMs: number | null,              // 最后事件时间 − 最早事件时间（否则归档 durationMs）
    stopReason: string | null,              // 见下
    continuable: boolean,                   // entry.mode === 'continuable' 或归档 continuable
    canUpgrade: boolean,                    // 池内存在更高档的模型（未分档按 light 计）
  }],
  priced: boolean,                          // totals.cost !== null
  currency: string,
}
```

- 用量只统计各子会话自己的 `assistant/message` 事件（`sessions.get(id).ownEvents()`；冷会话用 `sessionQuery.readSession(id)` 并跳过 `inheritedEventCount` 之前的继承事件；fork 继承的事件不计）。根会话用量计入 `totals`。
- 事件里 `assistant/message` 的 `data.message.source` 为 `{ kind: 'model', provider, model }` 且带 `data.usage` 时按 `provider\0model` 分桶累加 `inputTokens/outputTokens/cacheReadTokens/cacheWriteTokens/reasoningTokens` 并 `requests += 1`；`turn/end` 的 `data.reason.kind` 作为 `stopReason`；`model/selection` 更新 `lastModel`。
- 子行 `tier` 由该行 `model` 在**全局分档 `settings.global.tiers`** 中匹配得到（改档后全会话同步变化；未分档为 `null`）；`cost` 按该行各路由分桶计算。
- **计费口径**：`TokenUsage.inputTokens` 只含未缓存输入（dsh-llm 的 `TokenUsage` 与投影里的 `uncachedInputTokens` 相互印证），故
  - billed input = `inputTokens + cacheReadTokens + cacheWriteTokens`
  - `cacheHitRate = cacheReadTokens / billedInput`（billed input 为 0 时为 `null`）
  - `cost = (input × price.input + output × price.output + cacheRead × price.cacheRead + cacheWrite × price.cacheWrite) / 1e6`；零用量路由不要求单价；任一有用量路由缺单价 → `cost = null`、`priced = false`
  - `TokenSummary.totalTokens = input + output + cacheRead + cacheWrite`
- 子智能体在 `subagent/end` 时落盘摘要到表 `usage`；之后即使会话已卸载也能从归档读取（`usage/get` 与 `syncPolicy` 之外的统计路径）。归档与实时事件同时存在时以实时事件为准（不叠加）。
- 自动升档：`subagent/end` 的 `stopReason === 'max-tokens'` 且 `policy.autoUpgrade === 'resume'` 时调用 `child/resume` 同一实现，每 child 最多 2 次（内存计数，重启后清零）。
- `stopReason` 直接取 `info.stopReason`（`subagent/end`），否则取最后一条 `turn/end` 的 `reason.kind` 原值（如 `completed`、`aborted`、`blocked`、`error`、`max-tokens`、`interrupted`、`forked`），宿主不做二次映射；客户端只对 `max-tokens` 显示可升档徽标。

## 4. 错误码

- `subagent-manager/forbidden`：非 owner。
- `subagent-manager/unknown-method`：未知 method。
- `subagent-manager/failed`：一般失败（message 可直接显示）。
- `subagent-manager/budget-exhausted`：仅预算 `block` 模式下委派钩子抛出，委派工具报错给主智能体；钩子对该错误**不**回退透传。
- `subagent-manager/no-higher-tier`：`child/resume` 时池内没有更高档模型（自动升档路径视为正常结束，不写日志）。

## 5. 委派钩子与提示上下文

- `startActivation` 包装（`ctx.effect` 管理）：每次委派解析根会话（`subagents.rootOf(parent)`，失败则回退为原样透传）；`fork` 判定用 `ctx.subagents.getProvider(spec.provider)?.inheritsParentContext`（兼容两种返回形状），无 `agentOptions` 同样按非 fork 处理；`getProvider` 抛错/返回空按非 fork 处理。
- 预算 `block`：在选路之前用当前根会话用量（根 + 子，同步汇总）比较 `tokens`（`totalTokens >= tokens`）与 `money`（`cost !== null && cost >= money`）；达到上限抛 `budget-exhausted`。钩子其他任何异常回退为原样 `spec`（不阻止委派）。
- 分配算法：
  - 点名识别：provider+model 都命中池内一条 → 显式；只给 model 且池内同 id 恰好一条 → 显式；只给 provider 且该 provider 在池内恰好一条 → 显式；否则未点名。未点名时 `tier-first` 只在 `defaultTier` 内轮询（该档为空则退回全部可路由路由轮询），`round-robin` 在全部可路由路由间轮询。
  - 显式命中：请求的 `reasoningEffort` 仅当目标模型目录支持（或目录缺失）时保留，否则用路由自带；路由的 `tier`（来自全局分档的投影）用于计数。显式点名**池外**模型会被改写为池内路由，且不带入原请求的 effort。
  - `fork`：`fork === 'pool'` 或 provider 非 fork 时套池；`fork === 'inherit'` 且 provider 为 fork 时透传原 spec（不消耗轮询计数）。
- `systemPrompt.context`：注册名 `subagent:manager`，`interpolate: false`，`order` 为数字（在 `subagentCatalog` 之后）；`context.agent` 缺失、团队未开启、无池（过滤掉目录中不存在的路由后为空）时返回 `''`，否则返回英文文案：
  - 第一行 `Subagent manager (set by the user for this session):`
  - 每档 `- <tier>: <model> [provider <provider>], effort <effort> — <描述>`（无 effort 省略 effort 段；未分档列 `- unassigned: ...`）
  - `tier-first` 且默认档非空：`Tasks you do not route explicitly go to the "<defaultTier>" tier. …`；默认档为空：`… are spread across all pool models in turn because no model is assigned to the "<defaultTier>" tier. …`；`round-robin`：`Tasks you do not route explicitly are spread across the pool in turn. …`
  - 预算 `warn` 且有上限时追加：`Budget: used <n> of <tokens> tokens; <spent> of <money> <currency>. Keep the work inside the budget; when it is exhausted new subagents may be refused.`（`spent` 为 `cost.toFixed(4)`，无价时 `n/a`）
  - 该文本注入给**所有**配置了池的会话（含子会话，按根策略）。

## 6. 客户端 DOM 钩子（离屏 harness 与 `test/ui.mjs` 依赖）

- 触发 `.smp-root` / `.smp-trigger`、`.smp-triggerValue`（已开团队时显示摘要，如 `子智能体 轻量 · 3 个模型`）；面板 `.smp-panel`。
- 页签 `.smp-tab[data-tab="pool"|"children"|"usage"]`、当前 `aria-selected="true"`；页签面板 `.smp-tabPanel[data-tab="..."]`。
- 模型行 `.smp-row`（已选 `data-checked="true"`）、档位下拉 `.smp-tier`、强度下拉 `.smp-effort`、勾选框 `.smp-check`。
- 策略控件：`.smp-policyDefault`、`.smp-assign[data-value]`、`.smp-fork[data-value]`、`.smp-autoUpgrade[data-value]`；清空池 `.smp-headerClear`。
- 子智能体行 `.smp-child[data-child-id]`；操作 `.smp-childOpen` / `.smp-childInterrupt` / `.smp-childResume` / `.smp-childPrompt` / `.smp-childPromptInput` / `.smp-childPromptSend`；行内模型/强度下拉 `.smp-childModel` / `.smp-childEffort`。
- 用量页签 `.smp-usageTotals`、`.smp-usageRow`、`.smp-priceRow`、`.smp-priceInput[data-field="input|output|cacheRead|cacheWrite"]`、`.smp-currency`。
- 预算 `.smp-banner[data-tone="warn|error"]`、`.smp-budgetMode`、`.smp-budgetTokens`、`.smp-budgetMoney`。
- 方案 `.smp-presetBuiltin[data-tier]`（勾选该档全部模型并写 `pool/set`）、`.smp-presetQuick[data-preset-id]`（一键套用已保存方案）、`.smp-presetSelect`、`.smp-presetApply`、`.smp-presetDelete`、`.smp-presetSave`、`.smp-presetName`、`.smp-presetDefault`、`.smp-presetDefaultClear`。
- 团队未开启时 `.smp-enableTeam`（点击触发按钮可直接成功开启；失败时触发按钮进入读取失败态，面板内 `smp-enableTeam` 重试）。
- 侧边栏与设置页（同一个 `GlobalSettings` 组件，`embedded` 区分独立面板与设置区块）：
  - 插槽注册：`conversation.input.right`（`id: subagent-manager`）、`main`（`key: subagent-manager`）、`settings.section`（`id: subagent-manager`, order 68）、`sidebar.panellist`（`id: subagent-manager`, order 35）；`main` 必须先于 `sidebar.panellist` 注册，否则侧边栏行被拒。
  - 根容器 `.smp-gsPage`，嵌入设置页时追加 `.smp-gsPage--embedded`；标题 `.smp-gsTitle`、描述 `.smp-gsDesc`、刷新 `.smp-gsRefresh`、通知 `.smp-gsNotice`。
  - 段落 `.smp-gsSection`（顺序 `tiers, default, presets, pricing`）。
  - 模型行 `.smp-gsModel[data-key]`、档位下拉 `.smp-gsTier`（空值 = 不分档，修改即 `settings/set { tiers }`）。
  - 新会话默认摘要 `.smp-gsDefaultSummary[data-has-default]`、模板按钮 `.smp-gsTemplateButton[data-tier]`、清除默认 `.smp-gsClearDefault`。
  - 方案 `.smp-gsPresetQuick[data-preset-id]`（设为默认）、`.smp-gsPresetSelect`、`.smp-gsPresetDefault`、`.smp-gsPresetDelete`、`.smp-gsPresetName`、`.smp-gsPresetSave`。
  - 单价 `.smp-gsPriceRow[data-key]`、`.smp-gsPriceInput[data-field="input|output|cacheRead|cacheWrite"]`（失焦即 `price/set`）、`.smp-gsCurrency`（失焦即 `settings/set { currency }`）。
- 文案 `messages.zh/en` key 必须一一对齐（`node test/i18n.mjs` 校验）。

## 7. 验证

- 宿主：`npm test`（`test/smoke.mjs` 49 项 + `test/i18n.mjs` 1 项）。
- UI：`npm run ui:test`（`test/ui.mjs`，无头 Chrome；718 项断言，输出 48 张 PNG 到 `test/harness/shots/`；360px 窄屏用 CDP 模拟）。
- 本契约与实现的差异以 `index.js` 为准，改动时同步更新本文件与 `README.md`。
