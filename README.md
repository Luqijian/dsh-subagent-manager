<div align="center">

<img src="icon.svg" width="76" height="76" alt="子智能体管理器">

# 子智能体管理器

**dsh-subagent-manager** — 为 DeepSeek Harness（DSH）的子智能体提供模型分档、模型池、用量计费与预算治理。

[![version](https://img.shields.io/npm/v/dsh-subagent-manager?style=flat-square)](package.json)
[![engine](https://img.shields.io/badge/DSH-0.3.0--rc.2%2B%20%C2%B7%200.4.x-5b6ee1?style=flat-square)](package.json)
[![license](https://img.shields.io/badge/license-MIT-2ea44f?style=flat-square)](LICENSE)
[![host tests](https://img.shields.io/badge/host%20tests-51%2F51-2ea44f?style=flat-square)](#开发与测试)
[![ui assertions](https://img.shields.io/badge/UI%20assertions-718-2ea44f?style=flat-square)](#开发与测试)

[功能](#功能) · [界面](#界面预览) · [安装](#安装--启用) · [RPC](#rpc-契约) · [实现原理](#实现原理) · [开发与测试](#开发与测试) · [已知限制](#已知限制)

</div>

---

主智能体在对话输入区的模型选择器旁多出一个「子智能体」按钮（团队协作尚未开启时也可点击开启），用来管理**当前会话**子智能体的模型池、用量和预算；侧边栏与设置页则提供**全局**的模型分档、新会话默认策略、方案与单价配置。

- **模型池**：勾选可用模型、指定思考强度，按「档位优先」或「轮流」分配委派任务。
- **全局分档**：轻量 / 均衡 / 强力三档，一次配置对所有会话、方案与新会话默认生效。
- **用量与费用**：逐子会话统计 tokens、缓存命中率、耗时，按自填单价折算金额。
- **预算**：tokens / 金额上限，`warn` 只提示，`block` 直接拦住越界的委派。
- **方案**：把常用池配置命名保存、一键勾选、设为新会话默认，或删除。
- **自动升档**：子智能体因 `max-tokens` 结束时可自动升一档继续（每会话最多 2 次）。

## 界面预览

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/pool.png" width="420" alt="模型池"><br><sub><b>模型池</b> — 勾选模型、按档位轮询、预算与方案</sub></td>
    <td align="center"><img src="docs/screenshots/children.png" width="420" alt="子智能体"><br><sub><b>子智能体</b> — 模型、tokens、费用、耗时与逐项操作</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/usage.png" width="420" alt="用量"><br><sub><b>用量</b> — 合计与逐子行 tokens、缓存命中、费用</sub></td>
    <td align="center"><img src="docs/screenshots/settings.png" width="420" alt="全局设置"><br><sub><b>全局设置</b> — 分档、新会话默认、方案与单价</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/dark.png" width="420" alt="暗色主题"><br><sub><b>暗色主题</b> — 全部使用 <code>--dsw-*</code> 主题令牌</sub></td>
    <td align="center"><img src="docs/screenshots/narrow.png" width="240" alt="窄屏 360px"><br><sub><b>窄屏</b> — 360px 宽度下不溢出、不重叠</sub></td>
  </tr>
</table>

## 功能

### 模型池（输入区页签 1）

- 勾选若干模型作为子智能体的可用池，为每个模型选择思考强度。
- 模型的分档（轻量 / 均衡 / 强力，或未分档）是**全局配置**，保存在 `settings.global.tiers`（`provider::model` → 档位），对所有会话、方案与新会话默认生效；会话记录只保存池内模型与策略，不再保存档位。旧版本存在会话或方案里的档位在首次加载时合并进全局配置并自动剥离。
- 未点名的委派按策略分配：
  - `tier-first`（默认）：只在默认档内轮询；默认档没有模型时退回全部已选模型轮流；
  - `round-robin`：在全部已选模型间轮流。
- 主智能体显式点名池内模型时尊重其选择（请求的思考强度仅在目标模型支持时保留）；点名池外模型会被改写为池内模型。
- `fork`（继承上下文的 `subagent_fork`）默认 `inherit`（跟随主模型，不消耗轮询计数），可改为 `pool`（同样套用模型池）。
- 通过 `systemPrompt.context`（注册名 `subagent:manager`，`interpolate: false`）把分档说明注入主智能体提示，让它按档位点名；仅当团队协作开启且池非空时注入。
- 池内模型与策略按根会话保存并持久化；v1 记录（纯路由数组）首次读取迁移为 `round-robin + fork:pool` 以保留旧行为。
- 池内模型若从模型目录中消失，委派自动退回默认行为，不会失败。

### 子智能体（页签 2）

- 列出当前根会话的子智能体：模型、档位、tokens、费用、耗时、结束原因、是否可继续。
- 操作：打开该会话（`appCtx.uiWorkspace.openSession`）、中断（`child/interrupt`）、插话（`child/prompt`，默认 `steer`）、逐个切换模型与思考强度（`child/select`，不打断运行中的任务）。
- 升一档继续（`child/resume`）：对可继续的子智能体切到池内更高一档并排队「继续」；池内没有更高档时报 `no-higher-tier`。
- 自动升档（`autoUpgrade`，默认关）：子智能体以 `max-tokens` 结束时自动升一档继续，每个子会话最多 2 次。

### 用量（页签 3）

- 合计与逐子行的 tokens（input / output / cacheRead / cacheWrite / reasoning / requests）、费用、缓存命中率、耗时。
- 只统计各子会话自己的 `assistant/message`（`ownEvents()`；fork 继承的事件不计）；根会话用量计入合计。
- 费用 = 各项 tokens × 用户填写的单价（每百万 tokens）/ 1e6；任何用过的路由缺单价时 `cost` 为 `null`（界面显示 `—` 并提示补单价）。模型目录不含价格，全部由用户填写。
- 子智能体结束时把摘要落盘到表 `usage`，已卸载 / 冷会话仍可读取历史。

### 预算与方案

- 会话预算可设 tokens 上限、金额上限或两者，模式 `warn` / `block`（两者都未设上限时不生效）。
  - `warn`：面板横幅 + 提示上下文追加 `Budget: used …` 一行；不阻止委派。
  - `block`：当前用量（根 + 子）达到上限时，委派钩子抛出 `subagent-manager/budget-exhausted`，委派工具报错给主智能体。这是唯一有意让委派失败的路径。
- 内置三套档位方案：省钱（轻量）、均衡（中）、质量（重度）。点击内置按钮会自动勾选**全局分档中该档位的全部可用模型**（原先已勾选的保留其思考强度，新勾选的取模型默认强度），并写 `assign: tier-first` 与对应 `defaultTier`；若该档尚无模型，保留原勾选，仅切换默认档。
- 可将当前池配置命名保存为方案，并设为「新会话默认」（`newSession`）；新根会话首次读取池时套用，已有记录的会话不受影响。方案只保存池内模型与策略，档位沿用全局分档。已保存方案以快捷按钮展示，点击立即套用并勾选方案内全部模型；也可在下拉中选中后点「套用」，或选中后「删除方案」。
- 已保存的方案可在方案下拉选中后点「删除方案」移除（页面列出其余方案并整表写回 `settings/set`，选中态清空并提示「方案已删除」；未选中时按钮禁用）。

### 侧边栏与全局设置

- 侧边栏新增「子智能体」入口（`sidebar.panellist` 图标 + `main` 面板），打开即完整的全局设置页；输入区按钮仍管理**当前会话**的模型池、子智能体与用量。
- 设置页新增「子智能体」区块（`settings.section`），四段：模型档位、新会话默认策略、方案、模型单价与货币；与弹层共用 `settings/get`、`settings/set`、`price/get`、`price/set`，任一处修改对全部会话生效。
- 档位段按 provider 分组列出目录中全部模型，逐模型选择轻量 / 均衡 / 强力或不分档；改动即时写入 `settings.global.tiers`。
- 新会话默认段显示当前默认摘要（模型数、分配策略、默认档）；未设置时说明内置默认；可用轻量 / 均衡 / 重度模板按当前全局分档一键生成默认策略，也可从已保存方案直接设为默认或清除默认。
- 方案段可把当前新会话默认命名保存为方案、把已保存方案设为默认、删除选中方案；单价段按模型填写 input / output / cacheRead / cacheWrite（每百万 tokens）与货币，失焦即保存，四项全空即删除该模型单价。

### 其他

- 团队协作未启用时按钮不消失（仅根会话显示）：点击即调用 `team/enable`（`agents.get(sessionId)` → `rootOf` → `agentTeams.setEnabled(root, true)`），成功后打开面板；失败时按钮显示读取失败并可在面板内重试。
- 界面只用 `--dsw-*` 主题令牌，支持暗色主题、窄屏（360px）与中英文（`messages.zh/en` key 一一对齐）。

## 安装 / 启用

npm（推荐，新包发布后 24 小时内建议带版本号）：

```text
npm install -g dsh-subagent-manager
# 或在 DSH 会话里：
plugin_manager  action=install_bundle  target=dsh-subagent-manager@1.3.0
```

从源码目录安装：

```text
plugin_manager  action=install_bundle  target=/path/to/dsh_subagent_manager
```

已安装后若修改了源码，需要让 DSH 重新装载：

```text
plugin_manager action=set_plugin target=include:subagent-manager enabled:false
plugin_manager action=set_plugin target=include:subagent-manager enabled:true
```

## RPC 契约

全部要求 owner，信封 `{ ok, value | error }`；完整字段、错误码与 DOM 钩子见 [docs/RPC.md](docs/RPC.md)。

| 方法 | 参数 | 返回 |
| --- | --- | --- |
| `pool/get` | `{ sessionId }` | `Policy` |
| `pool/set` | `{ sessionId, routes?, assign?, defaultTier?, fork?, budget?, autoUpgrade? }` | `Policy` |
| `catalog` | `{}` | 模型目录原样 |
| `child/select` | `{ childId, provider, model, reasoningEffort? }` | `{ selected }` |
| `child/interrupt` | `{ childId }` | `{ interrupted: true }` |
| `child/prompt` | `{ childId, content, delivery? }` | `{ prompted: true }` |
| `child/resume` | `{ sessionId, childId }` | `{ upgraded, tier, fromTier, selection }` |
| `usage/get` | `{ sessionId }` | `Usage` |
| `price/get` | `{}` | `{ prices, currency }` |
| `price/set` | `{ provider, model, input, output, cacheRead, cacheWrite }` | `{ prices, currency }` |
| `settings/get` | `{}` | `{ currency, prices, presets, newSession, tiers }` |
| `settings/set` | `{ currency?, presets?, newSession?, tiers? }` | 同上（只覆盖传入字段） |
| `team/enable` | `{ sessionId }` | `{ enabled: true }` |

`pool/set` 语义摘要：`routes` 省略且策略字段合法 → 只更新策略；`routes: []` 且无合法策略字段 → 删除该会话记录（无记录时仅保留「新会话默认」）；`routes: []` 且带合法策略字段 → 保存空池 + 该策略；无合法字段则不改动。合法策略字段包括 `assign`、`defaultTier`、`fork`、`autoUpgrade`、`budget`（`budget: null` 也算合法）。

## 实现原理

- **宿主侧 `index.js`**：包装 `ctx.subagents.startActivation`（`ctx.effect` 管理，停用自动还原）；`ctx.storage` 的 KV 设施存 `sessions` / `settings` / `usage` 三张表（unit 名沿用历史值 `subagent_model_pool`，这样插件改名为 `dsh-subagent-manager` 后原有会话记录、设置与用量仍可读取；必须匹配后端 `UNIT_NAME_RE = /^[a-z][a-z0-9_]*$/`，不能带连字符）；在 `ctx.inject(['connection', 'webServer'], …)` 作用域内注册 `connection.rpc.handle('/subagent-manager', …)`（DSH ≥ 0.3.0-rc.5 要求 `webServer` 处于作用域内，旧版宿主同样成立）；`ctx.systemPrompt.context(...)` 注册提示上下文；监听 `subagent/end` 落盘用量并做自动升档。钩子内部任何失败都回退原样透传（预算 `block` 例外）。
- **浏览器侧 `client.js`**：注册到四个插槽——`conversation.input.right`（输入区按钮，三页签面板：模型池 / 子智能体 / 用量）、`main` + `sidebar.panellist`（侧边栏「子智能体」面板，key/id 均为 `subagent-manager`）、`settings.section`（设置页「子智能体」区块）；全局设置页复用同一 `GlobalSettings` 组件（`embedded` 区分独立面板与设置区块），数据来自 `catalog` / `price/get` / `settings/get`，写入 `settings/set` 与 `price/set`；复用投影 `agentTeam`、`subagentCatalog`、`modelSelection`；乐观保存，失败回退到上次宿主确认值。

```text
根会话 ── pool/get ──▶ 策略选择 ──▶ ctx.subagents.startActivation 包装
                                    ├─ tier-first / round-robin 选模型
                                    ├─ 点名解析与池外改写
                                    └─ 预算 warn / block
subagent/end ──▶ usage 落盘 ──▶ autoUpgrade（可选）
```

## 开发与测试

```bash
npm test          # node --test test/smoke.mjs test/i18n.mjs —— 51 项（宿主 50 + i18n 1）
npm run ui:test   # node test/ui.mjs —— 无头 Chrome 离屏 harness，718 项断言，48 张截图（浏览器名非 google-chrome 时用 CHROME=<路径> 指定，如 Windows 的 chrome.exe）
```

- `test/smoke.mjs`：假 `ctx` 驱动真实 `index.js`，覆盖 v1 行为、迁移、分配、提示上下文、用量计费、P2 全部新方法与全局分档（跨会话生效、重启保留、旧数据迁移）。
- `test/i18n.mjs`：`messages.zh` 与 `messages.en` 的 key 与占位符对齐。
- `test/ui.mjs` + `test/harness/`：无头 Chrome 加载真实 `client.js` 与 DSH 主题，校验 DOM 事实、无溢出 / 重叠、保存失败回退、暗色、英文与 360px 窄屏，PNG 落在 `test/harness/shots/`（不入库）。

## 文件

```text
package.json            包清单（engines.dsh ^0.3.0-rc.2 || ^0.4.0-rc.1，版本 1.3.1，scripts test / ui:test）
cordis.patch.yml        装载补丁（id: subagent-manager）
index.js                宿主侧：startActivation 包装、RPC、存储、用量与预算
client.js               浏览器侧：四个插槽的 React 组件与样式
locale/en.json zh.json  插件市场标题 / 描述
icon.svg                插件图标
docs/DETAIL.md          插件详情页文案
docs/RPC.md             v2 RPC 契约与实现口径
docs/screenshots/       README 截图
test/                   宿主冒烟、i18n、UI 离屏验收（不入包）
```

## 已知限制

- 不修改 DSH 平台（asar 只读），一切在插件内完成。
- 「新会话默认」只在根会话首次 `pool/get` / 首次委派时套用；已有记录的会话不会被覆盖。
- 点名识别：provider + model 都给出时必须都命中；只给 model 或只给 provider 时要求池内恰好一条匹配，否则视为未点名。请求的 `reasoningEffort` 只有在目标模型支持（或目录缺失）时才保留，否则回退到路由自带。
- 思考强度选项取决于模型目录为该模型声明的 `reasoningEfforts`；未声明的模型不显示强度选择。
- 预算 `money` 依赖单价完整，缺单价时金额上限不判定；tokens 上限按 `totalTokens`（input + output + cacheRead + cacheWrite）比较，`>=` 即超限。
- 真机行为（提示是否改变主智能体点名习惯、fork 跟随主模型、冷会话用量读取）仍需在 GUI 里人工验证，见 [PLAN.md](PLAN.md) 第 5.3 节。

## 许可

[MIT](LICENSE)
