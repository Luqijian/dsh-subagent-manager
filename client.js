/**
 * Subagent manager — browser half.
 *
 * Adds a "Subagents" chip to the composer tool row, right beside the model
 * selector, whenever Agent Teams is enabled (or can be enabled) for a root
 * Session. Its popover edits the Session's subagent policy (multi-select with
 * tier and reasoning effort, assignment strategy, fork routing, budget,
 * auto-upgrade), shows usage and prices, and manages the children that already
 * exist.
 *
 * The factory only touches `require('react')`; all markup, styles and text are
 * self-contained so the bundle needs no build step and no Harness Client
 * package.
 * @module dsh-subagent-manager/client
 */
(() => {
  const ID = 'dsh-subagent-manager'
  const NS = 'subagent-manager'
  const CHANNEL = '/subagent-manager'
  const REFRESH_MS = 4000
  /** Upper bound for one pool write; on expiry the optimistic state is rolled back. */
  const SAVE_TIMEOUT_MS = 15000
  /** How long an unconfirmed child model switch stays on screen before giving up. */
  const PENDING_MS = 8000
  /** How long a transient confirmation stays visible. */
  const NOTICE_MS = 2000
  const TIER_KEYS = ['light', 'medium', 'heavy']
  const ASSIGN_KEYS = ['tier-first', 'round-robin']
  const FORK_KEYS = ['inherit', 'pool']
  const AUTO_UPGRADE_KEYS = ['off', 'resume']
  const BUDGET_MODES = ['off', 'warn', 'block']
  const PRICE_FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite']
  const TAB_DEFS = [['pool', 'tab.pool'], ['children', 'tab.children'], ['usage', 'tab.usage']]
  /** Policy used before the host answers, and after the host clears the pool. */
  const EMPTY_POLICY = { version: 2, routes: [], assign: 'tier-first', defaultTier: 'light', fork: 'inherit', budget: null, autoUpgrade: 'off' }

  const messages = {
    zh: {
      'trigger.label': '子智能体',
      'trigger.hint': '设置本会话子智能体可用的模型、档位与思考强度',
      'trigger.value.default': '默认',
      'trigger.value.model': '{count} 个模型',
      'trigger.value.models': '{count} 个模型',
      'trigger.value.tier': '{tier} · {models}',
      'trigger.value.team': '开启团队',
      'trigger.value.enabling': '开启中…',
      'trigger.value.error': '读取失败',
      'title': '子智能体管理器',
      'description': '主智能体创建子智能体时，只会使用这里勾选的模型。',
      'tab.pool': '模型池',
      'tab.children': '子智能体',
      'tab.usage': '用量',
      'section.models': '可用模型',
      'section.policy': '分配策略',
      'section.presets': '方案',
      'section.usage': '用量',
      'section.usageRows': '子智能体明细',
      'section.budget': '预算',
      'section.price': '单价',
      'selected.count': '已选 {count} 个',
      'status.pool': '正在读取模型池…',
      'status.loading': '正在读取模型目录…',
      'status.usage': '正在读取用量…',
      'status.settings': '正在读取设置…',
      'status.saving': '保存中',
      'catalog.empty': '没有可选的模型。',
      'catalog.unavailable': '不可用',
      'effort.default': '默认',
      'effort.aria': '{model} 的思考强度',
      'effort.unsupported': '不可调节强度',
      'tier.none': '未分档',
      'tier.light': '轻量',
      'tier.medium': '均衡',
      'tier.heavy': '重度',
      'tier.aria': '{model} 的档位',
      'tier.globalHint': '档位为全局设置，对所有会话生效',
      'policy.label': '未点名的任务走',
      'policy.default.aria': '默认档位',
      'assign.aria': '分配方式',
      'assign.tier-first': '按档位',
      'assign.round-robin': '轮询',
      'fork.label': 'fork',
      'fork.aria': 'fork 分配方式',
      'fork.inherit': '跟随主模型',
      'fork.pool': '套用模型池',
      'hint.none': '尚未勾选：子智能体沿用主智能体的模型。',
      'hint.one': '所有新建的子智能体都使用这个模型。',
      'hint.many': '已选多个模型：新建的子智能体会在它们之间自动轮流分配。',
      'hint.tierFirst': '未点名的任务使用{tier}档的 {count} 个模型。',
      'hint.tierEmpty': '没有模型在{tier}档，未命名任务将在全部已选模型间轮流',
      'pool.unavailable': '{name} 当前不在模型目录中，委派时会被跳过。',
      'section.children': '已有子智能体',
      'children.hint': '切换只影响该子智能体后续的步骤，不会打断当前任务。',
      'children.none': '当前会话还没有子智能体。',
      'child.unnamed': '子智能体',
      'child.model.aria': '{name} 的模型',
      'child.effort.aria': '{name} 的思考强度',
      'child.running': '运行中',
      'child.inactive': '空闲',
      'child.fixed': '该子智能体不支持切换模型',
      'child.switched': '已切换',
      'child.open': '打开会话',
      'child.interrupt': '中断',
      'child.interrupted': '已中断',
      'child.resume': '升一档继续',
      'child.resumed': '已升档继续',
      'child.prompt.placeholder': '插话（steer）…',
      'child.prompt.send': '发送',
      'child.prompt.aria': '给 {name} 插话',
      'child.prompt.sent': '已发送',
      'child.meta.model': '模型',
      'child.meta.tier': '档位',
      'child.meta.tokens': 'tokens',
      'child.meta.cost': '费用',
      'child.meta.duration': '耗时',
      'child.meta.stop': '结束',
      'stop.completed': '完成',
      'stop.aborted': '已中止',
      'stop.error': '出错',
      'stop.max-tokens': '超 token 上限',
      'stop.refusal': '被拒绝',
      'action.clear': '清空模型池',
      'action.close': '关闭',
      'action.retry': '重试',
      'error.pool': '读取模型池失败：{message}',
      'error.load': '读取模型目录失败：{message}',
      'error.save': '保存失败：{message}',
      'error.select': '切换失败：{message}',
      'error.usage': '读取用量失败：{message}',
      'error.price': '读取单价失败：{message}',
      'error.priceSave': '保存单价失败：{message}',
      'error.settings': '保存设置失败：{message}',
      'error.settingsLoad': '读取设置失败：{message}',
      'error.interrupt': '中断失败：{message}',
      'error.prompt': '发送失败：{message}',
      'error.resume': '升档继续失败：{message}',
      'error.open': '打开会话失败：{message}',
      'error.team': '开启团队失败：{message}',
      'enableTeam.hint': '开启 Agent Teams 后才能使用子智能体管理器。',
      'enableTeam.label': '开启团队',
      'usage.tokens': 'tokens',
      'usage.cost': '费用',
      'usage.cache': '缓存命中',
      'usage.requests': '请求',
      'usage.totals.aria': '用量合计',
      'usage.none': '还没有子智能体的用量记录。',
      'usage.unpriced': '缺少单价：费用显示为 —，请在下方填写单价。',
      'usage.updated': '每 4 秒自动刷新',
      'budget.title': '预算',
      'budget.mode': '模式',
      'budget.mode.off': '关闭',
      'budget.mode.warn': '提醒',
      'budget.mode.block': '阻止',
      'budget.tokens': 'tokens 上限',
      'budget.money': '金额上限',
      'budget.placeholder': '不限',
      'budget.tokensDetail': 'tokens {used} / {limit}',
      'budget.moneyDetail': '费用 {used} / {limit}',
      'budget.over': '预算提醒：{detail}',
      'budget.block': '预算阻止已开启：{detail}',
      'budget.blockNoLimit': '预算阻止已开启：超限后新建子智能体将被拒绝。',
      'budget.hint': '提醒模式只显示横幅；阻止模式会在超限时拒绝新建子智能体。',
      'price.title': '单价（每百万 tokens）',
      'price.currency': '币种',
      'price.input': '输入',
      'price.output': '输出',
      'price.cacheRead': '缓存读',
      'price.cacheWrite': '缓存写',
      'price.none': '还没有可定价的模型。',
      'price.hint': '四项全空即清除该模型单价。',
      'price.aria': '{model} 的{field}单价',
      'autoUpgrade.label': '自动升档',
      'autoUpgrade.aria': 'max-tokens 后自动升档继续',
      'autoUpgrade.off': '关闭',
      'autoUpgrade.resume': 'max-tokens 时升一档继续',
      'autoUpgrade.hintOff': '开启后，子智能体会在 max-tokens 结束时自动升一档并继续。',
      'autoUpgrade.hintResume': '已开启：子智能体在 max-tokens 结束时自动升一档并继续。',
      'preset.builtin.aria': '一键勾选{tier}档的全部模型，并设为默认档',
      'preset.quick.aria': '套用方案 {name}，自动勾选方案内的全部模型',
      'preset.builtin.light': '省钱（轻量）',
      'preset.builtin.medium': '均衡（中）',
      'preset.builtin.heavy': '质量（重度）',
      'preset.select.aria': '选择方案',
      'preset.none': '选择已保存方案…',
      'preset.apply': '套用',
      'preset.name.placeholder': '方案名称',
      'preset.save': '保存方案',
      'preset.default': '设为新会话默认',
      'preset.clearDefault': '清除默认',
      'preset.defaultOn': '已设置新会话默认方案',
      'preset.saved': '已保存',
      'preset.savedNotice': '方案已保存',
      'preset.appliedNotice': '已套用方案',
      'preset.delete': '删除方案',
      'preset.deleteAria': '删除方案 {name}',
      'preset.deletedNotice': '方案已删除',
      'sidebar.label': '子智能体',
      'settings.label': '子智能体',
      'global.title': '子智能体全局设置',
      'global.sidebarTitle': '子智能体管理器',
      'global.description': '集中配置所有会话共用的模型档位、方案、新会话默认策略与模型单价。',
      'global.refresh': '刷新',
      'global.status.loading': '正在读取全局设置…',
      'global.status.error': '无法读取全局设置：{message}',
      'global.section.tiers': '模型档位',
      'global.section.tiersDesc': '为模型指定轻量、均衡或强力档位；会话的分配策略会据此选择子智能体模型。',
      'global.tierCount': '已分档 {count} 个',
      'global.tier.auto': '未分档',
      'global.tierAria': '{model} 的档位',
      'global.section.default': '新会话默认策略',
      'global.default.none': '尚未设置新会话默认策略，将使用内置默认：按档位优先、默认轻量档、继承父模型、不限制预算。',
      'global.default.summary': '当前默认策略：{count} 个模型 · {assign} · 默认{tier}档',
      'global.default.template': '按当前档位快速生成默认策略：',
      'global.template.button': '{tier}档 · {count} 个模型',
      'global.template.aria': '用当前{tier}档模型生成新会话默认策略',
      'global.template.emptyAria': '当前没有{tier}档模型',
      'global.section.presets': '方案',
      'global.section.presetsDesc': '方案保存一组模型与分配策略；可以在对话弹层中套用到当前会话，也可以直接设为新会话默认。',
      'global.preset.quickAria': '将方案 {name} 设为新会话默认',
      'global.preset.useDefault': '设为默认',
      'global.preset.deleteHint': '先选择一个方案',
      'global.preset.name.placeholder': '新方案名称（保存当前默认策略）',
      'global.preset.save': '保存当前默认为方案',
      'global.preset.saveDisabled': '先在上方设置新会话默认策略，再保存为方案',
      'global.section.pricing': '模型单价（每百万 tokens）',
      'global.pricing.desc': '单价按每百万 tokens 计算，用于估算子智能体费用；四项全空即清除该模型单价。',
      'global.applyNotice': '已更新新会话默认策略',
      'global.note': '每个会话的模型池与预算仍在对话输入框右侧的「子智能体」按钮中调整。',
    },
    en: {
      'trigger.label': 'Subagents',
      'trigger.hint': 'Choose the models, tiers and reasoning effort this session’s subagents may use',
      'trigger.value.default': 'default',
      'trigger.value.model': '{count} model',
      'trigger.value.models': '{count} models',
      'trigger.value.tier': '{tier} · {models}',
      'trigger.value.team': 'enable team',
      'trigger.value.enabling': 'enabling…',
      'trigger.value.error': 'unavailable',
      'title': 'Subagent manager',
      'description': 'New subagents are created with the models checked here.',
      'tab.pool': 'Model pool',
      'tab.children': 'Subagents',
      'tab.usage': 'Usage',
      'section.models': 'Available models',
      'section.policy': 'Routing',
      'section.presets': 'Presets',
      'section.usage': 'Usage',
      'section.usageRows': 'Per subagent',
      'section.budget': 'Budget',
      'section.price': 'Prices',
      'selected.count': '{count} selected',
      'status.pool': 'Loading the model pool…',
      'status.loading': 'Loading the model catalog…',
      'status.usage': 'Loading usage…',
      'status.settings': 'Loading settings…',
      'status.saving': 'Saving',
      'catalog.empty': 'There are no models to choose from.',
      'catalog.unavailable': 'unavailable',
      'effort.default': 'Default',
      'effort.aria': 'Reasoning effort for {model}',
      'effort.unsupported': 'No effort control',
      'tier.none': 'Unassigned',
      'tier.light': 'Light',
      'tier.medium': 'Balanced',
      'tier.heavy': 'Heavy',
      'tier.aria': 'Tier for {model}',
      'tier.globalHint': 'Tiers are global and apply to every session',
      'policy.label': 'Tasks without an explicit route use',
      'policy.default.aria': 'Default tier',
      'assign.aria': 'Assignment',
      'assign.tier-first': 'By tier',
      'assign.round-robin': 'Round-robin',
      'fork.label': 'fork',
      'fork.aria': 'Fork routing',
      'fork.inherit': 'Follow lead model',
      'fork.pool': 'Use the pool',
      'hint.none': 'Nothing checked: subagents inherit the lead’s model.',
      'hint.one': 'Every new subagent uses this model.',
      'hint.many': 'Several models checked: new subagents are handed out across them in turn.',
      'hint.tierFirst': 'Tasks without an explicit route use the {count} {tier} model(s).',
      'hint.tierEmpty': 'No model is in the {tier} tier, so unnamed tasks take turns across every checked model.',
      'pool.unavailable': '{name} is no longer in the model catalog and is skipped.',
      'section.children': 'Existing subagents',
      'children.hint': 'Switching affects the subagent’s next steps without interrupting its current work.',
      'children.none': 'This session has no subagents yet.',
      'child.unnamed': 'Subagent',
      'child.model.aria': 'Model for {name}',
      'child.effort.aria': 'Reasoning effort for {name}',
      'child.running': 'Running',
      'child.inactive': 'Idle',
      'child.fixed': 'This subagent cannot switch models',
      'child.switched': 'Switched',
      'child.open': 'Open',
      'child.interrupt': 'Interrupt',
      'child.interrupted': 'Interrupted',
      'child.resume': 'Upgrade & continue',
      'child.resumed': 'Upgraded',
      'child.prompt.placeholder': 'Steer the subagent…',
      'child.prompt.send': 'Send',
      'child.prompt.aria': 'Prompt {name}',
      'child.prompt.sent': 'Sent',
      'child.meta.model': 'model',
      'child.meta.tier': 'tier',
      'child.meta.tokens': 'tokens',
      'child.meta.cost': 'cost',
      'child.meta.duration': 'time',
      'child.meta.stop': 'ended',
      'stop.completed': 'completed',
      'stop.aborted': 'aborted',
      'stop.error': 'error',
      'stop.max-tokens': 'max tokens',
      'stop.refusal': 'refused',
      'action.clear': 'Clear model pool',
      'action.close': 'Close',
      'action.retry': 'Retry',
      'error.pool': 'Could not load the model pool: {message}',
      'error.load': 'Could not load the model catalog: {message}',
      'error.save': 'Could not save: {message}',
      'error.select': 'Could not switch model: {message}',
      'error.usage': 'Could not load usage: {message}',
      'error.price': 'Could not load prices: {message}',
      'error.priceSave': 'Could not save the price: {message}',
      'error.settings': 'Could not save settings: {message}',
      'error.settingsLoad': 'Could not load settings: {message}',
      'error.interrupt': 'Could not interrupt: {message}',
      'error.prompt': 'Could not send: {message}',
      'error.resume': 'Could not upgrade: {message}',
      'error.open': 'Could not open the session: {message}',
      'error.team': 'Could not enable Agent Teams: {message}',
      'enableTeam.hint': 'Turn on Agent Teams to use the subagent manager.',
      'enableTeam.label': 'Enable Agent Teams',
      'usage.tokens': 'tokens',
      'usage.cost': 'cost',
      'usage.cache': 'cache hit',
      'usage.requests': 'requests',
      'usage.totals.aria': 'Usage totals',
      'usage.none': 'No subagent usage has been recorded yet.',
      'usage.unpriced': 'Prices are missing: costs show as —. Fill in the prices below.',
      'usage.updated': 'Refreshes every 4 seconds',
      'budget.title': 'Budget',
      'budget.mode': 'Mode',
      'budget.mode.off': 'Off',
      'budget.mode.warn': 'Warn',
      'budget.mode.block': 'Block',
      'budget.tokens': 'Token limit',
      'budget.money': 'Cost limit',
      'budget.placeholder': 'No limit',
      'budget.tokensDetail': 'tokens {used} / {limit}',
      'budget.moneyDetail': 'cost {used} / {limit}',
      'budget.over': 'Budget alert: {detail}',
      'budget.block': 'Budget block is on: {detail}',
      'budget.blockNoLimit': 'Budget block is on: new subagents are refused once the limit is reached.',
      'budget.hint': 'Warn only shows alerts; block refuses new subagents once a limit is reached.',
      'price.title': 'Prices (per 1M tokens)',
      'price.currency': 'Currency',
      'price.input': 'Input',
      'price.output': 'Output',
      'price.cacheRead': 'Cache read',
      'price.cacheWrite': 'Cache write',
      'price.none': 'No models to price yet.',
      'price.hint': 'Leave all four empty to remove a model’s price.',
      'price.aria': '{model} {field} price',
      'autoUpgrade.label': 'Auto-upgrade',
      'autoUpgrade.aria': 'Auto-upgrade after max tokens',
      'autoUpgrade.off': 'Off',
      'autoUpgrade.resume': 'Upgrade a tier and continue on max tokens',
      'autoUpgrade.hintOff': 'When on, a subagent that ends on max tokens upgrades a tier and continues.',
      'autoUpgrade.hintResume': 'On: a subagent that ends on max tokens upgrades a tier and continues.',
      'preset.builtin.aria': 'Check every model in the {tier} tier and make it the default tier',
      'preset.quick.aria': 'Apply {name} and check every model saved in the preset',
      'preset.builtin.light': 'Save (light)',
      'preset.builtin.medium': 'Balanced (medium)',
      'preset.builtin.heavy': 'Quality (heavy)',
      'preset.select.aria': 'Choose a preset',
      'preset.none': 'Choose a saved preset…',
      'preset.apply': 'Apply',
      'preset.name.placeholder': 'Preset name',
      'preset.save': 'Save preset',
      'preset.default': 'Set as new-session default',
      'preset.clearDefault': 'Clear default',
      'preset.defaultOn': 'A new-session default is set',
      'preset.saved': 'Saved',
      'preset.savedNotice': 'Preset saved',
      'preset.appliedNotice': 'Preset applied',
      'preset.delete': 'Delete preset',
      'preset.deleteAria': 'Delete preset {name}',
      'preset.deletedNotice': 'Preset deleted',
      'sidebar.label': 'Subagents',
      'settings.label': 'Subagents',
      'global.title': 'Subagent global settings',
      'global.sidebarTitle': 'Subagent manager',
      'global.description': 'Configure model tiers, presets, the new-session default, and model prices shared by every session.',
      'global.refresh': 'Refresh',
      'global.status.loading': 'Loading global settings…',
      'global.status.error': 'Could not load global settings: {message}',
      'global.section.tiers': 'Model tiers',
      'global.section.tiersDesc': 'Assign light, balanced, or heavy tiers; session assignment policies use them to choose subagent models.',
      'global.tierCount': '{count} tiered',
      'global.tier.auto': 'No tier',
      'global.tierAria': 'Tier for {model}',
      'global.section.default': 'New-session default',
      'global.default.none': 'No new-session default is set. The built-in default applies: tier-first, light tier, inherit parent model, no budget limit.',
      'global.default.summary': 'Current default: {count} models · {assign} · default {tier} tier',
      'global.default.template': 'Quickly build a default from current tiers:',
      'global.template.button': '{tier} · {count} models',
      'global.template.aria': 'Build a new-session default from current {tier} tier models',
      'global.template.emptyAria': 'No models are assigned to the {tier} tier',
      'global.section.presets': 'Presets',
      'global.section.presetsDesc': 'A preset stores models and assignment policy. Apply it to a session from the popover, or set it as the new-session default here.',
      'global.preset.quickAria': 'Set preset {name} as the new-session default',
      'global.preset.useDefault': 'Set as default',
      'global.preset.deleteHint': 'Select a preset first',
      'global.preset.name.placeholder': 'New preset name (saves the current default)',
      'global.preset.save': 'Save current default as preset',
      'global.preset.saveDisabled': 'Set the new-session default above before saving it as a preset',
      'global.section.pricing': 'Model prices (per 1M tokens)',
      'global.pricing.desc': 'Prices are per 1M tokens and drive subagent cost estimates. Leave all four fields empty to remove a model price.',
      'global.applyNotice': 'New-session default updated',
      'global.note': 'Per-session model pools and budgets stay in the Subagents button beside the composer.',
    },
  }

  const CSS = `
.smp-root { position: relative; display: flex; min-width: 0; }

.smp-trigger {
  --smp-accent: var(--dsw-alias-state-business-primary, var(--dsw-alias-link, var(--dsw-alias-brand-primary)));
  anchor-name: var(--smp-anchor);
  display: flex; align-items: center; gap: 4px; min-width: 0; max-width: 220px; height: 28px; padding: 0 4px 0 8px;
  border: none; border-radius: var(--dsw-radius-sm, 6px); outline: none; background: transparent;
  color: var(--dsw-alias-label-secondary); font: inherit; font-size: 13px; line-height: 20px; font-weight: 400; cursor: pointer;
}
.smp-trigger[data-open="true"] { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); }
.smp-trigger:focus-visible { box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--smp-accent)); }
.smp-triggerIcon { flex: 0 0 auto; color: currentColor; }
.smp-triggerLabel, .smp-triggerValue { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.smp-triggerValue { flex-shrink: 0; color: var(--dsw-alias-label-primary); }
.smp-trigger[data-pool="true"] .smp-triggerValue { color: var(--smp-accent); }
.smp-trigger[data-team="off"] .smp-triggerValue { color: var(--smp-accent); }
.smp-trigger[data-error="true"] .smp-triggerValue { color: var(--dsw-alias-state-error-primary); }

.smp-panel {
  --smp-accent: var(--dsw-alias-state-business-primary, var(--dsw-alias-link, var(--dsw-alias-brand-primary)));
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2); --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
  box-sizing: border-box; position: fixed; position-anchor: var(--smp-anchor);
  top: max(12px, var(--dsh-frame-overlay-top, 12px)); left: 12px;
  right: anchor(right); bottom: calc(anchor(top) + 8px);
  align-self: safe end; justify-self: safe end; margin: 0; z-index: 1100;
  display: flex; flex-direction: column; width: min(420px, calc(100vw - 24px)); max-height: min(600px, calc(100dvh - 96px));
  overflow: auto; padding: 12px; border: 0; border-radius: var(--dsw-radius-lg, 12px);
  background: var(--dsw-menu-surface-fill, var(--dsw-alias-bg-layer-1));
  backdrop-filter: var(--dsw-menu-backdrop-filter, none);
  box-shadow: var(--dsw-elevation-prominent, 0 0 0 1px var(--dsw-alias-border-l1));
  color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; line-height: 20px; outline: none;
}
.smp-panel:focus-visible { box-shadow: var(--dsw-elevation-prominent, 0 0 0 1px var(--dsw-alias-border-l1)), 0 0 0 2px var(--dsw-focus-ring-color, var(--smp-accent)); }

.smp-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px; }
.smp-title { font-size: 14px; line-height: 22px; font-weight: 600; }
.smp-headerActions { display: flex; flex: 0 0 auto; align-items: center; gap: 6px; }
.smp-iconButton {
  display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; padding: 0;
  border: none; border-radius: 50%; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer;
}
.smp-iconButton:focus-visible { outline: 2px solid var(--smp-accent); outline-offset: 1px; }
.smp-desc { margin: 0 0 10px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }

.smp-banner { margin: 0 0 8px; padding: 6px 8px; border-radius: 8px; font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
.smp-banner[data-tone="warn"] { background: var(--dsw-alias-state-warn-tertiary, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary)); }
.smp-banner[data-tone="error"] { background: var(--dsw-alias-interactive-bg-hover-danger, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-state-error-primary); }

.smp-enableBox {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin: 0 0 8px; padding: 6px 8px;
  border-radius: 8px; background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2));
}
.smp-enableText { margin: 0; min-width: 0; flex: 1 1 140px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }

.smp-tabs { display: flex; align-items: stretch; gap: 2px; margin: 2px 0 8px; border-bottom: 1px solid var(--dsw-alias-border-l2); }
.smp-tab {
  position: relative; height: 30px; padding: 0 10px; border: none; border-radius: 6px 6px 0 0; background: transparent;
  color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; line-height: 28px; cursor: pointer; white-space: nowrap;
}
.smp-tab[aria-selected="true"] { color: var(--dsw-alias-label-primary); font-weight: 600; }
.smp-tab[aria-selected="true"]::after {
  content: ""; position: absolute; left: 8px; right: 8px; bottom: -1px; height: 2px; border-radius: 1px; background: var(--smp-accent);
}
.smp-tab:focus-visible { outline: 2px solid var(--smp-accent); outline-offset: -2px; }
.smp-tabPanel { display: flex; flex-direction: column; min-width: 0; }

.smp-sectionTitle {
  display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin: 10px 0 4px; padding-top: 8px;
  border-top: 1px solid var(--dsw-alias-border-l2); font-size: 11px; line-height: 16px; font-weight: 600; letter-spacing: 0.02em;
}
/* The first section follows the description, so it needs no divider. */
.smp-desc + .smp-sectionTitle, .smp-tabPanel > .smp-sectionTitle:first-child { border-top: 0; padding-top: 0; margin-top: 2px; }
.smp-sectionMeta { font-weight: 400; color: var(--dsw-alias-label-secondary); letter-spacing: 0; }

.smp-groupName { margin: 6px 0 2px; padding: 0 8px; font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-secondary); }
.smp-row {
  display: grid; grid-template-columns: minmax(0, 1fr) auto auto; align-items: center; gap: 6px; padding: 4px 6px; border-radius: 8px;
  min-width: 0;
}
.smp-main { display: flex; align-items: center; gap: 10px; min-width: 0; cursor: pointer; }
.smp-check { flex: 0 0 auto; width: 16px; height: 16px; margin: 0; accent-color: var(--smp-accent); cursor: pointer; }
[data-ds-dark-theme] .smp-check { color-scheme: dark; }
.smp-name { display: flex; flex-direction: column; min-width: 0; }
.smp-modelName { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-primary); }
.smp-provider { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-secondary); }
.smp-mute { font-size: 11px; color: var(--dsw-alias-label-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }

.smp-select {
  height: 26px; max-width: 160px; min-width: 0; padding: 0 6px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 6px;
  background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; line-height: 24px; cursor: pointer;
}
.smp-select:focus-visible { outline: 2px solid var(--smp-accent); outline-offset: 1px; }
.smp-select:disabled { opacity: 0.6; cursor: default; }
.smp-row .smp-select { height: 24px; max-width: 100px; padding: 0 4px; font-size: 11px; line-height: 22px; }

.smp-input {
  box-sizing: border-box; height: 26px; min-width: 0; padding: 0 6px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 6px;
  background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; line-height: 24px;
}
.smp-input::placeholder { color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); }
.smp-input:focus-visible { outline: 2px solid var(--smp-accent); outline-offset: 1px; }
.smp-input:disabled { opacity: 0.6; cursor: default; }

.smp-policy { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.smp-policyRow { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.smp-policyLabel { display: inline-flex; align-items: center; gap: 6px; min-width: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.smp-policyDefault { max-width: 110px; height: 24px; line-height: 22px; font-size: 11px; }
.smp-seg { display: inline-flex; align-items: center; gap: 2px; padding: 2px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 7px; }
.smp-segButton {
  height: 22px; padding: 0 8px; border: none; border-radius: 5px; background: transparent;
  color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; line-height: 22px; cursor: pointer; white-space: nowrap;
}
.smp-segButton[data-active="true"] { background: var(--dsw-alias-interactive-bg-active, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-label-primary); font-weight: 600; }
.smp-segButton:focus-visible { outline: 2px solid var(--smp-accent); outline-offset: 1px; }
.smp-segButton:disabled { opacity: 0.5; cursor: default; }

.smp-presets { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.smp-presetBuiltins { display: flex; flex-wrap: wrap; gap: 6px; }
.smp-presetBuiltin { flex: 1 1 auto; height: 26px; padding: 0 8px; white-space: nowrap; }
.smp-presetQuicks { display: flex; flex-wrap: wrap; gap: 6px; }
.smp-presetQuick { flex: 1 1 auto; height: 26px; padding: 0 8px; white-space: nowrap; max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
.smp-presetRow { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
.smp-presetRow > .smp-select, .smp-presetRow > .smp-input { flex: 1 1 110px; min-width: 0; max-width: none; }

.smp-hint {
  display: flex; align-items: flex-start; gap: 6px; margin: 6px 0 0; padding: 6px 8px; border-radius: 8px;
  background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px;
}
.smp-hint[data-tone="active"] { color: var(--dsw-alias-label-primary); }
.smp-empty { padding: 4px 8px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }

.smp-child { padding: 6px; border-radius: 8px; min-width: 0; }
.smp-childHead { display: flex; align-items: center; gap: 6px; min-width: 0; }
.smp-usageHead { display: flex; align-items: center; gap: 6px; min-width: 0; }
.smp-dot { flex: 0 0 auto; width: 8px; height: 8px; border-radius: 50%; background: var(--dsw-alias-state-idle-primary); }
.smp-dot[data-running="true"] { background: var(--dsw-alias-state-success-primary); }
.smp-childName, .smp-usageName { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-primary); }
.smp-status { flex: 0 0 auto; font-size: 11px; color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.smp-badge {
  flex: 0 0 auto; padding: 0 5px; border-radius: 4px; background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2));
  color: var(--dsw-alias-label-secondary); font-size: 10px; line-height: 16px; white-space: nowrap;
}
.smp-notice { flex: 0 0 auto; font-size: 11px; color: var(--dsw-alias-state-success-primary); white-space: nowrap; }
.smp-spinner {
  flex: 0 0 auto; width: 12px; height: 12px; box-sizing: border-box; border: 2px solid var(--dsw-alias-border-l2);
  border-top-color: var(--smp-accent); border-radius: 50%; animation: smp-spin 0.8s linear infinite;
}
@keyframes smp-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .smp-spinner { animation: none; } }
.smp-childControls { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px; margin-top: 6px; }
.smp-childModel { max-width: none; width: 100%; }
.smp-childEffort { max-width: 110px; }
.smp-childMeta { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 10px; margin-top: 4px; min-width: 0; }
.smp-meta { display: inline-flex; align-items: baseline; gap: 3px; min-width: 0; font-size: 11px; line-height: 16px; white-space: nowrap; }
.smp-metaLabel { color: var(--dsw-alias-label-secondary); }
.smp-metaValue { color: var(--dsw-alias-label-primary); max-width: 150px; overflow: hidden; text-overflow: ellipsis; }
.smp-childActions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 6px; }
.smp-childPrompt { display: flex; align-items: center; gap: 6px; margin-top: 6px; min-width: 0; }
.smp-childPromptInput { flex: 1 1 auto; width: auto; min-width: 0; }
.smp-note { margin: 4px 0 0; padding: 0 6px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }

.smp-usageTotals { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; min-width: 0; }
.smp-usageCell {
  display: flex; flex-direction: column; gap: 1px; min-width: 0; padding: 6px 8px; border-radius: 8px;
  background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2));
}
.smp-usageLabel { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 16px; }
.smp-usageValue { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 18px; font-weight: 600; }
.smp-usageRow { padding: 6px; border-radius: 8px; min-width: 0; }

.smp-budget { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.smp-budgetField { flex: 1 1 120px; }
.smp-budgetField > span { white-space: nowrap; }
.smp-budgetField > .smp-input { flex: 1 1 40px; min-width: 0; width: auto; max-width: 120px; }
.smp-budgetMode { max-width: 120px; }
.smp-currencyRow { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
.smp-currency { width: 64px; max-width: 64px; text-align: center; }

.smp-priceRow { padding: 6px; border-radius: 8px; min-width: 0; }
.smp-priceName { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 18px; margin-bottom: 4px; }
.smp-priceFields { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; min-width: 0; }
.smp-priceField { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.smp-priceLabel { color: var(--dsw-alias-label-secondary); font-size: 10px; line-height: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.smp-priceInput { width: 100%; max-width: none; padding: 0 4px; }

.smp-error {
  display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; margin: 6px 0 0; padding: 6px 8px; border-radius: 8px;
  background: var(--dsw-alias-interactive-bg-hover-danger, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-state-error-primary); font-size: 12px; line-height: 18px;
  overflow-wrap: anywhere;
}
.smp-retry { flex: 0 0 auto; padding: 0; border: none; background: transparent; color: inherit; font: inherit; font-weight: 600; cursor: pointer; }

.smp-button {
  flex: 0 0 auto; height: 28px; padding: 0 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 6px;
  background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; line-height: 26px; cursor: pointer; white-space: nowrap;
}
.smp-button:focus-visible { outline: 2px solid var(--smp-accent); outline-offset: 1px; }
.smp-button:disabled { opacity: 0.5; cursor: default; }
.smp-button.smp-small { height: 24px; padding: 0 8px; font-size: 11px; line-height: 22px; }
.smp-headerClear { height: 24px; padding: 0 8px; }

/* Sidebar panel and global settings section */
.smp-gsPage {
  --smp-accent: var(--dsw-alias-state-business-primary, var(--dsw-alias-link, var(--dsw-alias-brand-primary)));
  box-sizing: border-box; width: 100%; height: 100%; min-height: 0; overflow: auto;
  padding: 28px clamp(16px, 4vw, 40px) 40px; color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; line-height: 20px;
  background: var(--dsw-alias-bg-layer-0, var(--dsw-alias-bg-layer-1, transparent));
}
.smp-gsPage--embedded { height: auto; min-height: 0; overflow: visible; padding: 0; background: transparent; }
.smp-gs { display: flex; flex-direction: column; gap: 16px; box-sizing: border-box; width: 100%; max-width: 980px; min-width: 0; margin: 0 auto; }
.smp-gsPage--embedded .smp-gs { max-width: 920px; margin: 0; gap: 12px; }
.smp-gsHeader { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.smp-gsHeading { min-width: 0; flex: 1 1 260px; }
.smp-gsTitle { margin: 0; color: var(--dsw-alias-label-primary); font-size: 20px; line-height: 28px; font-weight: 600; letter-spacing: -0.01em; }
.smp-gsPage--embedded .smp-gsTitle { font-size: 16px; line-height: 24px; }
.smp-gsDesc { margin: 4px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.smp-gsRefresh { height: 28px; }
.smp-gsNotice { margin: 0; padding: 8px 10px; border-radius: 8px; background: var(--dsw-alias-state-success-tertiary, var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2))); color: var(--dsw-alias-state-success-primary, var(--dsw-alias-label-primary)); font-size: 12px; line-height: 18px; }
.smp-gsSection { display: flex; flex-direction: column; gap: 10px; min-width: 0; padding: 16px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; background: var(--dsw-alias-bg-layer-1, transparent); }
.smp-gsPage--embedded .smp-gsSection { padding: 12px 14px; gap: 8px; }
.smp-gsSectionHead { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; min-width: 0; }
.smp-gsSectionTitle { margin: 0; color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 20px; font-weight: 600; }
.smp-gsSectionMeta { flex: 0 0 auto; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 16px; }
.smp-gsSectionDesc { margin: -2px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.smp-gsGroup { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.smp-gsGroupTitle { padding: 2px 6px; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 16px; font-weight: 600; letter-spacing: 0.02em; }
.smp-gsGrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 2px 8px; min-width: 0; }
.smp-gsModel { display: flex; align-items: center; justify-content: space-between; gap: 8px; box-sizing: border-box; min-width: 0; padding: 4px 6px; border-radius: 8px; cursor: pointer; }
.smp-gsModelName { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 18px; }
.smp-gsTier { flex: 0 0 auto; width: 98px; max-width: 98px; height: 24px; padding: 0 4px; font-size: 11px; line-height: 22px; }
.smp-gsDefaultSummary { margin: 0; padding: 8px 10px; border-radius: 8px; background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
.smp-gsDefaultSummary[data-has-default="false"] { background: transparent; padding: 0; color: var(--dsw-alias-label-secondary); }
.smp-gsTemplate { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 8px; min-width: 0; }
.smp-gsRowLabel { flex: 0 0 auto; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.smp-gsPresetQuicks { display: flex; flex-wrap: wrap; gap: 6px; min-width: 0; }
.smp-gsTemplateButton, .smp-gsPresetQuick { flex: 0 1 auto; height: 26px; padding: 0 9px; font-size: 11px; line-height: 24px; max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
.smp-gsPresetRow { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; min-width: 0; }
.smp-gsPresetRow > .smp-select, .smp-gsPresetRow > .smp-input { flex: 1 1 150px; min-width: 0; max-width: none; height: 28px; line-height: 26px; }
.smp-gsPresetRow > .smp-select { max-width: 260px; }
.smp-gsPresetRow > .smp-button { height: 28px; }
.smp-gsPresetRow .smp-gsPresetDelete { color: var(--dsw-alias-state-error-primary); }
.smp-gsPresetRow .smp-gsPresetDelete:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-danger, var(--dsw-alias-bg-layer-2)); }
.smp-gsCurrency { width: 64px; height: 26px; }
.smp-gsPriceRow { display: flex; flex-direction: column; gap: 4px; min-width: 0; padding: 8px; border-radius: 8px; background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); }
.smp-gsPriceName { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 18px; font-weight: 600; }
.smp-gsPriceFields { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; min-width: 0; }
.smp-gsPriceField { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.smp-gsPriceLabel { color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 16px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.smp-gsPriceInput { width: 100%; max-width: none; box-sizing: border-box; }
.smp-gsFooterNote { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 16px; }
.smp-gsPage .smp-empty { padding: 8px; border-radius: 8px; background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); }
.smp-sidebarIcon { display: block; }

/* Hover feedback only where a pointer can actually hover. */
@media (hover: hover) {
  .smp-trigger:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); }
  .smp-iconButton:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-label-primary); }
  .smp-row:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); }
  .smp-child:hover, .smp-usageRow:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); }
  .smp-gsModel:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); }
  .smp-button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); }
}

@media (max-width: 560px) {
  .smp-gsPage { padding: 16px 12px 28px; }
  .smp-gsSection { padding: 12px; }
  .smp-gsGrid { grid-template-columns: 1fr; }
  .smp-gsPriceFields { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

@media (max-width: 420px) {
  .smp-panel { padding: 10px; }
  .smp-usageTotals { gap: 4px; }
  .smp-usageCell { padding: 4px 6px; }
  .smp-priceFields { gap: 4px; }
  .smp-tab { padding: 0 8px; }
  .smp-childMeta { gap: 2px 8px; }
  .smp-gsPage { padding: 12px 10px 24px; }
  .smp-gsHeader { gap: 8px; }
  .smp-gsPresetRow > .smp-select { max-width: none; }
}
`

  window.__ModuleLoader__.load({
    id: ID,
    factory(require) {
      const React = require('react')
      const { createElement: h, useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } = React

      /** Plugin context of the running apply; slot props carry no ctx. */
      let appCtx = null
      const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })
      const errorText = (error) => (error instanceof Error ? error.message : String(error))
      const keyOf = (route) => `${route.provider}::${route.model}`
      const isTier = (value) => TIER_KEYS.includes(value)
      /** Coerce a global tier map (`provider::model` → tier), dropping bad entries. */
      const normalizeTierMap = (value) => {
        const tiers = {}
        if (value === null || typeof value !== 'object' || Array.isArray(value)) return tiers
        for (const [key, tier] of Object.entries(value)) {
          if (key.indexOf('::') <= 0 || !isTier(tier)) continue
          tiers[key] = tier
        }
        return tiers
      }

      /** Parse a price input, treating empty or invalid text as "not set". */
      const parsePrice = (raw) => {
        if (raw === null || raw === undefined) return null
        if (typeof raw === 'number') return Number.isFinite(raw) && raw >= 0 ? raw : null
        const text = String(raw).trim()
        if (text === '') return null
        const value = Number(text)
        return Number.isFinite(value) && value >= 0 ? value : null
      }
      /** Coerce a host budget object; returns null when there is no usable mode. */
      const normalizeBudget = (budget) => {
        if (budget === null || typeof budget !== 'object') return null
        const mode = budget.mode === 'block' ? 'block' : budget.mode === 'warn' ? 'warn' : null
        if (mode === null) return null
        const next = { mode }
        if (typeof budget.tokens === 'number' && Number.isFinite(budget.tokens) && budget.tokens > 0) next.tokens = budget.tokens
        if (typeof budget.money === 'number' && Number.isFinite(budget.money) && budget.money > 0) next.money = budget.money
        return next
      }
      /** Coerce one route, dropping empty or unknown optional fields. */
      const normalizeRoute = (route) => {
        if (route === null || typeof route !== 'object' || typeof route.provider !== 'string' || typeof route.model !== 'string') return null
        const next = { provider: route.provider, model: route.model }
        if (typeof route.reasoningEffort === 'string' && route.reasoningEffort !== '') next.reasoningEffort = route.reasoningEffort
        return next
      }
      /** Coerce a host policy (or a preset config) into the full client shape. */
      const normalizePolicy = (value) => ({
        version: 2,
        routes: Array.isArray(value?.routes) ? value.routes.map(normalizeRoute).filter((route) => route !== null) : [],
        assign: value?.assign === 'round-robin' ? 'round-robin' : 'tier-first',
        defaultTier: isTier(value?.defaultTier) ? value.defaultTier : 'light',
        fork: value?.fork === 'pool' ? 'pool' : 'inherit',
        budget: normalizeBudget(value?.budget),
        autoUpgrade: value?.autoUpgrade === 'resume' ? 'resume' : 'off',
      })
      /** The stored part of a policy (`settings/set` presets and newSession). */
      const policyWithoutVersion = (policy) => {
        const { version, ...rest } = policy
        return rest
      }

      const formatNumber = (value) => {
        if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
        return new Intl.NumberFormat('en-US').format(Math.round(value))
      }
      const totalTokens = (summary) => {
        if (summary === null || summary === undefined) return null
        if (typeof summary.totalTokens === 'number' && Number.isFinite(summary.totalTokens)) return summary.totalTokens
        if (typeof summary.inputTokens !== 'number' && typeof summary.outputTokens !== 'number') return null
        return (typeof summary.inputTokens === 'number' ? summary.inputTokens : 0) + (typeof summary.outputTokens === 'number' ? summary.outputTokens : 0)
      }
      const formatCost = (cost, currency) => {
        if (typeof cost !== 'number' || !Number.isFinite(cost)) return '—'
        const unit = typeof currency === 'string' && currency !== '' ? currency : '¥'
        const digits = Math.abs(cost) > 0 && Math.abs(cost) < 0.01 ? 4 : 2
        return `${unit}${cost.toFixed(digits)}`
      }
      const formatRate = (rate) => {
        if (typeof rate !== 'number' || !Number.isFinite(rate)) return '—'
        const percent = rate <= 1 ? rate * 100 : rate
        return `${Math.round(percent)}%`
      }
      const formatDuration = (ms) => {
        if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '—'
        if (ms < 1000) return `${Math.round(ms)}ms`
        if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`
        return `${Math.floor(ms / 60000)}m${Math.round((ms % 60000) / 1000)}s`
      }
      /** Translate a stop reason, falling back to the raw host value. */
      const stopLabel = (t, reason) => {
        const key = `stop.${reason}`
        const text = t(key)
        return text === key ? reason : text
      }
      /** One labelled fact inside a child or usage row. */
      function metaItem(label, value) {
        return h('span', { className: 'smp-meta' },
          h('span', { className: 'smp-metaLabel' }, label),
          h('span', { className: 'smp-metaValue', title: String(value) }, value))
      }

      /**
       * Call one endpoint of the host half through the owner RPC channel.
       * @param endpoint - Method name registered by index.js.
       * @param payload - JSON-serialisable request body.
       * @param signal - Cancellation of the in-flight request.
       * @returns The host's `value`.
       */
      async function call(endpoint, payload, signal) {
        const connection = appCtx.get('connection')
        if (connection === undefined) throw new Error('host connection is unavailable')
        const deadline = Date.now() + 5000
        while (connection.state?.getSnapshot?.() === 'connecting' && Date.now() < deadline) await sleep(100)
        const result = await connection.rpc.call(CHANNEL, endpoint, payload, signal)
        if (!result.ok) throw new Error(result.error?.message ?? 'request failed')
        return result.value
      }

      /**
       * Project the model catalog into routable groups and a route index.
       * @param catalog - `ModelCatalog` from the host.
       * @returns `{ groups, index }` used by the pool rows and the child selects.
       */
      function flattenCatalog(catalog) {
        const groups = []
        const index = new Map()
        const routable = Array.isArray(catalog?.routableProviders) ? catalog.routableProviders : null
        for (const group of Array.isArray(catalog?.groups) ? catalog.groups : []) {
          if (routable !== null && routable.length > 0 && !routable.includes(group.id)) continue
          const models = (Array.isArray(group.models) ? group.models : []).map((model) => ({
            provider: group.id,
            providerName: group.name || group.id,
            model: model.id,
            modelName: model.name || model.id,
            efforts: (model.reasoning?.efforts ?? []).filter((effort) => typeof effort?.id === 'string'),
            defaultEffort: typeof model.reasoning?.defaultEffort === 'string' ? model.reasoning.defaultEffort : undefined,
          }))
          if (models.length === 0) continue
          groups.push({ id: group.id, name: group.name || group.id, models })
          for (const model of models) index.set(keyOf(model), model)
        }
        return { groups, index }
      }

      const subscribeList = (listener) => appCtx.sessions.list.subscribe(listener)
      const readList = () => appCtx.sessions.list.getSnapshot()
      const refresh = (sessionId) => {
        try { void appCtx.sessions.refreshProjections(sessionId)?.catch?.(() => {}) } catch { /* session gone */ }
      }

      function Glyph() {
        return h('svg', { className: 'smp-triggerIcon', viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' },
          h('path', { d: 'M8 4.5v3M8 7.5 4.5 11M8 7.5l3.5 3.5' }),
          h('circle', { cx: 8, cy: 3.5, r: 1.75, fill: 'currentColor', stroke: 'none' }),
          h('circle', { cx: 3.75, cy: 12, r: 1.75, fill: 'currentColor', stroke: 'none' }),
          h('circle', { cx: 12.25, cy: 12, r: 1.75, fill: 'currentColor', stroke: 'none' }))
      }

      function CloseGlyph() {
        return h('svg', { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' },
          h('path', { d: 'M4.5 4.5l7 7M11.5 4.5l-7 7' }))
      }

      function ErrorStrip({ text, retryText, onRetry }) {
        return h('div', { className: 'smp-error', role: 'alert' },
          h('span', null, text),
          onRetry !== undefined && h('button', { type: 'button', className: 'smp-retry', onClick: onRetry }, retryText))
      }

      /** One catalog model: checkbox plus, when checked, its tier and reasoning effort. */
      function ModelRow({ model, route, tier, onTierChange, disabled, t, update }) {
        const checked = route !== undefined
        const isThis = (other) => other.provider === model.provider && other.model === model.model
        const efforts = model.efforts
        /** Rebuild a route, keeping its fields and dropping empty or unknown ones. */
        const rewrite = (base, patch) => {
          const next = { provider: base.provider, model: base.model }
          const reasoningEffort = 'reasoningEffort' in patch ? patch.reasoningEffort : base.reasoningEffort
          if (typeof reasoningEffort === 'string' && reasoningEffort !== '') next.reasoningEffort = reasoningEffort
          return next
        }
        /** Map the policy's routes, changing only this model. */
        const updateRoutes = (fn) => {
          update((policy) => ({ ...policy, routes: fn(policy.routes) }))
        }
        return h('div', { className: 'smp-row', 'data-checked': checked ? 'true' : 'false' },
          h('label', { className: 'smp-main' },
            h('input', {
              type: 'checkbox', className: 'smp-check', checked, disabled,
              onChange: (event) => {
                if (event.target.checked) {
                  updateRoutes((routes) => [...routes.filter((other) => !isThis(other)), rewrite({ provider: model.provider, model: model.model }, { reasoningEffort: model.defaultEffort })])
                } else {
                  updateRoutes((routes) => routes.filter((other) => !isThis(other)))
                }
              },
            }),
            h('span', { className: 'smp-name' },
              h('span', { className: 'smp-modelName', title: model.modelName }, model.modelName),
              h('span', { className: 'smp-provider', title: model.providerName }, model.providerName))),
          checked && h('select', {
            className: 'smp-select smp-tier', value: isTier(tier) ? tier : '', disabled,
            'aria-label': t('tier.aria', { model: model.modelName }),
            title: t('tier.globalHint'),
            onChange: (event) => {
              // A model's tier is a global setting shared by every session.
              onTierChange(model, event.target.value)
            },
          }, [
            h('option', { key: '', value: '' }, t('tier.none')),
            ...TIER_KEYS.map((tier) => h('option', { key: tier, value: tier }, t(`tier.${tier}`))),
          ]),
          checked && efforts.length > 0 && h('select', {
            className: 'smp-select smp-effort', value: route.reasoningEffort ?? '', disabled, 'aria-label': t('effort.aria', { model: model.modelName }),
            onChange: (event) => {
              const reasoningEffort = event.target.value
              updateRoutes((routes) => routes.map((other) => (isThis(other) ? rewrite(other, { reasoningEffort }) : other)))
            },
          }, [
            // "" keeps the adapter default, so the choice can always be undone.
            h('option', { key: '', value: '' }, t('effort.default')),
            ...efforts.map((effort) => h('option', { key: effort.id, value: effort.id }, effort.name || effort.id)),
          ]),
          checked && efforts.length === 0 && h('span', { className: 'smp-mute' }, t('effort.unsupported')))
      }

      /** One existing child: facts, model/effort switch, and row actions. */
      function ChildRow({ entry, projection, catalog, info, currency, sessionId, t, onDone }) {
        const [busy, setBusy] = useState(false)
        const [error, setError] = useState(null)
        /** The user's pick, shown at once until the session projection confirms it. */
        const [pending, setPending] = useState(null)
        const [notice, setNotice] = useState(null)
        const [prompt, setPrompt] = useState('')
        const ready = projection?.state === 'ready' && catalog.status === 'ready'
        const recorded = ready ? projection.values.modelSelection?.next ?? null : null
        const shown = pending ?? recorded
        const model = shown === null ? undefined : catalog.index.get(keyOf(shown))
        const efforts = model?.efforts ?? []
        const switchable = entry.mode === 'continuable'
        const name = entry.name || entry.label || t('child.unnamed')
        const effortValue = shown?.reasoningEffort ?? model?.defaultEffort ?? ''
        const effortName = efforts.find((effort) => effort.id === effortValue)?.name ?? effortValue
        const labels = { model: t('child.model.aria', { name }), effort: t('child.effort.aria', { name }) }
        const running = (info?.activity ?? entry.activity) === 'running'
        const infoModel = info?.model ?? null
        const metaModel = infoModel !== null
          ? (catalog.index.get(keyOf(infoModel))?.modelName ?? infoModel.model)
          : (model?.modelName ?? shown?.model ?? '—')
        const tierLabel = isTier(info?.tier) ? t(`tier.${info.tier}`) : t('tier.none')
        const stopReason = typeof info?.stopReason === 'string' && info.stopReason !== '' ? info.stopReason : null
        const resumable = info !== null && info !== undefined
          && (info.canUpgrade === true || stopReason === 'max-tokens' || (info.continuable === true && stopReason !== null))

        useEffect(() => {
          if (pending === null) return
          // Give up the optimistic pick when the projection never confirms it.
          const timer = setTimeout(() => { setPending(null) }, PENDING_MS)
          return () => { clearTimeout(timer) }
        }, [pending])
        useEffect(() => {
          if (pending === null || recorded === null) return
          const confirmed = recorded.provider === pending.provider && recorded.model === pending.model
            && (pending.reasoningEffort === undefined || recorded.reasoningEffort === pending.reasoningEffort)
          if (!confirmed) return
          setPending(null)
          setNotice(t('child.switched'))
        }, [pending, recorded, t])
        useEffect(() => {
          if (notice === null) return
          const timer = setTimeout(() => { setNotice(null) }, NOTICE_MS)
          return () => { clearTimeout(timer) }
        }, [notice])

        const select = async (provider, modelId, reasoningEffort) => {
          const choice = { provider, model: modelId, ...(reasoningEffort === '' ? {} : { reasoningEffort }) }
          setBusy(true)
          setError(null)
          setPending(choice)
          try {
            await call('child/select', { childId: entry.id, ...choice })
          } catch (failure) {
            setPending(null)
            setError({ key: 'error.select', message: errorText(failure) })
          } finally {
            setBusy(false)
            onDone()
          }
        }
        const interrupt = () => {
          if (busy) return
          setBusy(true)
          setError(null)
          call('child/interrupt', { childId: entry.id }).then(
            () => { setNotice(t('child.interrupted')); onDone() },
            (failure) => { setError({ key: 'error.interrupt', message: errorText(failure) }); onDone() },
          ).then(() => { setBusy(false) })
        }
        const sendPrompt = () => {
          const content = prompt.trim()
          if (busy || content === '') return
          setBusy(true)
          setError(null)
          call('child/prompt', { childId: entry.id, content, delivery: 'steer' }).then(
            () => { setPrompt(''); setNotice(t('child.prompt.sent')); onDone() },
            (failure) => { setError({ key: 'error.prompt', message: errorText(failure) }) },
          ).then(() => { setBusy(false) })
        }
        const resume = () => {
          if (busy) return
          setBusy(true)
          setError(null)
          call('child/resume', { sessionId, childId: entry.id }).then(
            (value) => {
              const tier = isTier(value?.tier) ? ` · ${t(`tier.${value.tier}`)}` : ''
              setNotice(`${t('child.resumed')}${tier}`)
              onDone()
            },
            (failure) => { setError({ key: 'error.resume', message: errorText(failure) }); onDone() },
          ).then(() => { setBusy(false) })
        }
        const openChild = () => {
          try {
            const workspace = appCtx.uiWorkspace ?? appCtx.get?.('uiWorkspace')
            if (workspace === undefined || workspace === null || typeof workspace.openSession !== 'function') throw new Error('uiWorkspace.openSession is unavailable')
            const result = workspace.openSession({ sessionId: entry.id })
            if (result !== undefined && result !== null && typeof result.catch === 'function') {
              result.catch((failure) => { setError({ key: 'error.open', message: errorText(failure) }) })
            }
          } catch (failure) {
            setError({ key: 'error.open', message: errorText(failure) })
          }
        }
        const modelSelect = h('select', {
          className: 'smp-select smp-childModel', value: shown === null ? '' : keyOf(shown), disabled: busy || shown === null,
          'aria-label': labels.model,
          onChange: (event) => {
            const picked = catalog.index.get(event.target.value)
            if (picked !== undefined) void select(picked.provider, picked.model, picked.defaultEffort ?? '')
          },
        },
        shown === null && h('option', { value: '' }, t('status.loading')),
        shown !== null && model === undefined && h('option', { value: keyOf(shown) }, `${shown.model} · ${t('catalog.unavailable')}`),
        catalog.groups.map((group) => h('optgroup', { key: group.id, label: group.name },
          group.models.map((option) => h('option', { key: option.model, value: keyOf(option) }, option.modelName)))))
        const effortSelect = shown !== null && model !== undefined && efforts.length > 0
          ? h('select', {
            className: 'smp-select smp-childEffort', value: effortValue, disabled: busy, 'aria-label': labels.effort,
            onChange: (event) => { void select(shown.provider, shown.model, event.target.value) },
          }, [
            h('option', { key: '', value: '' }, t('effort.default')),
            ...efforts.map((effort) => h('option', { key: effort.id, value: effort.id }, effort.name || effort.id)),
          ])
          : null
        const controls = switchable
          ? h('div', { className: 'smp-childControls' }, modelSelect, effortSelect)
          : h('div', { className: 'smp-childControls' },
            h('span', { className: 'smp-mute', title: shown?.model }, shown === null ? t('status.loading') : `${model?.modelName ?? shown.model}${effortValue === '' ? '' : ` · ${effortName}`}`),
            h('span', { className: 'smp-mute' }, t('child.fixed')))
        return h('div', { className: 'smp-child', 'data-child-id': entry.id },
          h('div', { className: 'smp-childHead' },
            h('span', { className: 'smp-dot', 'data-running': running ? 'true' : 'false', 'aria-hidden': 'true' }),
            h('span', { className: 'smp-childName', title: name }, name),
            h('span', { className: 'smp-status' }, t(running ? 'child.running' : 'child.inactive')),
            stopReason !== null && h('span', { className: 'smp-badge' }, stopLabel(t, stopReason)),
            busy && h('span', { className: 'smp-spinner', role: 'status', 'aria-label': t('status.saving') }),
            notice !== null && !busy && h('span', { className: 'smp-notice', role: 'status' }, notice)),
          h('div', { className: 'smp-childMeta' },
            metaItem(t('child.meta.model'), metaModel),
            metaItem(t('child.meta.tier'), tierLabel),
            metaItem(t('child.meta.tokens'), formatNumber(totalTokens(info?.tokens))),
            metaItem(t('child.meta.cost'), formatCost(info?.cost, currency)),
            metaItem(t('child.meta.duration'), formatDuration(info?.durationMs))),
          controls,
          h('div', { className: 'smp-childActions' },
            h('button', { type: 'button', className: 'smp-button smp-small smp-childOpen', disabled: busy, onClick: openChild }, t('child.open')),
            running && h('button', { type: 'button', className: 'smp-button smp-small smp-childInterrupt', disabled: busy, onClick: interrupt }, t('child.interrupt')),
            resumable && h('button', { type: 'button', className: 'smp-button smp-small smp-childResume', disabled: busy, onClick: resume }, t('child.resume'))),
          h('div', { className: 'smp-childPrompt' },
            h('input', {
              type: 'text', className: 'smp-input smp-childPromptInput', value: prompt, placeholder: t('child.prompt.placeholder'), disabled: busy,
              'aria-label': t('child.prompt.aria', { name }),
              onChange: (event) => { setPrompt(event.target.value) },
              onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); sendPrompt() } },
            }),
            h('button', { type: 'button', className: 'smp-button smp-small smp-childPromptSend', disabled: busy || prompt.trim() === '', onClick: sendPrompt }, t('child.prompt.send'))),
          error !== null && h('div', { className: 'smp-error', role: 'alert' }, t(error.key, { message: error.message })))
      }

      /** One row of the usage tab: the per-child breakdown. */
      function UsageRow({ child, catalog, currency, t }) {
        const name = child.name || t('child.unnamed')
        const stopReason = typeof child.stopReason === 'string' && child.stopReason !== '' ? child.stopReason : null
        const activity = child.activity === 'running'
        const modelLabel = child.model === null || child.model === undefined
          ? '—'
          : (catalog.index.get(keyOf(child.model))?.modelName ?? child.model.model)
        const tierLabel = isTier(child.tier) ? t(`tier.${child.tier}`) : t('tier.none')
        return h('div', { className: 'smp-usageRow', 'data-child-id': child.childId },
          h('div', { className: 'smp-usageHead' },
            h('span', { className: 'smp-dot', 'data-running': activity ? 'true' : 'false', 'aria-hidden': 'true' }),
            h('span', { className: 'smp-usageName', title: name }, name),
            h('span', { className: 'smp-status' }, t(activity ? 'child.running' : 'child.inactive')),
            stopReason !== null && h('span', { className: 'smp-badge' }, stopLabel(t, stopReason))),
          h('div', { className: 'smp-childMeta' },
            metaItem(t('child.meta.model'), modelLabel),
            metaItem(t('child.meta.tier'), tierLabel),
            metaItem(t('child.meta.tokens'), formatNumber(totalTokens(child.tokens))),
            metaItem(t('child.meta.cost'), formatCost(child.cost, currency)),
            metaItem(t('child.meta.duration'), formatDuration(child.durationMs))))
      }

      /**
       * The popover: a budget banner, three tabs (pool, children, usage) and the
       * team fallback. All pool state lives in `PoolButton`, so the chip and the
       * panel can never disagree.
       */
      function PoolPanel({ id, anchorStyle, sessionId, triggerRef, t, onClose, pool, teamOn, teamBusy, teamError, onEnableTeam }) {
        const panelRef = useRef(null)
        const [tab, setTab] = useState('pool')
        const [catalog, setCatalog] = useState({ status: 'loading', groups: [], index: new Map(), error: null })
        const [usage, setUsage] = useState({ status: 'loading', value: null, error: null })
        const [price, setPrice] = useState({ status: 'loading', values: {}, currency: null, error: null })
        const [priceDraft, setPriceDraft] = useState({})
        const [settings, setSettings] = useState({ status: 'loading', presets: [], newSession: null, currency: null, tiers: {}, busy: false, error: null })
        const [presetName, setPresetName] = useState('')
        const [presetSelected, setPresetSelected] = useState('')
        const [presetNotice, setPresetNotice] = useState(null)
        const [budgetDraft, setBudgetDraft] = useState({ tokens: null, money: null })
        const [currencyDraft, setCurrencyDraft] = useState(null)
        const list = useSyncExternalStore(subscribeList, readList)
        const { policy, load, loadError, saving, saveError, save, reload } = pool

        const loadCatalog = useCallback((signal) => {
          setCatalog((previous) => ({ ...previous, status: 'loading', error: null }))
          call('catalog', {}, signal).then(
            (value) => { setCatalog({ status: 'ready', error: null, ...flattenCatalog(value) }) },
            (failure) => { if (signal?.aborted) return; setCatalog((previous) => ({ ...previous, status: 'error', error: errorText(failure) })) },
          )
        }, [])
        useEffect(() => {
          const controller = new AbortController()
          loadCatalog(controller.signal)
          return () => { controller.abort() }
        }, [loadCatalog])

        const loadUsage = useCallback((signal) => {
          call('usage/get', { sessionId }, signal).then(
            (value) => { if (signal?.aborted) return; setUsage({ status: 'ready', value, error: null }) },
            (failure) => { if (signal?.aborted) return; setUsage((previous) => ({ status: 'error', value: previous.value, error: errorText(failure) })) },
          )
        }, [sessionId])
        const refreshChildren = useCallback(() => {
          refresh(sessionId)
          const parent = readList().projectionsBySession[sessionId]
          for (const entry of parent?.values?.subagentCatalog ?? []) refresh(entry.id)
        }, [sessionId])
        useEffect(() => {
          const controller = new AbortController()
          refreshChildren()
          loadUsage(controller.signal)
          const timer = setInterval(() => { refreshChildren(); loadUsage() }, REFRESH_MS)
          return () => { controller.abort(); clearInterval(timer) }
        }, [refreshChildren, loadUsage])
        const refreshAll = useCallback(() => { refreshChildren(); loadUsage() }, [refreshChildren, loadUsage])

        const loadPrice = useCallback((signal) => {
          setPrice((previous) => ({ ...previous, status: 'loading', error: null }))
          call('price/get', {}, signal).then(
            (value) => { if (signal?.aborted) return; setPrice({ status: 'ready', values: value?.prices ?? {}, currency: value?.currency ?? null, error: null }) },
            (failure) => { if (signal?.aborted) return; setPrice((previous) => ({ ...previous, status: 'error', error: errorText(failure) })) },
          )
        }, [])
        useEffect(() => {
          const controller = new AbortController()
          loadPrice(controller.signal)
          call('settings/get', {}, controller.signal).then(
            (value) => {
              if (controller.signal.aborted) return
              setSettings({
                status: 'ready', busy: false, error: null, presets: Array.isArray(value?.presets) ? value.presets : [],
                newSession: value?.newSession ?? null, currency: typeof value?.currency === 'string' ? value.currency : null,
                tiers: normalizeTierMap(value?.tiers),
              })
            },
            (failure) => {
              if (controller.signal.aborted) return
              setSettings((previous) => ({ ...previous, status: 'error', error: errorText(failure) }))
            },
          )
          return () => { controller.abort() }
        }, [loadPrice])

        useEffect(() => {
          if (presetNotice === null) return
          const timer = setTimeout(() => { setPresetNotice(null) }, NOTICE_MS)
          return () => { clearTimeout(timer) }
        }, [presetNotice])

        /** Persist one partial `settings/set` patch and fold the reply back in. */
        const patchSettings = useCallback(async (payload) => {
          setSettings((previous) => ({ ...previous, busy: true, error: null }))
          try {
            const value = await call('settings/set', payload)
            setSettings((previous) => ({
              ...previous, status: 'ready', busy: false, error: null,
              presets: Array.isArray(value?.presets) ? value.presets : previous.presets,
              newSession: value !== null && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'newSession') ? (value.newSession ?? null) : previous.newSession,
              currency: typeof value?.currency === 'string' ? value.currency : previous.currency,
              tiers: value !== null && typeof value === 'object' && value.tiers !== undefined ? normalizeTierMap(value.tiers) : previous.tiers,
            }))
            return value
          } catch (failure) {
            setSettings((previous) => ({ ...previous, busy: false, error: errorText(failure) }))
            throw failure
          }
        }, [])

        useEffect(() => {
          const onKey = (event) => {
            if (event.key !== 'Escape') return
            event.stopPropagation()
            onClose(true)
          }
          const onPointer = (event) => {
            if (panelRef.current?.contains(event.target) === true) return
            // The trigger toggles itself; let its click land.
            if (triggerRef.current?.contains(event.target) === true) return
            onClose(false)
          }
          document.addEventListener('keydown', onKey, true)
          document.addEventListener('pointerdown', onPointer)
          panelRef.current?.focus()
          return () => {
            document.removeEventListener('keydown', onKey, true)
            document.removeEventListener('pointerdown', onPointer)
          }
        }, [onClose, triggerRef])

        /** Tabbing out of the portaled dialog closes it, like the built-in model menu. */
        const onFocusOut = (event) => {
          const next = event.relatedTarget
          if (!(next instanceof Node)) return
          if (panelRef.current?.contains(next) || triggerRef.current?.contains(next)) return
          onClose(false)
        }

        const parent = list.projectionsBySession[sessionId]
        const entries = parent?.state === 'ready' ? (parent.values.subagentCatalog ?? []).filter((entry) => entry.mode !== 'external') : []
        const ready = load === 'ready' && catalog.status === 'ready'
        const editable = load === 'ready' && !saving
        const routes = policy.routes
        const usageChildren = Array.isArray(usage.value?.children) ? usage.value.children : []
        const childInfo = new Map(usageChildren.map((child) => [child.childId, child]))
        const currency = settings.currency ?? price.currency ?? usage.value?.currency ?? '¥'
        const totals = usage.value?.totals ?? null
        const budget = policy.budget

        // Models offered in the price editor: checked routes, used models and priced models.
        const priceModels = []
        const seenModels = new Set()
        const addPriceModel = (provider, model) => {
          if (typeof provider !== 'string' || typeof model !== 'string') return
          const key = `${provider}::${model}`
          if (seenModels.has(key)) return
          seenModels.add(key)
          priceModels.push({ key, label: catalog.index.get(key)?.modelName ?? model })
        }
        for (const route of routes) addPriceModel(route.provider, route.model)
        for (const child of usageChildren) {
          if (child?.model !== null && child?.model !== undefined) addPriceModel(child.model.provider, child.model.model)
        }
        for (const key of Object.keys(price.values)) {
          const sep = key.indexOf('::')
          if (sep > 0) addPriceModel(key.slice(0, sep), key.slice(sep + 2))
        }

        // Budget banner: shown when usage crossed a limit or the mode is block.
        let banner = null
        if (budget !== null) {
          const usedTokens = totalTokens(totals)
          const usedCost = typeof totals?.cost === 'number' ? totals.cost : null
          const overTokens = typeof budget.tokens === 'number' && usedTokens !== null && usedTokens >= budget.tokens
          const overMoney = typeof budget.money === 'number' && usedCost !== null && usedCost >= budget.money
          const exceeded = overTokens || overMoney
          if (exceeded || budget.mode === 'block') {
            const parts = []
            if (typeof budget.tokens === 'number') parts.push(t('budget.tokensDetail', { used: formatNumber(usedTokens ?? 0), limit: formatNumber(budget.tokens) }))
            if (typeof budget.money === 'number') parts.push(t('budget.moneyDetail', { used: formatCost(usedCost, currency), limit: formatCost(budget.money, currency) }))
            const detail = parts.join(' · ')
            const text = detail === '' ? t('budget.blockNoLimit') : t(budget.mode === 'block' ? 'budget.block' : 'budget.over', { detail })
            banner = h('div', { className: 'smp-banner', 'data-tone': budget.mode === 'block' ? 'error' : 'warn', role: 'status' }, text)
          }
        }

        const missing = ready ? routes.filter((route) => !catalog.index.has(keyOf(route))) : []
        const clear = h('button', {
          type: 'button', className: 'smp-button smp-headerClear', disabled: !editable || routes.length === 0,
          onClick: () => { save((previous) => ({ ...previous, routes: [] })) },
        }, t('action.clear'))

        // ------------------------------------------------------------ presets
        const applyPresetById = (id) => {
          const preset = settings.presets.find((item) => item.id === id)
          if (preset === undefined || preset.config === undefined || preset.config === null) return
          save((previous) => normalizePolicy({ ...previous, ...preset.config }))
          setPresetSelected(id)
          setPresetNotice(t('preset.appliedNotice'))
        }
        const applyPreset = () => { applyPresetById(presetSelected) }
        /**
         * A tier button selects every catalog model assigned to that tier in
         * the global map, then makes the tier the default for unnamed tasks.
         * When the tier has no models yet, keep the current selection.
         */
        const applyTier = (tier) => {
          save((previous) => {
            const found = []
            if (catalog.status === 'ready') {
              for (const group of catalog.groups) {
                for (const model of group.models) {
                  if (settings.tiers[keyOf(model)] !== tier) continue
                  const existing = previous.routes.find((route) => keyOf(route) === keyOf(model))
                  const route = existing ?? normalizeRoute({ provider: model.provider, model: model.model, reasoningEffort: model.defaultEffort })
                  if (route !== null) found.push(route)
                }
              }
            } else {
              for (const [key, value] of Object.entries(settings.tiers)) {
                if (value !== tier) continue
                const sep = key.indexOf('::')
                if (sep <= 0) continue
                const existing = previous.routes.find((route) => keyOf(route) === key)
                found.push(existing ?? { provider: key.slice(0, sep), model: key.slice(sep + 2) })
              }
            }
            return {
              ...previous,
              routes: found.length > 0 ? found : previous.routes,
              assign: 'tier-first',
              defaultTier: tier,
            }
          })
        }
        const savePreset = async () => {
          const name = presetName.trim()
          if (name === '' || settings.busy) return
          const id = `preset-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
          const preset = { id, name, config: policyWithoutVersion(policy) }
          try {
            await patchSettings({ presets: [...settings.presets, preset] })
            setPresetName('')
            setPresetSelected(id)
            setPresetNotice(t('preset.savedNotice'))
          } catch { /* the settings error strip shows the message */ }
        }
        const selectedPreset = settings.presets.find((item) => item.id === presetSelected)
        const deletePreset = async () => {
          if (selectedPreset === undefined || settings.busy) return
          try {
            await patchSettings({ presets: settings.presets.filter((item) => item.id !== selectedPreset.id) })
            setPresetSelected('')
            setPresetNotice(t('preset.deletedNotice'))
          } catch { /* the settings error strip shows the message */ }
        }
        const setDefaultPreset = async () => {
          if (settings.busy) return
          const preset = settings.presets.find((item) => item.id === presetSelected)
          const config = preset !== undefined && preset.config !== undefined && preset.config !== null ? preset.config : policyWithoutVersion(policy)
          try { await patchSettings({ newSession: config }) } catch { /* shown by the error strip */ }
        }
        const clearDefaultPreset = async () => {
          if (settings.busy) return
          try { await patchSettings({ newSession: null }) } catch { /* shown by the error strip */ }
        }

        // ------------------------------------------------------------ price helpers
        const priceText = (key, field) => {
          const draft = priceDraft[key]
          if (draft !== undefined && draft[field] !== undefined) return draft[field]
          const entry = price.values[key]
          const value = entry === undefined || entry === null ? undefined : entry[field]
          return value === undefined || value === null ? '' : String(value)
        }
        const changePrice = (key, field, raw) => {
          setPriceDraft((previous) => ({ ...previous, [key]: { ...(previous[key] ?? {}), [field]: raw } }))
          const sep = key.indexOf('::')
          const payload = { provider: key.slice(0, sep), model: key.slice(sep + 2) }
          for (const name of PRICE_FIELDS) payload[name] = parsePrice(name === field ? raw : priceText(key, name))
          call('price/set', payload).then(
            (value) => {
              setPrice({ status: 'ready', values: value?.prices ?? {}, currency: value?.currency ?? null, error: null })
              // Costs and the "unpriced" note follow the host's usage projection, so refresh it.
              loadUsage()
            },
            (failure) => { setPrice((previous) => ({ ...previous, error: errorText(failure) })) },
          )
        }
        const commitCurrency = () => {
          if (currencyDraft === null) return
          const next = currencyDraft.trim()
          setCurrencyDraft(null)
          if (next === '' || next === currency) return
          patchSettings({ currency: next }).catch(() => { /* shown by the settings error strip */ })
        }
        /** Set or clear one model's tier globally; roll the map back if the write fails. */
        const changeTier = (model, tier) => {
          const key = keyOf(model)
          const previous = settings.tiers
          const next = { ...previous }
          if (isTier(tier)) next[key] = tier
          else delete next[key]
          setSettings((state) => ({ ...state, tiers: next, error: null }))
          patchSettings({ tiers: next }).catch(() => {
            setSettings((state) => ({ ...state, tiers: previous }))
          })
        }

        // ------------------------------------------------------------ pool tab
        const poolContent = () => {
          const hint = (() => {
            if (routes.length === 0) return t('hint.none')
            if (policy.assign === 'round-robin') return t(routes.length === 1 ? 'hint.one' : 'hint.many')
            const tier = t(`tier.${policy.defaultTier}`)
            const count = routes.filter((route) => settings.tiers[keyOf(route)] === policy.defaultTier).length
            if (count === 0) return t('hint.tierEmpty', { tier })
            return t('hint.tierFirst', { tier, count })
          })()
          const presets = settings.presets
          const hasPresets = presets.length > 0
          return h('div', { className: 'smp-tabPanel', 'data-tab': 'pool', id: 'pool-panel', role: 'tabpanel', 'aria-labelledby': 'pool-tab' },
            load === 'error' && h(ErrorStrip, { text: t('error.pool', { message: loadError }), retryText: t('action.retry'), onRetry: () => { reload() } }),
            load === 'loading' && h('div', { className: 'smp-empty', role: 'status' }, t('status.pool')),
            load === 'ready' && h('div', { className: 'smp-sectionTitle', role: 'heading', 'aria-level': 2 }, h('span', null, t('section.policy'))),
            load === 'ready' && h('div', { className: 'smp-policy' },
              h('div', { className: 'smp-policyRow' },
                h('span', { className: 'smp-policyLabel' }, t('policy.label')),
                h('select', {
                  className: 'smp-select smp-policyDefault', value: policy.defaultTier, disabled: !editable, 'aria-label': t('policy.default.aria'),
                  onChange: (event) => { const value = event.target.value; save((previous) => ({ ...previous, defaultTier: value })) },
                }, TIER_KEYS.map((tier) => h('option', { key: tier, value: tier }, t(`tier.${tier}`))))),
              h('div', { className: 'smp-policyRow' },
                h('span', { className: 'smp-policyLabel' }, t('assign.aria')),
                h('div', { className: 'smp-seg', role: 'group', 'aria-label': t('assign.aria') },
                  ASSIGN_KEYS.map((value) => h('button', {
                    key: value, type: 'button', className: 'smp-segButton smp-assign', 'data-value': value,
                    'data-active': policy.assign === value ? 'true' : 'false', 'aria-pressed': policy.assign === value, disabled: !editable,
                    onClick: () => { save((previous) => ({ ...previous, assign: value })) },
                  }, t(`assign.${value}`))))),
              h('div', { className: 'smp-policyRow' },
                h('span', { className: 'smp-policyLabel' }, t('fork.label')),
                h('div', { className: 'smp-seg', role: 'group', 'aria-label': t('fork.aria') },
                  FORK_KEYS.map((value) => h('button', {
                    key: value, type: 'button', className: 'smp-segButton smp-fork', 'data-value': value,
                    'data-active': policy.fork === value ? 'true' : 'false', 'aria-pressed': policy.fork === value, disabled: !editable,
                    onClick: () => { save((previous) => ({ ...previous, fork: value })) },
                  }, t(`fork.${value}`)))))),
            load === 'ready' && h('div', { className: 'smp-sectionTitle', role: 'heading', 'aria-level': 2 }, h('span', null, t('section.presets'))),
            load === 'ready' && h('div', { className: 'smp-presets' },
              h('div', { className: 'smp-presetBuiltins' },
                TIER_KEYS.map((tier) => h('button', {
                  key: tier, type: 'button', className: 'smp-button smp-presetBuiltin', 'data-tier': tier, disabled: !editable,
                  title: t('preset.builtin.aria', { tier: t(`tier.${tier}`) }),
                  onClick: () => { applyTier(tier) },
                }, t(`preset.builtin.${tier}`)))),
              hasPresets && h('div', { className: 'smp-presetQuicks' },
                presets.map((item) => h('button', {
                  key: item.id, type: 'button', className: 'smp-button smp-presetQuick', 'data-preset-id': item.id,
                  disabled: !editable || settings.busy, title: t('preset.quick.aria', { name: item.name }),
                  onClick: () => { applyPresetById(item.id) },
                }, item.name))),
              h('div', { className: 'smp-presetRow' },
                h('select', {
                  className: 'smp-select smp-presetSelect', value: hasPresets && presets.some((item) => item.id === presetSelected) ? presetSelected : '',
                  disabled: settings.status !== 'ready' || !hasPresets, 'aria-label': t('preset.select.aria'),
                  onChange: (event) => { setPresetSelected(event.target.value) },
                },
                [h('option', { key: '', value: '' }, t('preset.none')), ...presets.map((item) => h('option', { key: item.id, value: item.id }, item.name))]),
                h('button', {
                  type: 'button', className: 'smp-button smp-presetApply',
                  disabled: !editable || settings.busy || !presets.some((item) => item.id === presetSelected),
                  onClick: applyPreset,
                }, t('preset.apply')),
                h('button', {
                  type: 'button', className: 'smp-button smp-presetDelete',
                  disabled: !editable || settings.busy || selectedPreset === undefined,
                  'aria-label': selectedPreset === undefined ? t('preset.delete') : t('preset.deleteAria', { name: selectedPreset.name }),
                  onClick: () => { void deletePreset() },
                }, t('preset.delete'))),
              h('div', { className: 'smp-presetRow' },
                h('input', {
                  type: 'text', className: 'smp-input smp-presetName', value: presetName, placeholder: t('preset.name.placeholder'),
                  disabled: settings.status !== 'ready',
                  onChange: (event) => { setPresetName(event.target.value) },
                  onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); void savePreset() } },
                }),
                h('button', {
                  type: 'button', className: 'smp-button smp-presetSave',
                  disabled: settings.status !== 'ready' || settings.busy || presetName.trim() === '',
                  onClick: () => { void savePreset() },
                }, t('preset.save'))),
              h('div', { className: 'smp-presetRow' },
                h('button', {
                  type: 'button', className: 'smp-button smp-presetDefault', disabled: settings.status !== 'ready' || settings.busy,
                  onClick: () => { void setDefaultPreset() },
                }, t('preset.default')),
                settings.newSession !== null && settings.newSession !== undefined && h('button', {
                  type: 'button', className: 'smp-button smp-presetDefaultClear', disabled: settings.status !== 'ready' || settings.busy,
                  onClick: () => { void clearDefaultPreset() },
                }, t('preset.clearDefault'))),
              settings.newSession !== null && settings.newSession !== undefined && h('p', { className: 'smp-note' }, t('preset.defaultOn')),
              settings.error !== null && h(ErrorStrip, { text: t('error.settings', { message: settings.error }) }),
              presetNotice !== null && h('p', { className: 'smp-note', role: 'status' }, presetNotice)),
            load === 'ready' && h('div', { className: 'smp-sectionTitle', role: 'heading', 'aria-level': 2 },
              h('span', null, t('section.models')),
              h('span', { className: 'smp-sectionMeta' }, load === 'ready' ? (routes.length > 0 ? t('selected.count', { count: routes.length }) : t('trigger.value.default')) : '')),
            catalog.status === 'loading' && h('div', { className: 'smp-empty', role: 'status' }, t('status.loading')),
            catalog.status === 'error' && h(ErrorStrip, { text: t('error.load', { message: catalog.error }), retryText: t('action.retry'), onRetry: () => { loadCatalog() } }),
            catalog.status === 'ready' && catalog.groups.length === 0 && h('div', { className: 'smp-empty', role: 'status' }, t('catalog.empty')),
            ready && catalog.groups.map((group) => h('div', { key: group.id, className: 'smp-group' },
              h('div', { className: 'smp-groupName' }, group.name),
              group.models.map((model) => h(ModelRow, {
                key: model.model, model, disabled: !editable, t, update: save,
                tier: settings.tiers[keyOf(model)], onTierChange: changeTier,
                route: routes.find((route) => route.provider === model.provider && route.model === model.model),
              })))),
            ready && missing.map((route) => h('div', { className: 'smp-empty', key: `missing:${keyOf(route)}` }, t('pool.unavailable', { name: `${route.provider}/${route.model}` }))),
            load === 'ready' && h('div', { className: 'smp-hint', 'data-tone': routes.length > 0 ? 'active' : 'muted' }, hint))
        }

        // ------------------------------------------------------------ children tab
        const childrenContent = () => h('div', { className: 'smp-tabPanel', 'data-tab': 'children', id: 'children-panel', role: 'tabpanel', 'aria-labelledby': 'children-tab' },
          load === 'ready' && h('div', { className: 'smp-sectionTitle', role: 'heading', 'aria-level': 2 },
            h('span', null, t('section.children')),
            h('span', { className: 'smp-sectionMeta' }, String(entries.length))),
          load === 'ready' && h('div', { className: 'smp-policyRow smp-autoRow' },
            h('span', { className: 'smp-policyLabel' }, t('autoUpgrade.label')),
            h('div', { className: 'smp-seg', role: 'group', 'aria-label': t('autoUpgrade.aria') },
              AUTO_UPGRADE_KEYS.map((value) => h('button', {
                key: value, type: 'button', className: 'smp-segButton smp-autoUpgrade', 'data-value': value,
                'data-active': policy.autoUpgrade === value ? 'true' : 'false', 'aria-pressed': policy.autoUpgrade === value, disabled: !editable,
                onClick: () => { save((previous) => ({ ...previous, autoUpgrade: value })) },
              }, t(value === 'off' ? 'autoUpgrade.off' : 'autoUpgrade.resume'))))),
          usage.status === 'error' && h(ErrorStrip, { text: t('error.usage', { message: usage.error }), retryText: t('action.retry'), onRetry: () => { loadUsage() } }),
          load === 'loading' && h('div', { className: 'smp-empty', role: 'status' }, t('status.pool')),
          load === 'ready' && entries.length === 0 && h('div', { className: 'smp-empty', role: 'status' }, t('children.none')),
          load === 'ready' && entries.map((entry) => h(ChildRow, {
            key: entry.id, entry, projection: list.projectionsBySession[entry.id], catalog, info: childInfo.get(entry.id) ?? null,
            currency, sessionId, t, onDone: refreshAll,
          })),
          load === 'ready' && entries.length > 0 && h('p', { className: 'smp-note' }, t('children.hint')),
          load === 'ready' && h('div', { className: 'smp-hint', 'data-tone': directToolHintTone(policy.autoUpgrade) },
            t(policy.autoUpgrade === 'resume' ? 'autoUpgrade.hintResume' : 'autoUpgrade.hintOff')))

        // ------------------------------------------------------------ usage tab
        const usageContent = () => {
          const usedTokens = totalTokens(totals)
          const cost = typeof totals?.cost === 'number' ? totals.cost : null
          const rate = typeof totals?.cacheHitRate === 'number' ? totals.cacheHitRate : null
          const priced = usage.value?.priced !== false && cost !== null
          const budgetModeValue = budget === null ? 'off' : (budget.mode ?? 'warn')
          const limitText = (field) => {
            if (budgetDraft[field] !== null) return budgetDraft[field]
            const value = budget === null ? undefined : budget[field]
            return value === undefined || value === null ? '' : String(value)
          }
          const changeLimit = (field, raw) => {
            setBudgetDraft((previous) => ({ ...previous, [field]: raw }))
            const num = raw.trim() === '' ? undefined : Number(raw)
            const limit = num !== undefined && Number.isFinite(num) && num > 0 ? num : undefined
            save((previous) => ({
              ...previous,
              budget: normalizeBudget({ ...(previous.budget ?? { mode: 'warn' }), [field]: limit }),
            }))
          }
          const commitLimit = (field) => { setBudgetDraft((previous) => ({ ...previous, [field]: null })) }
          const changeMode = (mode) => {
            save((previous) => {
              if (mode === 'off') return { ...previous, budget: null }
              return { ...previous, budget: normalizeBudget({ ...(previous.budget ?? {}), mode }) }
            })
          }
          return h('div', { className: 'smp-tabPanel', 'data-tab': 'usage', id: 'usage-panel', role: 'tabpanel', 'aria-labelledby': 'usage-tab' },
            usage.status === 'error' && h(ErrorStrip, { text: t('error.usage', { message: usage.error }), retryText: t('action.retry'), onRetry: () => { loadUsage() } }),
            h('div', { className: 'smp-sectionTitle', role: 'heading', 'aria-level': 2 }, h('span', null, t('section.usage'))),
            usage.status === 'loading' && usage.value === null && h('div', { className: 'smp-empty', role: 'status' }, t('status.usage')),
            h('div', { className: 'smp-usageTotals', 'aria-label': t('usage.totals.aria') },
              h('div', { className: 'smp-usageCell' },
                h('span', { className: 'smp-usageLabel' }, t('usage.tokens')),
                h('span', { className: 'smp-usageValue' }, formatNumber(usedTokens))),
              h('div', { className: 'smp-usageCell' },
                h('span', { className: 'smp-usageLabel' }, t('usage.cost')),
                h('span', { className: 'smp-usageValue' }, formatCost(cost, currency))),
              h('div', { className: 'smp-usageCell' },
                h('span', { className: 'smp-usageLabel' }, t('usage.cache')),
                h('span', { className: 'smp-usageValue' }, formatRate(rate)))),
            usage.value !== null && !priced && h('div', { className: 'smp-hint', 'data-tone': 'active' }, t('usage.unpriced')),
            h('div', { className: 'smp-sectionTitle', role: 'heading', 'aria-level': 2 },
              h('span', null, t('section.usageRows')),
              usageChildren.length > 0 && h('span', { className: 'smp-sectionMeta' }, String(usageChildren.length))),
            usageChildren.length === 0 && usage.value !== null && h('div', { className: 'smp-empty', role: 'status' }, t('usage.none')),
            usageChildren.map((child) => h(UsageRow, { key: child.childId, child, catalog, currency, t })),
            h('div', { className: 'smp-sectionTitle', role: 'heading', 'aria-level': 2 }, h('span', null, t('section.budget'))),
            h('div', { className: 'smp-budget' },
              h('div', { className: 'smp-policyRow' },
                h('span', { className: 'smp-policyLabel' }, t('budget.mode')),
                h('select', {
                  className: 'smp-select smp-budgetMode', value: budgetModeValue, disabled: !editable,
                  onChange: (event) => { changeMode(event.target.value) },
                }, BUDGET_MODES.map((mode) => h('option', { key: mode, value: mode }, t(`budget.mode.${mode}`))))),
              h('div', { className: 'smp-policyRow' },
                h('label', { className: 'smp-policyLabel smp-budgetField' }, h('span', null, t('budget.tokens')),
                  h('input', {
                    type: 'number', min: '0', step: '1', className: 'smp-input smp-budgetTokens', value: limitText('tokens'),
                    placeholder: t('budget.placeholder'), disabled: !editable,
                    onChange: (event) => { changeLimit('tokens', event.target.value) },
                    onBlur: () => { commitLimit('tokens') },
                  })),
                h('label', { className: 'smp-policyLabel smp-budgetField' }, h('span', null, t('budget.money')),
                  h('input', {
                    type: 'number', min: '0', step: '0.01', className: 'smp-input smp-budgetMoney', value: limitText('money'),
                    placeholder: t('budget.placeholder'), disabled: !editable,
                    onChange: (event) => { changeLimit('money', event.target.value) },
                    onBlur: () => { commitLimit('money') },
                  }))),
              h('p', { className: 'smp-note' }, t('budget.hint'))),
            h('div', { className: 'smp-sectionTitle', role: 'heading', 'aria-level': 2 }, h('span', null, t('section.price'))),
            price.status === 'loading' && h('div', { className: 'smp-empty', role: 'status' }, t('status.loading')),
            price.status === 'error' && h(ErrorStrip, { text: t('error.price', { message: price.error }), retryText: t('action.retry'), onRetry: () => { loadPrice() } }),
            h('div', { className: 'smp-currencyRow' },
              h('label', { className: 'smp-policyLabel' }, h('span', null, t('price.currency')),
                h('input', {
                  type: 'text', className: 'smp-input smp-currency', value: currencyDraft !== null ? currencyDraft : currency,
                  disabled: price.status !== 'ready' && settings.status !== 'ready',
                  onChange: (event) => { setCurrencyDraft(event.target.value) },
                  onBlur: commitCurrency,
                  onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); commitCurrency() } },
                }))),
            price.status === 'ready' && price.error !== null && h(ErrorStrip, { text: t('error.priceSave', { message: price.error }) }),
            priceModels.length === 0 && price.status === 'ready' && h('div', { className: 'smp-empty' }, t('price.none')),
            priceModels.map((item) => h('div', { key: item.key, className: 'smp-priceRow', 'data-key': item.key },
              h('div', { className: 'smp-priceName', title: item.key }, item.label),
              h('div', { className: 'smp-priceFields' },
                PRICE_FIELDS.map((field) => h('label', { key: field, className: 'smp-priceField' },
                  h('span', { className: 'smp-priceLabel' }, t(`price.${field}`)),
                  h('input', {
                    type: 'number', min: '0', step: '0.01', className: 'smp-input smp-priceInput', 'data-field': field, 'data-key': item.key,
                    value: priceText(item.key, field), placeholder: '0',
                    'aria-label': t('price.aria', { model: item.label, field: t(`price.${field}`) }),
                    onChange: (event) => { changePrice(item.key, field, event.target.value) },
                  })))))),
            h('p', { className: 'smp-note' }, t('price.hint')))
        }

        return h('div', {
          ref: panelRef, id, className: 'smp-panel', style: anchorStyle, role: 'dialog', 'aria-label': t('title'), tabIndex: -1,
          'aria-busy': saving ? 'true' : 'false', onFocusOut,
        },
        h('div', { className: 'smp-header' },
          h('span', { className: 'smp-title' }, t('title')),
          h('div', { className: 'smp-headerActions' },
            teamOn && tab === 'pool' && clear,
            h('button', { type: 'button', className: 'smp-iconButton', 'aria-label': t('action.close'), onClick: () => { onClose(true) } }, h(CloseGlyph, null)))),
        h('p', { className: 'smp-desc' }, t('description')),
        banner,
        !teamOn && h('div', { className: 'smp-enableBox' },
          h('p', { className: 'smp-enableText' }, t('enableTeam.hint')),
          h('button', { type: 'button', className: 'smp-button smp-enableTeam', disabled: teamBusy, onClick: () => { onEnableTeam() } }, t('enableTeam.label'))),
        teamError !== null && h(ErrorStrip, { text: t('error.team', { message: teamError }) }),
        teamOn && h('div', { className: 'smp-tabs', role: 'tablist' },
          TAB_DEFS.map(([value, key]) => h('button', {
            key: value, type: 'button', role: 'tab', className: 'smp-tab', 'data-tab': value, id: `${value}-tab`,
            'aria-selected': tab === value ? 'true' : 'false', 'aria-controls': `${value}-panel`,
            onClick: () => { setTab(value) },
          }, t(key)))),
        saveError !== null && h(ErrorStrip, { text: t('error.save', { message: saveError }) }),
        teamOn && (tab === 'pool' ? poolContent() : tab === 'children' ? childrenContent() : usageContent()))
      }

      /** Tone for the auto-upgrade explainer hint. */
      function directToolHintTone(autoUpgrade) {
        return autoUpgrade === 'resume' ? 'active' : 'muted'
      }

      /** Slot entry for `conversation.input.right`: the chip beside the model selector. */
      function PoolButton(props) {
        const { useSession, useSessions, useProjection, useDocumentPortal, sessionId, t } = props
        const addressedChild = useSession((snapshot) => snapshot.subagent !== null)
        const listedChild = useSessions((state) => state.byId[sessionId]?.origin === 'subagent')
        const team = useProjection('agentTeam')
        const Portal = useDocumentPortal()
        const [policy, setPolicy] = useState(EMPTY_POLICY)
        const [load, setLoad] = useState('loading')
        const [loadError, setLoadError] = useState(null)
        const [saving, setSaving] = useState(false)
        const [saveError, setSaveError] = useState(null)
        const [open, setOpen] = useState(false)
        const [localTeam, setLocalTeam] = useState(false)
        const [teamBusy, setTeamBusy] = useState(false)
        const [teamError, setTeamError] = useState(null)
        const triggerRef = useRef(null)
        /** Latest optimistic policy, so two clicks in one tick never build on a stale value. */
        const policyRef = useRef(EMPTY_POLICY)
        /** Last policy the host confirmed; a failed save falls back to it, never to a stale optimistic guess. */
        const confirmedRef = useRef(EMPTY_POLICY)
        /** Writes are chained so the host applies them in click order even if two overlap. */
        const writeQueue = useRef(Promise.resolve())
        /** Number of writes still in flight; `saving` stays true until the last settles. */
        const pendingRef = useRef(0)
        const anchorName = `--smp-anchor-${useId().replace(/[^\w-]/g, '')}`
        const anchorStyle = { '--smp-anchor': anchorName }
        const rootCandidate = !addressedChild && !listedChild
        const teamOn = team?.enabled === true || localTeam

        useEffect(() => {
          setLocalTeam(false)
          setTeamError(null)
          setTeamBusy(false)
        }, [sessionId])

        const reload = useCallback((signal) => {
          setLoad('loading')
          call('pool/get', { sessionId }, signal).then(
            (value) => {
              const next = normalizePolicy(value)
              confirmedRef.current = next
              policyRef.current = next
              setPolicy(next)
              setLoad('ready')
            },
            (failure) => { if (signal?.aborted) return; setLoad('error'); setLoadError(errorText(failure)) },
          )
        }, [sessionId])

        useEffect(() => {
          if (!teamOn) return
          const controller = new AbortController()
          reload(controller.signal)
          return () => { controller.abort() }
        }, [teamOn, reload])

        /**
         * Save a candidate policy optimistically and fall back to the last confirmed one on failure.
         * @param mutate - Receives the policy on screen and returns the next one.
         */
        const save = useCallback((mutate) => {
          const next = normalizePolicy(mutate(policyRef.current))
          policyRef.current = next
          setPolicy(next)
          pendingRef.current += 1
          setSaving(true)
          setSaveError(null)
          const controller = new AbortController()
          // A lost reply must not leave every control disabled for good.
          const timer = setTimeout(() => { controller.abort() }, SAVE_TIMEOUT_MS)
          const payload = {
            sessionId, routes: next.routes, assign: next.assign, defaultTier: next.defaultTier,
            fork: next.fork, budget: next.budget, autoUpgrade: next.autoUpgrade,
          }
          const attempt = writeQueue.current.then(() => call('pool/set', payload, controller.signal))
          writeQueue.current = attempt.then(() => undefined, () => undefined)
          attempt.then(
            (value) => {
              clearTimeout(timer)
              const confirmed = normalizePolicy(value)
              confirmedRef.current = confirmed
              pendingRef.current -= 1
              if (pendingRef.current === 0) {
                policyRef.current = confirmed
                setPolicy(confirmed)
                setSaving(false)
              }
            },
            (failure) => {
              clearTimeout(timer)
              pendingRef.current -= 1
              if (pendingRef.current === 0) {
                policyRef.current = confirmedRef.current
                setPolicy(confirmedRef.current)
                setSaving(false)
              }
              setSaveError(errorText(failure))
            },
          )
        }, [sessionId])

        const enableTeam = useCallback(() => {
          if (teamBusy) return
          setTeamBusy(true)
          setTeamError(null)
          call('team/enable', { sessionId }).then(
            () => { setLocalTeam(true); setTeamBusy(false); setOpen(true) },
            (failure) => { setTeamError(errorText(failure)); setTeamBusy(false); setOpen(true) },
          )
        }, [sessionId, teamBusy])

        const close = useCallback((restoreFocus) => {
          setOpen(false)
          if (restoreFocus) triggerRef.current?.focus()
        }, [])

        if (!rootCandidate) return null
        const routes = policy.routes
        let summary = null
        if (!teamOn) {
          summary = teamBusy ? t('trigger.value.enabling') : teamError !== null ? t('trigger.value.error') : t('trigger.value.team')
        } else if (load === 'loading') {
          summary = null
        } else if (load === 'error') {
          summary = t('trigger.value.error')
        } else if (routes.length === 0) {
          summary = t('trigger.value.default')
        } else {
          const base = routes.length === 1 ? t('trigger.value.model', { count: 1 }) : t('trigger.value.models', { count: routes.length })
          summary = policy.assign === 'tier-first' ? t('trigger.value.tier', { tier: t(`tier.${policy.defaultTier}`), models: base }) : base
        }
        const triggerError = teamOn ? load === 'error' : teamError !== null
        return h('div', { className: 'smp-root', style: anchorStyle },
          h('button', {
            ref: triggerRef, type: 'button', className: 'smp-trigger', 'data-open': open ? 'true' : 'false',
            'data-pool': teamOn && load === 'ready' && routes.length > 0 ? 'true' : 'false', 'data-error': triggerError ? 'true' : 'false',
            'data-team': teamOn ? 'on' : 'off',
            'aria-haspopup': 'dialog', 'aria-expanded': open, 'aria-controls': open ? `${anchorName}-panel` : undefined,
            'aria-busy': (teamOn ? load === 'loading' : teamBusy) ? 'true' : undefined,
            title: !teamOn && teamError !== null ? t('error.team', { message: teamError }) : !teamOn ? t('enableTeam.hint') : t('trigger.hint'),
            'aria-label': summary === null ? t('trigger.label') : `${t('trigger.label')}: ${summary}`,
            onClick: () => {
              if (open) { close(false); return }
              if (!teamOn) { enableTeam(); return }
              setOpen(true)
            },
          },
          h(Glyph, null),
          h('span', { className: 'smp-triggerLabel' }, t('trigger.label')),
          summary !== null && h('span', { className: 'smp-triggerValue' }, summary)),
          open && h(Portal, null, h(PoolPanel, {
            key: sessionId, id: `${anchorName}-panel`, anchorStyle, sessionId, triggerRef, t, onClose: close,
            pool: { policy, load, loadError, saving, saveError, save, reload },
            teamOn, teamBusy, teamError, onEnableTeam: enableTeam,
          })))
      }

      // ------------------------------------------------------------ sidebar + global settings
      const PANEL_ID = 'subagent-manager'
      let pluginTranslator = null

      /** Fallback translator for slot labels and components rendered without a `t` prop. */
      function fallbackTranslate(key, vars) {
        const lang = typeof document !== 'undefined' && String(document.documentElement?.lang || '').toLowerCase().startsWith('en') ? 'en' : 'zh'
        const raw = messages[lang]?.[key] ?? messages.zh[key] ?? key
        return String(raw).replace(/\{(\w+)\}/g, (_, name) => vars?.[name] ?? '')
      }

      function resolveTranslator(provided) {
        if (typeof provided === 'function') return provided
        return pluginTranslator ?? fallbackTranslate
      }

      function tierModelsFor(tier, catalog, tiers) {
        const found = []
        if (catalog.status === 'ready') {
          for (const group of catalog.groups) {
            for (const model of group.models) {
              if (tiers[keyOf(model)] !== tier) continue
              found.push({ provider: model.provider, model: model.model, reasoningEffort: model.defaultEffort })
            }
          }
          return found
        }
        for (const [key, value] of Object.entries(tiers)) {
          if (value !== tier) continue
          const sep = key.indexOf('::')
          if (sep <= 0) continue
          found.push({ provider: key.slice(0, sep), model: key.slice(sep + 2) })
        }
        return found
      }

      /** Global options shared by every session: tiers, presets, new-session default, prices. */
      function GlobalSettings({ t: providedT, embedded = false }) {
        const t = resolveTranslator(providedT)
        const [settings, setSettings] = useState({ status: 'loading', presets: [], newSession: null, currency: null, tiers: {}, busy: false, error: null })
        const [catalog, setCatalog] = useState({ status: 'loading', groups: [], index: new Map(), error: null })
        const [price, setPrice] = useState({ status: 'loading', values: {}, currency: null, error: null })
        const [priceDraft, setPriceDraft] = useState({})
        const [currencyDraft, setCurrencyDraft] = useState(null)
        const [presetName, setPresetName] = useState('')
        const [presetSelected, setPresetSelected] = useState('')
        const [notice, setNotice] = useState(null)
        const [reloadToken, setReloadToken] = useState(0)

        useEffect(() => {
          const controller = new AbortController()
          const signal = controller.signal
          setSettings((previous) => ({ ...previous, status: 'loading', error: null }))
          setCatalog((previous) => ({ ...previous, status: 'loading', error: null }))
          setPrice((previous) => ({ ...previous, status: 'loading', error: null }))
          call('catalog', {}, signal).then(
            (value) => { if (!signal.aborted) setCatalog({ status: 'ready', error: null, ...flattenCatalog(value) }) },
            (failure) => { if (!signal.aborted) setCatalog((previous) => ({ ...previous, status: 'error', error: errorText(failure) })) },
          )
          call('price/get', {}, signal).then(
            (value) => { if (!signal.aborted) setPrice({ status: 'ready', error: null, values: value?.prices ?? {}, currency: value?.currency ?? null }) },
            (failure) => { if (!signal.aborted) setPrice((previous) => ({ ...previous, status: 'error', error: errorText(failure) })) },
          )
          call('settings/get', {}, signal).then(
            (value) => {
              if (signal.aborted) return
              setSettings({
                status: 'ready', busy: false, error: null,
                presets: Array.isArray(value?.presets) ? value.presets : [],
                newSession: value?.newSession ?? null,
                currency: typeof value?.currency === 'string' ? value.currency : null,
                tiers: normalizeTierMap(value?.tiers),
              })
            },
            (failure) => {
              if (signal.aborted) return
              setSettings((previous) => ({ ...previous, status: 'error', busy: false, error: errorText(failure) }))
            },
          )
          return () => { controller.abort() }
        }, [reloadToken])

        useEffect(() => {
          if (notice === null) return
          const timer = setTimeout(() => { setNotice(null) }, NOTICE_MS)
          return () => { clearTimeout(timer) }
        }, [notice])

        const patchSettings = useCallback(async (payload) => {
          setSettings((previous) => ({ ...previous, busy: true, error: null }))
          try {
            const value = await call('settings/set', payload)
            setSettings((previous) => ({
              ...previous, status: 'ready', busy: false, error: null,
              presets: Array.isArray(value?.presets) ? value.presets : previous.presets,
              newSession: value !== null && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'newSession') ? (value.newSession ?? null) : previous.newSession,
              currency: typeof value?.currency === 'string' ? value.currency : previous.currency,
              tiers: value !== null && typeof value === 'object' && value.tiers !== undefined ? normalizeTierMap(value.tiers) : previous.tiers,
            }))
            return value
          } catch (failure) {
            setSettings((previous) => ({ ...previous, busy: false, error: errorText(failure) }))
            throw failure
          }
        }, [])

        const reload = () => { setReloadToken((value) => value + 1) }
        const ready = settings.status === 'ready'
        const editable = ready && !settings.busy
        const currency = settings.currency ?? price.currency ?? '¥'
        const newSession = settings.newSession === null || settings.newSession === undefined ? null : normalizePolicy(settings.newSession)

        const priceText = (key, field) => {
          const draft = priceDraft[key]
          if (draft !== undefined && draft[field] !== undefined) return draft[field]
          const entry = price.values[key]
          const value = entry === undefined || entry === null ? undefined : entry[field]
          return value === undefined || value === null ? '' : String(value)
        }
        const changePrice = (key, field, raw) => {
          setPriceDraft((previous) => ({ ...previous, [key]: { ...(previous[key] ?? {}), [field]: raw } }))
          const sep = key.indexOf('::')
          const payload = { provider: key.slice(0, sep), model: key.slice(sep + 2) }
          for (const name of PRICE_FIELDS) payload[name] = parsePrice(name === field ? raw : priceText(key, name))
          call('price/set', payload).then(
            (value) => { setPrice({ status: 'ready', values: value?.prices ?? {}, currency: value?.currency ?? null, error: null }) },
            (failure) => { setPrice((previous) => ({ ...previous, error: errorText(failure) })) },
          )
        }
        const commitCurrency = () => {
          if (currencyDraft === null) return
          const next = currencyDraft.trim()
          setCurrencyDraft(null)
          if (next === '' || next === currency) return
          patchSettings({ currency: next }).catch(() => { /* the settings error strip shows it */ })
        }

        const changeTier = async (key, tier) => {
          const previous = settings.tiers
          const next = { ...previous }
          if (isTier(tier)) next[key] = tier
          else delete next[key]
          setSettings((state) => ({ ...state, tiers: next, error: null }))
          try { await patchSettings({ tiers: next }) } catch {
            setSettings((state) => ({ ...state, tiers: previous }))
          }
        }

        const applyTierTemplate = async (tier) => {
          const routes = tierModelsFor(tier, catalog, settings.tiers).map(normalizeRoute).filter((route) => route !== null)
          if (routes.length === 0) return
          const config = { routes, assign: 'tier-first', defaultTier: tier, fork: 'inherit', budget: null, autoUpgrade: 'off' }
          try { await patchSettings({ newSession: config }); setNotice(t('global.applyNotice')) } catch { /* shown by the error strip */ }
        }
        const selectedPreset = settings.presets.find((item) => item.id === presetSelected)
        const usePresetAsDefault = async (id) => {
          const preset = settings.presets.find((item) => item.id === id)
          if (preset === undefined || preset.config === undefined || preset.config === null) return
          try { await patchSettings({ newSession: preset.config }); setPresetSelected(id); setNotice(t('global.applyNotice')) } catch { /* shown by the error strip */ }
        }
        const deleteSelectedPreset = async () => {
          if (selectedPreset === undefined || settings.busy) return
          try {
            await patchSettings({ presets: settings.presets.filter((item) => item.id !== selectedPreset.id) })
            setPresetSelected('')
            setNotice(t('preset.deletedNotice'))
          } catch { /* shown by the error strip */ }
        }
        const saveCurrentDefault = async () => {
          const name = presetName.trim()
          if (name === '' || settings.busy || newSession === null) return
          const id = `preset-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
          const preset = { id, name, config: policyWithoutVersion(newSession) }
          try {
            await patchSettings({ presets: [...settings.presets, preset] })
            setPresetName('')
            setPresetSelected(id)
            setNotice(t('preset.savedNotice'))
          } catch { /* shown by the error strip */ }
        }
        const clearDefault = async () => {
          if (settings.busy) return
          try { await patchSettings({ newSession: null }) } catch { /* shown by the error strip */ }
        }

        const addPriceModel = (list, seen, provider, model, label) => {
          if (typeof provider !== 'string' || typeof model !== 'string') return
          const key = `${provider}::${model}`
          if (seen.has(key)) return
          seen.add(key)
          list.push({ key, label: typeof label === 'string' && label !== '' ? label : model })
        }
        const priceModels = []
        const seenPriceModels = new Set()
        if (catalog.status === 'ready') {
          for (const model of catalog.index.values()) addPriceModel(priceModels, seenPriceModels, model.provider, model.model, model.modelName)
          for (const group of catalog.groups) {
            for (const model of group.models) if (!seenPriceModels.has(keyOf(model))) addPriceModel(priceModels, seenPriceModels, model.provider, model.model, model.modelName)
          }
        }
        for (const key of Object.keys(price.values)) {
          const sep = key.indexOf('::')
          if (sep > 0) addPriceModel(priceModels, seenPriceModels, key.slice(0, sep), key.slice(sep + 2), catalog.index.get(key)?.modelName ?? key.slice(sep + 2))
        }

        const hasPresets = settings.presets.length > 0
        const tieredCount = Object.keys(settings.tiers).length

        return h('div', { className: `smp-gsPage${embedded ? ' smp-gsPage--embedded' : ' smp-gsPage--sidebar'}`, 'data-dsh-plugin': ID },
          h('div', { className: 'smp-gs' },
            h('div', { className: 'smp-gsHeader' },
              h('div', { className: 'smp-gsHeading' },
                h('h2', { className: 'smp-gsTitle' }, t(embedded ? 'global.title' : 'global.sidebarTitle')),
                h('p', { className: 'smp-gsDesc' }, t('global.description'))),
              h('button', { type: 'button', className: 'smp-button smp-gsRefresh', disabled: settings.status === 'loading', onClick: reload }, t('global.refresh'))),
            notice !== null && h('p', { className: 'smp-note smp-gsNotice', role: 'status' }, notice),
            settings.status === 'loading' && h('div', { className: 'smp-empty', role: 'status' }, t('global.status.loading')),
            settings.status === 'error' && h(ErrorStrip, { text: t('global.status.error', { message: settings.error }), retryText: t('action.retry'), onRetry: reload }),
            settings.status === 'ready' && h(React.Fragment, null,
              h('section', { className: 'smp-gsSection', 'data-section': 'tiers' },
                h('div', { className: 'smp-gsSectionHead' },
                  h('h3', { className: 'smp-gsSectionTitle' }, t('global.section.tiers')),
                  h('span', { className: 'smp-gsSectionMeta' }, t('global.tierCount', { count: tieredCount }))),
                h('p', { className: 'smp-gsSectionDesc' }, t('global.section.tiersDesc')),
                catalog.status === 'loading' && h('div', { className: 'smp-empty', role: 'status' }, t('status.loading')),
                catalog.status === 'error' && h(ErrorStrip, { text: t('error.load', { message: catalog.error }), retryText: t('action.retry'), onRetry: reload }),
                catalog.status === 'ready' && catalog.groups.length === 0 && h('div', { className: 'smp-empty', role: 'status' }, t('catalog.empty')),
                catalog.status === 'ready' && catalog.groups.map((group) => h('div', { key: group.id, className: 'smp-gsGroup', 'data-provider': group.id },
                  h('div', { className: 'smp-gsGroupTitle' }, group.name),
                  h('div', { className: 'smp-gsGrid' }, group.models.map((model) => h('label', { key: keyOf(model), className: 'smp-gsModel', 'data-key': keyOf(model) },
                    h('span', { className: 'smp-gsModelName', title: `${model.providerName} / ${model.modelName}` }, model.modelName),
                    h('select', {
                      className: 'smp-select smp-gsTier', value: settings.tiers[keyOf(model)] ?? '', disabled: !editable,
                      'aria-label': t('global.tierAria', { model: model.modelName }),
                      onChange: (event) => { void changeTier(keyOf(model), event.target.value) },
                    },
                    h('option', { value: '' }, t('global.tier.auto')),
                    TIER_KEYS.map((tier) => h('option', { key: tier, value: tier }, t(`tier.${tier}`))))))))),
              h('section', { className: 'smp-gsSection', 'data-section': 'default' },
                h('div', { className: 'smp-gsSectionHead' }, h('h3', { className: 'smp-gsSectionTitle' }, t('global.section.default'))),
                h('p', { className: 'smp-gsDefaultSummary', 'data-has-default': newSession !== null ? 'true' : 'false' },
                  newSession === null ? t('global.default.none') : t('global.default.summary', {
                    count: newSession.routes.length,
                    assign: t(`assign.${newSession.assign}`),
                    tier: t(`tier.${newSession.defaultTier}`),
                  })),
                h('div', { className: 'smp-gsTemplate' },
                  h('span', { className: 'smp-gsRowLabel' }, t('global.default.template')),
                  h('div', { className: 'smp-gsPresetQuicks' }, TIER_KEYS.map((tier) => {
                    const count = tierModelsFor(tier, catalog, settings.tiers).length
                    return h('button', {
                      key: tier, type: 'button', className: 'smp-button smp-gsTemplateButton', 'data-tier': tier,
                      disabled: !editable || count === 0,
                      title: count === 0 ? t('global.template.emptyAria', { tier: t(`tier.${tier}`) }) : t('global.template.aria', { tier: t(`tier.${tier}`) }),
                      onClick: () => { void applyTierTemplate(tier) },
                    }, t('global.template.button', { tier: t(`tier.${tier}`), count }))
                  }))),
                newSession !== null && h('div', { className: 'smp-gsPresetRow' },
                  h('button', { type: 'button', className: 'smp-button smp-gsDefaultClear', disabled: !editable, onClick: () => { void clearDefault() } }, t('preset.clearDefault')))),
              h('section', { className: 'smp-gsSection', 'data-section': 'presets' },
                h('div', { className: 'smp-gsSectionHead' },
                  h('h3', { className: 'smp-gsSectionTitle' }, t('global.section.presets')),
                  h('span', { className: 'smp-gsSectionMeta' }, String(settings.presets.length))),
                h('p', { className: 'smp-gsSectionDesc' }, t('global.section.presetsDesc')),
                hasPresets && h('div', { className: 'smp-gsPresetQuicks' }, settings.presets.map((item) => h('button', {
                  key: item.id, type: 'button', className: 'smp-button smp-gsPresetQuick', 'data-preset-id': item.id,
                  disabled: !editable || item.config === undefined || item.config === null,
                  title: t('global.preset.quickAria', { name: item.name }),
                  onClick: () => { void usePresetAsDefault(item.id) },
                }, item.name))),
                h('div', { className: 'smp-gsPresetRow' },
                  h('select', {
                    className: 'smp-select smp-gsPresetSelect', value: hasPresets && settings.presets.some((item) => item.id === presetSelected) ? presetSelected : '',
                    disabled: !editable || !hasPresets, 'aria-label': t('preset.select.aria'),
                    onChange: (event) => { setPresetSelected(event.target.value) },
                  },
                  [h('option', { key: '', value: '' }, t('preset.none')), ...settings.presets.map((item) => h('option', { key: item.id, value: item.id }, item.name))]),
                  h('button', {
                    type: 'button', className: 'smp-button smp-gsPresetDefault',
                    disabled: !editable || selectedPreset === undefined || selectedPreset.config === undefined || selectedPreset.config === null,
                    title: selectedPreset === undefined ? t('global.preset.deleteHint') : undefined,
                    onClick: () => { if (selectedPreset !== undefined) void usePresetAsDefault(selectedPreset.id) },
                  }, t('global.preset.useDefault')),
                  h('button', {
                    type: 'button', className: 'smp-button smp-gsPresetDelete',
                    disabled: !editable || selectedPreset === undefined,
                    'aria-label': selectedPreset === undefined ? t('preset.delete') : t('preset.deleteAria', { name: selectedPreset.name }),
                    onClick: () => { void deleteSelectedPreset() },
                  }, t('preset.delete'))),
                h('div', { className: 'smp-gsPresetRow' },
                  h('input', {
                    type: 'text', className: 'smp-input smp-gsPresetName', value: presetName, placeholder: t('global.preset.name.placeholder'),
                    disabled: !ready,
                    onChange: (event) => { setPresetName(event.target.value) },
                    onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); void saveCurrentDefault() } },
                  }),
                  h('button', {
                    type: 'button', className: 'smp-button smp-gsPresetSave',
                    disabled: !editable || newSession === null || presetName.trim() === '',
                    title: newSession === null ? t('global.preset.saveDisabled') : undefined,
                    onClick: () => { void saveCurrentDefault() },
                  }, t('global.preset.save'))),
                newSession === null && h('p', { className: 'smp-note' }, t('global.preset.saveDisabled'))),
              h('section', { className: 'smp-gsSection', 'data-section': 'pricing' },
                h('div', { className: 'smp-gsSectionHead' }, h('h3', { className: 'smp-gsSectionTitle' }, t('global.section.pricing'))),
                h('p', { className: 'smp-gsSectionDesc' }, t('global.pricing.desc')),
                h('div', { className: 'smp-currencyRow' },
                  h('label', { className: 'smp-policyLabel' }, h('span', null, t('price.currency')),
                    h('input', {
                      type: 'text', className: 'smp-input smp-currency smp-gsCurrency', value: currencyDraft !== null ? currencyDraft : currency,
                      disabled: price.status !== 'ready' && settings.status !== 'ready',
                      onChange: (event) => { setCurrencyDraft(event.target.value) },
                      onBlur: commitCurrency,
                      onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); commitCurrency() } },
                    }))),
                price.status === 'loading' && h('div', { className: 'smp-empty', role: 'status' }, t('status.loading')),
                price.status === 'error' && h(ErrorStrip, { text: t('error.price', { message: price.error }), retryText: t('action.retry'), onRetry: reload }),
                price.error !== null && price.status === 'ready' && h(ErrorStrip, { text: t('error.priceSave', { message: price.error }) }),
                price.status === 'ready' && priceModels.length === 0 && h('div', { className: 'smp-empty', role: 'status' }, t('price.none')),
                priceModels.map((item) => h('div', { key: item.key, className: 'smp-gsPriceRow', 'data-key': item.key },
                  h('div', { className: 'smp-gsPriceName', title: item.key }, item.label),
                  h('div', { className: 'smp-gsPriceFields' }, PRICE_FIELDS.map((field) => h('label', { key: field, className: 'smp-gsPriceField' },
                    h('span', { className: 'smp-gsPriceLabel' }, t(`price.${field}`)),
                    h('input', {
                      type: 'number', min: '0', step: '0.01', className: 'smp-input smp-gsPriceInput', 'data-field': field, 'data-key': item.key,
                      value: priceText(item.key, field), placeholder: '0',
                      'aria-label': t('price.aria', { model: item.label, field: t(`price.${field}`) }),
                      onChange: (event) => { changePrice(item.key, field, event.target.value) },
                    }))))))),
              h('p', { className: 'smp-gsFooterNote' }, t('global.note'))))))
      }

      function SidebarIcon({ size = 16 }) {
        return h('svg', {
          width: size, height: size, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5,
          strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', className: 'smp-sidebarIcon',
        },
        h('circle', { cx: 10, cy: 4.5, r: 2.2 }),
        h('circle', { cx: 4.5, cy: 14.5, r: 2.2 }),
        h('circle', { cx: 15.5, cy: 14.5, r: 2.2 }),
        h('path', { d: 'M10 6.7v3.3M8.4 11.3 5.8 12.8M11.6 11.3l2.6 1.5' }))
      }

      function ManagerPage(props) {
        return h(GlobalSettings, { t: props?.t, embedded: false })
      }

      function SettingsSection(props) {
        return h(GlobalSettings, { t: props?.t, embedded: true })
      }

      return {
        inject: ['slots', 'locale', 'sessions'],
        apply(ctx) {
          appCtx = ctx
          ctx.effect(() => ctx.locale.register(NS, messages), 'locale')
          try {
            const locale = ctx.get?.('locale') ?? ctx.locale
            if (locale !== null && locale !== undefined && typeof locale.bind === 'function') {
              const bound = locale.bind(NS)
              if (typeof bound === 'function') pluginTranslator = bound
            }
          } catch { /* the built-in dictionary remains the fallback */ }
          const localeOption = pluginTranslator !== null ? { locale: NS } : {}
          const slotLabel = (key) => (typeof pluginTranslator === 'function' ? pluginTranslator(key) : fallbackTranslate(key))
          ctx.effect(() => {
            const style = document.createElement('style')
            style.setAttribute('data-dsh-plugin', ID)
            style.textContent = CSS
            document.head.append(style)
            return () => { style.remove() }
          }, 'styles')
          ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
            name: 'conversation.input.right', id: 'subagent-manager', order: 0, locale: NS,
          }, PoolButton))
          // `main` first: the sidebar row is rejected until its panel exists.
          ctx.slots.inject('main', () => ctx.slots.register(Object.assign({
            name: 'main', key: PANEL_ID,
          }, localeOption), ManagerPage))
          ctx.slots.inject('settings.section', () => ctx.slots.register(Object.assign({
            name: 'settings.section', id: PANEL_ID, order: 68, label: () => slotLabel('settings.label'),
          }, localeOption), SettingsSection))
          ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(Object.assign({
            name: 'sidebar.panellist', id: PANEL_ID, order: 35, label: () => slotLabel('sidebar.label'),
          }, localeOption), SidebarIcon))
        },
      }
    },
  })
})()
