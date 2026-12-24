// Offscreen harness: mounts the REAL plugin client with a fake v2 host and reports DOM facts.
// Scene params: scene=children|long|empty, tab=pool|children|usage, team=off, teamfail=1,
// budget=warn|block|blockNoLimit|under, lang=zh|en, dark=1, narrow=1, default=1, fail=save,
// catalog=empty, addressed=1, listed=1.
// Surface params: surface=popover (default, composer button) | main (sidebar panel) | settings (settings section).
// Actions: act=step;step;step (args separated by ~). Prefix g* steps drive the global settings page.
(() => {
  const React = window.React, ReactDOM = window.ReactDOM, h = React.createElement
  const params = new URLSearchParams(location.search)
  const scene = params.get('scene') || 'children'
  const surface = params.get('surface') || 'popover'
  const actParam = params.get('act') || ''
  const tabParam = params.get('tab') || 'pool'
  const lang = params.get('lang') || 'zh'
  const teamOff = params.get('team') === 'off'
  const teamFail = params.get('teamfail') === '1'
  const failSave = params.get('fail') === 'save'
  const budgetParam = params.get('budget') || ''
  const settingsDefault = params.get('default') === '1'
  const addressed = params.get('addressed') === '1'
  const listed = params.get('listed') === '1'
  const dark = params.get('dark') === '1' || params.get('theme') === 'dark'
  const narrow = params.get('narrow') === '1'
  const catalogEmpty = params.get('catalog') === 'empty'
  if (dark) document.body.setAttribute('data-ds-dark-theme', '')
  const isEmpty = scene === 'empty'
  const isLong = scene === 'long'
  const SID = 'sess-root-1'
  const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })
  const finish = (facts) => { document.getElementById('result').textContent = JSON.stringify(facts) }

  // ---------------------------------------------------------------- fake host data
  const efforts = [{ id: 'minimal', name: 'Minimal' }, { id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }, { id: 'max', name: 'Max' }]
  const short = [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }]
  const model = (id, name, list, def) => ({ id, name, reasoning: { efforts: list, defaultEffort: def } })
  const groups = catalogEmpty ? [] : [
    { id: 'zcode', name: 'ZCode', models: [
      model('glm-5.4', 'GLM-5.4 · ZCode', efforts, 'max'),
      ...(isLong ? [model('glm-5.4-air', 'GLM-5.4-Air · ZCode', short, 'high')] : []),
      model('glm-4.7', 'GLM-4.7 · ZCode', efforts, 'high'),
      ...(isLong ? [model('glm-4.6', 'GLM-4.6 · ZCode', short, 'low'), model('glm-4.5-air', 'GLM-4.5-Air · ZCode', efforts, 'medium')] : []),
    ] },
    { id: 'deepseek', name: 'DeepSeek', models: [
      model('deepseek-v4', 'DeepSeek-V4', efforts, 'high'),
      ...(isLong ? [model('deepseek-v4-pro', 'DeepSeek-V4 · Pro', efforts, 'high'), model('deepseek-v3.2', 'DeepSeek-V3.2', short, 'low'), model('deepseek-r1', 'DeepSeek-R1', efforts, 'medium')] : []),
    ] },
    ...(isLong ? [{ id: 'openai', name: 'OpenAI', models: [
      model('gpt-5.2', 'GPT-5.2', efforts, 'medium'), model('gpt-5.2-mini', 'GPT-5.2 mini', short, 'low'), model('gpt-4.1', 'GPT-4.1', [], undefined),
    ] }] : []),
  ]
  const catalog = { routableProviders: groups.map((group) => group.id), groups }

  const budget = budgetParam === 'warn' ? { tokens: 10000, money: 5, mode: 'warn' }
    : budgetParam === 'block' ? { tokens: 10000, mode: 'block' }
      : budgetParam === 'blockNoLimit' ? { mode: 'block' }
        : budgetParam === 'under' ? { tokens: 1000000, money: 500, mode: 'warn' }
          : null

  const state = {
    version: 2,
    routes: isEmpty ? [] : [
      { provider: 'zcode', model: 'glm-5.4', reasoningEffort: 'max' },
      { provider: 'deepseek', model: 'deepseek-v4', reasoningEffort: 'high' },
    ],
    assign: 'tier-first',
    defaultTier: 'light',
    fork: 'inherit',
    budget: budget === null ? null : structuredClone(budget),
    autoUpgrade: 'off',
    tiers: isEmpty || catalogEmpty ? {} : { 'deepseek::deepseek-v4': 'medium' },
    currency: '¥',
    prices: isEmpty || catalogEmpty ? {} : {
      'zcode::glm-5.4': { input: 2, output: 8, cacheRead: 0.5, cacheWrite: 0 },
      'zcode::glm-4.7': { input: 0.5, output: 2, cacheRead: 0.1, cacheWrite: 0 },
      ...(isLong ? { 'openai::gpt-5.2': { input: 3, output: 12, cacheRead: 0.3, cacheWrite: 0 } } : {}),
    },
    presets: isEmpty || catalogEmpty ? [] : [
      { id: 'p-saving', name: '省钱方案', config: {
        routes: [{ provider: 'zcode', model: 'glm-4.7', reasoningEffort: 'low' }],
        assign: 'tier-first', defaultTier: 'light', fork: 'inherit', budget: null, autoUpgrade: 'off',
      } },
      ...(isLong ? [{ id: 'p-quality', name: '高质量方案 · 长名称用于测试截断', config: {
        routes: [{ provider: 'deepseek', model: 'deepseek-v4', reasoningEffort: 'high' }],
        assign: 'round-robin', defaultTier: 'heavy', fork: 'pool', budget: { tokens: 500000, mode: 'warn' }, autoUpgrade: 'resume',
      } }] : []),
    ],
    newSession: settingsDefault && !isEmpty ? {
      routes: [{ provider: 'zcode', model: 'glm-4.7', reasoningEffort: 'high' }],
      assign: 'tier-first', defaultTier: 'medium', fork: 'inherit', budget: null, autoUpgrade: 'off',
    } : null,
  }
  const withTiers = (routes) => routes.map((route) => {
    const tier = state.tiers[`${route.provider}::${route.model}`]
    return tier === undefined ? route : { ...route, tier }
  })
  const hoistTiers = (routes, override) => {
    for (const route of routes) {
      const key = `${route.provider}::${route.model}`
      if (route.tier === undefined) continue
      if (override === true || state.tiers[key] === undefined) state.tiers[key] = route.tier
    }
  }
  const policyOf = () => ({
    version: 2, routes: structuredClone(withTiers(state.routes)), assign: state.assign, defaultTier: state.defaultTier,
    fork: state.fork, budget: state.budget === null ? null : structuredClone(state.budget), autoUpgrade: state.autoUpgrade,
  })

  const selection = (provider, modelId, reasoningEffort) => ({ provider, model: modelId, reasoningEffort })
  const childrenCatalog = isEmpty ? [] : [
    { id: 'c1', mode: 'continuable', label: 'ux-reviewer', name: 'ux-reviewer', activity: 'running' },
    { id: 'c2', mode: 'one-shot', label: 'impl-worker', name: 'impl-worker', activity: 'inactive' },
    ...(isLong ? [{ id: 'c3', mode: 'one-shot', label: 'integration-test-runner-with-a-very-long-name', name: 'integration-test-runner-with-a-very-long-name', activity: 'inactive' }] : []),
  ]
  const tokenSummary = (input, output, cacheRead, reasoning, requests) => ({
    inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, cacheWriteTokens: 0, reasoningTokens: reasoning,
    totalTokens: input + output, requests,
  })
  const childStates = {}
  if (!isEmpty) {
    childStates.c1 = {
      childId: 'c1', name: 'ux-reviewer', activity: 'running', mode: 'continuable',
      model: { provider: 'zcode', model: 'glm-5.4' }, tier: 'light', tokens: tokenSummary(12000, 3400, 5000, 1800, 6),
      cost: 6.42, durationMs: 65000, stopReason: null, continuable: true, canUpgrade: false,
    }
    childStates.c2 = {
      childId: 'c2', name: 'impl-worker', activity: 'inactive', mode: 'one-shot',
      model: { provider: 'deepseek', model: 'deepseek-v4' }, tier: 'medium', tokens: tokenSummary(3000, 600, 1000, 0, 2),
      cost: null, durationMs: 120000, stopReason: 'max-tokens', continuable: false, canUpgrade: true,
    }
    if (isLong) {
      childStates.c3 = {
        childId: 'c3', name: 'integration-test-runner-with-a-very-long-name', activity: 'inactive', mode: 'one-shot',
        model: { provider: 'zcode', model: 'glm-4.7' }, tier: 'heavy', tokens: tokenSummary(80000, 8000, 12000, 400, 9),
        cost: 1.25, durationMs: 3723000, stopReason: 'completed', continuable: false, canUpgrade: false,
      }
    }
  }
  const childIds = () => childrenCatalog.map((entry) => entry.id)
  const usageOf = () => {
    const children = childIds().map((id) => structuredClone(childStates[id]))
    const totals = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, totalTokens: 0, requests: 0 }
    for (const child of children) for (const key of Object.keys(totals)) totals[key] += child.tokens?.[key] ?? 0
    const costs = children.map((child) => child.cost).filter((cost) => typeof cost === 'number')
    totals.cost = costs.length > 0 ? costs.reduce((a, b) => a + b, 0) : (children.length === 0 ? 0 : null)
    const denom = totals.inputTokens + totals.cacheReadTokens
    totals.cacheHitRate = children.length === 0 ? null : (denom > 0 ? totals.cacheReadTokens / denom : null)
    const priced = children.every((child) => child.model === null || state.prices[`${child.model.provider}::${child.model.model}`] !== undefined)
    return { totals, children, priced, currency: state.currency }
  }
  const teamEnabled = () => !teamOff || state.teamEnabled === true
  const projectionsBySession = {}
  const buildProjections = () => {
    for (const key of Object.keys(projectionsBySession)) delete projectionsBySession[key]
    projectionsBySession[SID] = {
      state: 'ready',
      values: {
        agentTeam: { enabled: teamEnabled() },
        subagentCatalog: structuredClone(childrenCatalog),
        modelSelection: { next: selection('zcode', 'glm-5.4', 'max') },
      },
    }
    for (const id of childIds()) {
      const child = childStates[id]
      projectionsBySession[id] = {
        state: 'ready',
        values: { modelSelection: { next: selection(child.model.provider, child.model.model, id === 'c2' ? 'high' : id === 'c3' ? 'high' : 'max') } },
      }
    }
  }
  buildProjections()

  // ---------------------------------------------------------------- fake RPC
  const calls = []
  const openedSessions = []
  let lastPoolSet = null
  let lastSettingsSet = null
  let lastPriceSet = null
  let lastChildSelect = null
  let lastInterrupt = null
  let lastPrompt = null
  let lastResume = null
  let lastTeamEnable = null
  const listeners = new Set()
  let listState = { projectionsBySession: { ...projectionsBySession } }
  let renderRoot = () => {}
  const bump = () => {
    buildProjections()
    listState = { projectionsBySession: { ...projectionsBySession } }
    for (const listener of listeners) listener()
    renderRoot()
  }
  const rpcError = (code, message) => ({ ok: false, error: { code, message } })
  const connection = {
    state: { getSnapshot: () => 'connected' },
    rpc: { async call(channel, endpoint, payload) {
      calls.push(endpoint)
      if (endpoint === 'pool/get') return { ok: true, value: policyOf() }
      if (endpoint === 'pool/set') {
        lastPoolSet = structuredClone(payload)
        if (failSave) return rpcError('failed', 'save failed (mock)')
        const next = payload ?? {}
        if (Array.isArray(next.routes)) {
          hoistTiers(next.routes, true)
          state.routes = next.routes.length === 0 ? [] : structuredClone(next.routes.map(({ tier, ...rest }) => rest))
        }
        if (next.assign !== undefined) state.assign = next.assign
        if (next.defaultTier !== undefined) state.defaultTier = next.defaultTier
        if (next.fork !== undefined) state.fork = next.fork
        if (next.budget !== undefined) state.budget = next.budget === null ? null : structuredClone(next.budget)
        if (next.autoUpgrade !== undefined) state.autoUpgrade = next.autoUpgrade
        return { ok: true, value: policyOf() }
      }
      if (endpoint === 'catalog') return { ok: true, value: catalog }
      if (endpoint === 'usage/get') return { ok: true, value: usageOf() }
      if (endpoint === 'price/get') return { ok: true, value: { prices: structuredClone(state.prices), currency: state.currency } }
      if (endpoint === 'price/set') {
        lastPriceSet = structuredClone(payload)
        const key = `${payload.provider}::${payload.model}`
        const entry = { input: payload.input ?? null, output: payload.output ?? null, cacheRead: payload.cacheRead ?? null, cacheWrite: payload.cacheWrite ?? null }
        if (entry.input === null && entry.output === null && entry.cacheRead === null && entry.cacheWrite === null) delete state.prices[key]
        else state.prices[key] = entry
        return { ok: true, value: { prices: structuredClone(state.prices), currency: state.currency } }
      }
      if (endpoint === 'settings/get') {
        return { ok: true, value: { prices: structuredClone(state.prices), currency: state.currency, presets: structuredClone(state.presets), newSession: state.newSession === null ? null : structuredClone(state.newSession), tiers: structuredClone(state.tiers) } }
      }
      if (endpoint === 'settings/set') {
        lastSettingsSet = structuredClone(payload)
        if (failSave) return rpcError('failed', 'save failed (mock)')
        if (payload.currency !== undefined) state.currency = payload.currency
        if (payload.presets !== undefined) state.presets = structuredClone(payload.presets)
        if (Object.prototype.hasOwnProperty.call(payload, 'newSession')) state.newSession = payload.newSession === null || payload.newSession === undefined ? null : structuredClone(payload.newSession)
        if (payload.tiers !== undefined) state.tiers = structuredClone(payload.tiers)
        return { ok: true, value: { prices: structuredClone(state.prices), currency: state.currency, presets: structuredClone(state.presets), newSession: state.newSession === null ? null : structuredClone(state.newSession), tiers: structuredClone(state.tiers) } }
      }
      if (endpoint === 'child/select') {
        lastChildSelect = structuredClone(payload)
        const projection = projectionsBySession[payload.childId]
        if (projection !== undefined) projection.values.modelSelection.next = selection(payload.provider, payload.model, payload.reasoningEffort)
        const child = childStates[payload.childId]
        if (child !== undefined) {
          child.model = { provider: payload.provider, model: payload.model }
          child.tier = child.tier ?? 'light'
        }
        bump()
        return { ok: true, value: { selected: { childId: payload.childId, ...payload } } }
      }
      if (endpoint === 'child/interrupt') {
        lastInterrupt = structuredClone(payload)
        const child = childStates[payload.childId]
        const entry = childrenCatalog.find((item) => item.id === payload.childId)
        if (child !== undefined) { child.activity = 'inactive'; child.stopReason = 'aborted'; child.continuable = true; child.canUpgrade = false }
        if (entry !== undefined) entry.activity = 'inactive'
        bump()
        return { ok: true, value: { interrupted: true } }
      }
      if (endpoint === 'child/prompt') {
        lastPrompt = structuredClone(payload)
        return { ok: true, value: { prompted: true } }
      }
      if (endpoint === 'child/resume') {
        lastResume = structuredClone(payload)
        const child = childStates[payload.childId]
        if (child === undefined) return rpcError('failed', 'unknown child')
        const tiers = ['light', 'medium', 'heavy']
        const fromTier = child.tier
        const nextTier = tiers[Math.min(tiers.indexOf(fromTier) + 1, tiers.length - 1)]
        if (nextTier === fromTier) return rpcError('no-higher-tier', 'no higher tier')
        child.tier = nextTier
        child.canUpgrade = nextTier !== 'heavy'
        child.stopReason = null
        child.activity = 'running'
        const entry = childrenCatalog.find((item) => item.id === payload.childId)
        if (entry !== undefined) entry.activity = 'running'
        bump()
        return { ok: true, value: { upgraded: true, tier: nextTier, fromTier, selection: { provider: child.model.provider, model: child.model.model, reasoningEffort: 'high', tier: nextTier } } }
      }
      if (endpoint === 'team/enable') {
        lastTeamEnable = structuredClone(payload)
        if (teamFail) return rpcError('failed', 'team enable failed (mock)')
        state.teamEnabled = true
        bump()
        return { ok: true, value: { enabled: true } }
      }
      return rpcError('unknown-method', 'unknown endpoint ' + endpoint)
    } },
  }

  // ---------------------------------------------------------------- fake platform ctx
  let messages = null
  const registered = new Map()
  const t = (key, vars) => {
    const raw = messages?.[lang]?.[key] ?? messages?.zh?.[key] ?? key
    return raw.replace(/\{(\w+)\}/g, (_, name) => vars?.[name] ?? '')
  }
  const uiWorkspace = {
    openSession(options) { openedSessions.push(structuredClone(options)); return Promise.resolve() },
  }
  const ctx = {
    get: (name) => (name === 'connection' ? connection : name === 'uiWorkspace' ? uiWorkspace : undefined),
    uiWorkspace,
    effect(fn) { return fn() },
    locale: { register(ns, msgs) { messages = msgs; return () => {} } },
    slots: { inject(name, fn) { fn() }, register(desc, Component) { registered.set(desc.name, { desc, Component }); return () => {} } },
    sessions: {
      list: { subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } }, getSnapshot: () => listState },
      refreshProjections(id) { calls.push('refresh:' + id); return Promise.resolve() },
    },
  }

  // ---------------------------------------------------------------- DOM driving helpers
  const setNative = (el, value) => {
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    if (setter) setter.call(el, value); else el.value = value
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  }
  const panelEl = () => document.querySelector('.smp-panel')
  const must = (selector, root) => {
    const el = (root ?? panelEl())?.querySelector(selector)
    if (el === null || el === undefined) throw new Error('missing element ' + selector)
    return el
  }
  const setField = async (selector, value, root) => {
    const el = must(selector, root)
    el.focus?.()
    setNative(el, value)
    await sleep(80)
    return el
  }
  const clickOn = (selector, root) => { must(selector, root).click() }
  const childRow = (id) => must(`.smp-child[data-child-id="${id}"]`)
  const gsEl = () => document.querySelector('.smp-gsPage')
  const gsMust = (selector) => {
    const el = gsEl()?.querySelector(selector)
    if (el === null || el === undefined) throw new Error('missing global element ' + selector)
    return el
  }
  const gsField = async (selector, value) => {
    const el = gsMust(selector)
    el.focus?.()
    setNative(el, value)
    await sleep(80)
    return el
  }

  /** Run one action step like `tier~light` or `childPrompt~c1~hello`. */
  const runStep = async (step) => {
    const [name, ...args] = step.split('~')
    if (name === '') return
    if (name === 'gTier') { await gsField(`.smp-gsModel[data-key="${args[0]}"] .smp-gsTier`, args[1]); return }
    if (name === 'gTemplate') { gsMust(`.smp-gsTemplateButton[data-tier="${args[0]}"]`).click(); return }
    if (name === 'gPresetQuick') { gsMust(`.smp-gsPresetQuick[data-preset-id="${args[0]}"]`).click(); return }
    if (name === 'gPresetSelect') { await gsField('.smp-gsPresetSelect', args[0]); return }
    if (name === 'gPresetDefault') { gsMust('.smp-gsPresetDefault').click(); return }
    if (name === 'gPresetDelete') { gsMust('.smp-gsPresetDelete').click(); return }
    if (name === 'gPresetName') { await gsField('.smp-gsPresetName', args.join('~')); return }
    if (name === 'gPresetSave') { gsMust('.smp-gsPresetSave').click(); return }
    if (name === 'gClearDefault') { gsMust('.smp-gsDefaultClear').click(); return }
    if (name === 'gRefresh') { gsMust('.smp-gsRefresh').click(); return }
    if (name === 'gCurrency') {
      const el = await gsField('.smp-gsCurrency', args[0])
      el.blur(); await sleep(80); return
    }
    if (name === 'gPrice') {
      const [key, field, value] = args
      await gsField(`.smp-gsPriceRow[data-key="${key}"] .smp-gsPriceInput[data-field="${field}"]`, value)
      return
    }
    if (name === 'gScrollTop') { gsEl().scrollTop = 0; return }
    if (name === 'gScrollBottom') { gsEl().scrollTop = gsEl().scrollHeight; return }
    if (name === 'sidebarOpen') { document.querySelector('.harnessSidebarItem')?.click(); await sleep(150); return }
    if (name === 'scrollBottom') { panelEl().scrollTop = panelEl().scrollHeight; return }
    if (name === 'scrollTop') { panelEl().scrollTop = 0; return }
    if (name === 'wait') { await sleep(Number(args[0] ?? 100)); return }
    if (name === 'check') {
      const box = args[0] === undefined
        ? panelEl().querySelector('.smp-row:not([data-checked="true"]) .smp-check')
        : panelEl().querySelectorAll('.smp-row .smp-check')[Number(args[0])]
      if (box === null || box === undefined) throw new Error('missing unchecked checkbox')
      box.click(); return
    }
    if (name === 'uncheck') {
      const box = args[0] === undefined ? panelEl().querySelector('.smp-row[data-checked="true"] .smp-check') : panelEl().querySelectorAll('.smp-row .smp-check')[Number(args[0])]
      if (box === null || box === undefined) throw new Error('missing checked checkbox')
      box.click(); return
    }
    if (name === 'tier') { await setField('.smp-row[data-checked="true"] .smp-tier', args[0]); return }
    if (name === 'effort') { await setField('.smp-row[data-checked="true"] .smp-effort', args[0]); return }
    if (name === 'assign') { clickOn(`.smp-assign[data-value="${args[0]}"]`); return }
    if (name === 'fork') { clickOn(`.smp-fork[data-value="${args[0]}"]`); return }
    if (name === 'defaultTier') { await setField('.smp-policyDefault', args[0]); return }
    if (name === 'presetBuiltin') { clickOn(`.smp-presetBuiltin[data-tier="${args[0]}"]`); return }
    if (name === 'presetQuick') { clickOn(`.smp-presetQuick[data-preset-id="${args[0]}"]`); return }
    if (name === 'presetName') { await setField('.smp-presetName', args.join('~')); return }
    if (name === 'presetSave') { clickOn('.smp-presetSave'); return }
    if (name === 'presetSelect') { await setField('.smp-presetSelect', args[0]); return }
    if (name === 'presetApply') { clickOn('.smp-presetApply'); return }
    if (name === 'presetDelete') { clickOn('.smp-presetDelete'); return }
    if (name === 'presetDefault') { clickOn('.smp-presetDefault'); return }
    if (name === 'presetClearDefault') { clickOn('.smp-presetDefaultClear'); return }
    if (name === 'clear') { clickOn('.smp-headerClear'); return }
    if (name === 'tab') { clickOn(`.smp-tab[data-tab="${args[0]}"]`); await sleep(120); return }
    if (name === 'autoUpgrade') { clickOn(`.smp-autoUpgrade[data-value="${args[0]}"]`); return }
    if (name === 'budgetMode') { await setField('.smp-budgetMode', args[0]); return }
    if (name === 'budgetTokens') {
      const el = await setField('.smp-budgetTokens', args[0])
      el.blur(); await sleep(60); return
    }
    if (name === 'budgetMoney') {
      const el = await setField('.smp-budgetMoney', args[0])
      el.blur(); await sleep(60); return
    }
    if (name === 'currency') {
      const el = await setField('.smp-currency', args[0])
      el.blur(); await sleep(60); return
    }
    if (name === 'price') {
      const [key, field, value] = args
      const selector = `.smp-priceRow[data-key="${key}"] .smp-priceInput[data-field="${field}"]`
      await setField(selector, value)
      return
    }
    if (name === 'childModel') {
      const [id, value] = args
      await setField('.smp-childModel', value, childRow(id)); return
    }
    if (name === 'childEffort') {
      const [id, value] = args
      await setField('.smp-childEffort', value, childRow(id)); return
    }
    if (name === 'childOpen') { clickOn('.smp-childOpen', childRow(args[0])); return }
    if (name === 'childInterrupt') { clickOn('.smp-childInterrupt', childRow(args[0])); return }
    if (name === 'childResume') { clickOn('.smp-childResume', childRow(args[0])); return }
    if (name === 'childPrompt') {
      const [id, ...rest] = args
      const row = childRow(id)
      await setField('.smp-childPromptInput', rest.join('~'), row)
      const send = row.querySelector('.smp-childPromptSend')
      if (send.disabled) throw new Error('prompt send button is disabled')
      send.click(); return
    }
    if (name === 'enableTeamButton') { clickOn('.smp-enableTeam'); return }
    throw new Error('unknown action step ' + step)
  }

  // ---------------------------------------------------------------- facts
  const text = (node) => (node === null || node === undefined ? null : node.textContent.replace(/\s+/g, ' ').trim())
  const rectFacts = (rect) => ({ x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) })
  const overlapPairsIn = (root, selector) => {
    const els = [...root.querySelectorAll(selector)]
    const pairs = []
    for (let i = 0; i < els.length; i++) for (let j = i + 1; j < els.length; j++) {
      const a = els[i].getBoundingClientRect(), b = els[j].getBoundingClientRect()
      if (a.width === 0 || b.width === 0 || a.height === 0 || b.height === 0) continue
      const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left)
      const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
      if (ox > 1 && oy > 1) pairs.push(`${selector}:${i}-${j}`)
    }
    return pairs
  }
  const descLabel = (entry) => {
    try {
      const label = entry?.desc?.label
      return typeof label === 'function' ? label() : (label ?? null)
    } catch { return null }
  }
  const collectSurface = () => {
    const page = gsEl()
    const sidebarEntry = registered.get('sidebar.panellist')
    const settingsEntry = registered.get('settings.section')
    const mainEntry = registered.get('main')
    const item = document.querySelector('.harnessSidebarItem')
    const sidebar = {
      registered: sidebarEntry !== undefined, label: descLabel(sidebarEntry),
      mainRegistered: mainEntry !== undefined,
      itemPresent: item !== null, itemLabel: text(item),
      hasIcon: item?.querySelector('svg.smp-sidebarIcon') !== undefined && item?.querySelector('svg.smp-sidebarIcon') !== null,
    }
    const settings = { registered: settingsEntry !== undefined, label: descLabel(settingsEntry) }
    const base = { surface, sidebar, settings, slotNames: [...registered.keys()] }
    if (page === null) return { ...base, global: null }
    const rect = page.getBoundingClientRect()
    const tiers = Object.fromEntries([...page.querySelectorAll('.smp-gsModel')].map((row) => [row.dataset.key, row.querySelector('.smp-gsTier')?.value ?? null]))
    const templates = [...page.querySelectorAll('.smp-gsTemplateButton')].map((button) => ({ tier: button.dataset.tier, text: text(button), disabled: button.disabled }))
    const presetSelect = page.querySelector('.smp-gsPresetSelect')
    const priceRows = [...page.querySelectorAll('.smp-gsPriceRow')].map((row) => ({
      key: row.dataset.key, name: text(row.querySelector('.smp-gsPriceName')),
      values: Object.fromEntries([...row.querySelectorAll('.smp-gsPriceInput')].map((input) => [input.dataset.field, input.value])),
      fields: [...row.querySelectorAll('.smp-gsPriceInput')].map((input) => input.dataset.field),
    }))
    const defaultSummary = page.querySelector('.smp-gsDefaultSummary')
    return {
      ...base,
      global: {
        rect: rectFacts(rect), scrollHeight: page.scrollHeight, clientHeight: page.clientHeight,
        scrolls: page.scrollHeight > page.clientHeight, clientWidth: page.clientWidth, scrollWidth: page.scrollWidth,
        hScroll: page.scrollWidth > page.clientWidth + 1, bodyHScroll: document.documentElement.scrollWidth > window.innerWidth + 1,
        title: text(page.querySelector('.smp-gsTitle')), description: text(page.querySelector('.smp-gsDesc')),
        notices: [...page.querySelectorAll('.smp-gsNotice')].map(text),
        errors: [...page.querySelectorAll('[role=alert]')].map(text),
        empties: [...page.querySelectorAll('.smp-empty')].map(text),
        sections: [...page.querySelectorAll('.smp-gsSection')].map((section) => section.dataset.section),
        groups: [...page.querySelectorAll('.smp-gsGroup')].map((group) => ({ id: group.dataset.provider, title: text(group.querySelector('.smp-gsGroupTitle')), count: group.querySelectorAll('.smp-gsModel').length })),
        modelCount: page.querySelectorAll('.smp-gsModel').length, tierControlCount: page.querySelectorAll('.smp-gsTier').length,
        tiers, tierDisabled: [...page.querySelectorAll('.smp-gsTier')].every((select) => select.disabled),
        templates,
        defaultSummary: text(defaultSummary), hasDefault: defaultSummary?.dataset.hasDefault ?? null,
        hasClearDefault: page.querySelector('.smp-gsDefaultClear') !== null,
        clearDefaultDisabled: page.querySelector('.smp-gsDefaultClear')?.disabled ?? null,
        presets: {
          quicks: [...page.querySelectorAll('.smp-gsPresetQuick')].map((button) => ({ id: button.dataset.presetId, text: text(button), disabled: button.disabled })),
          options: [...page.querySelectorAll('.smp-gsPresetSelect option')].map((option) => ({ value: option.value, text: text(option) })),
          selected: presetSelect?.value ?? null, selectDisabled: presetSelect?.disabled ?? null,
          nameValue: page.querySelector('.smp-gsPresetName')?.value ?? null,
          saveDisabled: page.querySelector('.smp-gsPresetSave')?.disabled ?? null,
          defaultDisabled: page.querySelector('.smp-gsPresetDefault')?.disabled ?? null,
          deleteDisabled: page.querySelector('.smp-gsPresetDelete')?.disabled ?? null,
        },
        currency: page.querySelector('.smp-gsCurrency')?.value ?? null,
        prices: priceRows,
        footerNote: text(page.querySelector('.smp-gsFooterNote')),
        overlaps: [
          ...overlapPairsIn(page, '.smp-gsTemplateButton'), ...overlapPairsIn(page, '.smp-gsPresetQuick'),
          ...overlapPairsIn(page, '.smp-gsPresetRow > *'), ...overlapPairsIn(page, '.smp-gsPriceField'),
        ],
        pageText: text(page).slice(0, 3000),
        calls: calls.slice(), lastSettingsSet, lastPriceSet, lastPoolSet,
        state: { presets: structuredClone(state.presets), newSession: state.newSession === null ? null : structuredClone(state.newSession), currency: state.currency, tiers: structuredClone(state.tiers), prices: structuredClone(state.prices) },
      },
    }
  }
  const collect = () => {
    const surfaceFacts = collectSurface()
    const trigger = document.querySelector('.smp-trigger')
    const panel = panelEl()
    const triggerFacts = trigger === null ? null : {
      text: text(trigger), value: text(trigger.querySelector('.smp-triggerValue')),
      dataPool: trigger.dataset.pool ?? null, dataError: trigger.dataset.error ?? null, dataTeam: trigger.dataset.team ?? null,
      expanded: trigger.getAttribute('aria-expanded'), ariaLabel: trigger.getAttribute('aria-label'), title: trigger.getAttribute('title'),
      rect: rectFacts(trigger.getBoundingClientRect()),
    }
    if (panel === null) {
      return {
        scene, act: actParam, tabParam, lang, dark, narrow, teamOff, teamFail, budgetParam, darkTheme: document.body.hasAttribute('data-ds-dark-theme'),
        viewport: { w: window.innerWidth, h: window.innerHeight }, pageErrors: window.__harnessErrors ?? [],
        trigger: triggerFacts, panelOpen: false, calls: calls.slice(), openedSessions, lastTeamEnable,
        ...surfaceFacts,
        bodyHScroll: document.documentElement.scrollWidth > window.innerWidth + 1,
      }
    }
    const panelRect = panel.getBoundingClientRect()
    const inside = (el) => {
      const rect = el.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) return true
      return rect.left >= panelRect.left - 1 && rect.right <= panelRect.right + 1
    }
    const overflowing = [...panel.querySelectorAll('*')].filter((el) => !inside(el))
      .map((el) => (typeof el.className === 'string' && el.className !== '' ? '.' + el.className.split(/\s+/).join('.') : el.tagName.toLowerCase())).slice(0, 15)
    const tabs = [...panel.querySelectorAll('.smp-tab')].map((tab) => ({ tab: tab.dataset.tab, selected: tab.getAttribute('aria-selected'), text: text(tab) }))
    const activeTab = tabs.find((tab) => tab.selected === 'true')?.tab ?? null
    const tabPanel = panel.querySelector('.smp-tabPanel')
    const overlapPairs = (selector) => {
      const els = [...panel.querySelectorAll(selector)]
      const pairs = []
      for (let i = 0; i < els.length; i++) for (let j = i + 1; j < els.length; j++) {
        const a = els[i].getBoundingClientRect(), b = els[j].getBoundingClientRect()
        if (a.width === 0 || b.width === 0 || a.height === 0 || b.height === 0) continue
        const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left)
        const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
        if (ox > 1 && oy > 1) pairs.push(`${selector}:${i}-${j}`)
      }
      return pairs
    }
    const rows = [...panel.querySelectorAll('.smp-row')].map((row) => ({
      checked: row.dataset.checked === 'true', name: text(row.querySelector('.smp-modelName')),
      hasTier: row.querySelector('.smp-tier') !== null, tier: row.querySelector('.smp-tier')?.value ?? null,
      hasEffort: row.querySelector('.smp-effort') !== null, effort: row.querySelector('.smp-effort')?.value ?? null,
      unsupportedEffort: text(row.querySelector('.smp-mute')),
    }))
    const children = [...panel.querySelectorAll('.smp-child')].map((row) => {
      const promptInput = row.querySelector('.smp-childPromptInput')
      const promptSend = row.querySelector('.smp-childPromptSend')
      return {
        id: row.dataset.childId, head: text(row.querySelector('.smp-childHead')),
        name: text(row.querySelector('.smp-childName')), status: text(row.querySelector('.smp-status')),
        badge: text(row.querySelector('.smp-badge')),
        meta: [...row.querySelectorAll('.smp-meta')].map((item) => text(item)),
        modelSelect: row.querySelector('.smp-childModel')?.value ?? null,
        effortSelect: row.querySelector('.smp-childEffort')?.value ?? null,
        actions: [...row.querySelectorAll('.smp-childActions button')].map((button) => ({ cls: button.className.replace(/smp-button smp-small /, ''), text: text(button) })),
        hasOpen: row.querySelector('.smp-childOpen') !== null, hasInterrupt: row.querySelector('.smp-childInterrupt') !== null,
        hasResume: row.querySelector('.smp-childResume') !== null,
        promptInput: promptInput !== null, promptValue: promptInput?.value ?? null, promptSendDisabled: promptSend?.disabled ?? null,
        notice: text(row.querySelector('.smp-notice')), errors: [...row.querySelectorAll('[role=alert]')].map(text),
        isRunning: row.querySelector('.smp-dot')?.dataset.running ?? null,
      }
    })
    const usageTotals = [...panel.querySelectorAll('.smp-usageCell')].map((cell) => ({ label: text(cell.querySelector('.smp-usageLabel')), value: text(cell.querySelector('.smp-usageValue')) }))
    const usageRows = [...panel.querySelectorAll('.smp-usageRow')].map((row) => ({
      id: row.dataset.childId, head: text(row.querySelector('.smp-usageHead')), name: text(row.querySelector('.smp-usageName')),
      badge: text(row.querySelector('.smp-badge')), meta: [...row.querySelectorAll('.smp-meta')].map((item) => text(item)),
      status: text(row.querySelector('.smp-status')), isRunning: row.querySelector('.smp-dot')?.dataset.running ?? null,
    }))
    const prices = [...panel.querySelectorAll('.smp-priceRow')].map((row) => ({
      key: row.dataset.key, name: text(row.querySelector('.smp-priceName')),
      values: Object.fromEntries([...row.querySelectorAll('.smp-priceInput')].map((input) => [input.dataset.field, input.value])),
      fields: [...row.querySelectorAll('.smp-priceInput')].map((input) => input.dataset.field),
    }))
    const presetSelect = panel.querySelector('.smp-presetSelect')
    const bannerNodes = [...panel.querySelectorAll('.smp-banner')].map((node) => ({ tone: node.dataset.tone, text: text(node) }))
    return {
      scene, act: actParam, tabParam, lang, dark, narrow, teamOff, teamFail, budgetParam, darkTheme: document.body.hasAttribute('data-ds-dark-theme'),
      viewport: { w: window.innerWidth, h: window.innerHeight }, pageErrors: window.__harnessErrors ?? [],
      trigger: triggerFacts, panelOpen: true,
      ...surfaceFacts,
      panel: {
        rect: rectFacts(panelRect), scrollHeight: panel.scrollHeight, clientHeight: panel.clientHeight,
        scrolls: panel.scrollHeight > panel.clientHeight, clientWidth: panel.clientWidth, scrollWidth: panel.scrollWidth,
        hScroll: panel.scrollWidth > panel.clientWidth + 1, overflowing,
        tabPanelWidth: tabPanel === null ? null : { client: tabPanel.clientWidth, scroll: tabPanel.scrollWidth },
      },
      tabs, activeTab, tabPanel: tabPanel?.dataset.tab ?? null,
      tabPanelCount: panel.querySelectorAll('.smp-tabPanel').length,
      header: { title: text(panel.querySelector('.smp-title')), clearInHeader: panel.querySelector('.smp-header .smp-headerClear') !== null, clearDisabled: panel.querySelector('.smp-headerClear')?.disabled ?? null, description: text(panel.querySelector('.smp-desc')) },
      banners: bannerNodes,
      hints: [...panel.querySelectorAll('.smp-hint')].map((node) => ({ tone: node.dataset.tone, text: text(node) })),
      notes: [...panel.querySelectorAll('.smp-note')].map(text),
      emptyTexts: [...panel.querySelectorAll('.smp-empty')].map(text),
      errors: [...panel.querySelectorAll('[role=alert]')].map(text),
      notices: [...panel.querySelectorAll('.smp-notice')].map(text),
      policy: {
        defaultTier: panel.querySelector('.smp-policyDefault')?.value ?? null,
        assignActive: panel.querySelector('.smp-assign[data-active="true"]')?.dataset.value ?? null,
        forkActive: panel.querySelector('.smp-fork[data-active="true"]')?.dataset.value ?? null,
        autoUpgradeActive: panel.querySelector('.smp-autoUpgrade[data-active="true"]')?.dataset.value ?? null,
        hasAutoUpgrade: panel.querySelector('.smp-autoUpgrade') !== null,
        label: text(panel.querySelector('.smp-policyRow .smp-policyLabel')),
      },
      rows,
      selectedCount: rows.filter((row) => row.checked).length,
      children, usageTotals, usageRows, prices,
      currency: panel.querySelector('.smp-currency')?.value ?? null,
      presets: {
        builtins: [...panel.querySelectorAll('.smp-presetBuiltin')].map((button) => ({ tier: button.dataset.tier, text: text(button), disabled: button.disabled })),
        quicks: [...panel.querySelectorAll('.smp-presetQuick')].map((button) => ({ id: button.dataset.presetId, text: text(button), disabled: button.disabled })),
        options: [...panel.querySelectorAll('.smp-presetSelect option')].map((option) => ({ value: option.value, text: text(option) })),
        selected: presetSelect?.value ?? null, disabled: presetSelect?.disabled ?? null,
        nameValue: panel.querySelector('.smp-presetName')?.value ?? null,
        hasSave: panel.querySelector('.smp-presetSave') !== null, hasApply: panel.querySelector('.smp-presetApply') !== null,
        hasDelete: panel.querySelector('.smp-presetDelete') !== null, deleteDisabled: panel.querySelector('.smp-presetDelete')?.disabled ?? null,
        hasDefault: panel.querySelector('.smp-presetDefault') !== null, hasClearDefault: panel.querySelector('.smp-presetDefaultClear') !== null,
        defaultDisabled: panel.querySelector('.smp-presetDefault')?.disabled ?? null,
      },
      budget: {
        mode: panel.querySelector('.smp-budgetMode')?.value ?? null,
        tokens: panel.querySelector('.smp-budgetTokens')?.value ?? null,
        money: panel.querySelector('.smp-budgetMoney')?.value ?? null,
        hasBudgetMode: panel.querySelector('.smp-budgetMode') !== null,
      },
      enable: {
        triggerPresent: trigger !== null, panelButton: panel.querySelector('.smp-enableTeam') !== null,
        box: panel.querySelector('.smp-enableBox') !== null, panelButtonDisabled: panel.querySelector('.smp-enableTeam')?.disabled ?? null,
      },
      overlaps: [
        ...overlapPairs('.smp-tab'), ...overlapPairs('.smp-childActions button'), ...overlapPairs('.smp-childPrompt > *'),
        ...overlapPairs('.smp-priceField'), ...overlapPairs('.smp-usageCell'), ...overlapPairs('.smp-presetBuiltins button'),
        ...overlapPairs('.smp-presetQuicks button'),
        ...overlapPairs('.smp-policyRow > *'), ...overlapPairs('.smp-childHead > *'), ...overlapPairs('.smp-usageHead > *'),
      ],
      bodyHScroll: document.documentElement.scrollWidth > window.innerWidth + 1,
      panelText: text(panel).slice(0, 3000),
      calls: calls.slice(),
      counts: { poolGet: calls.filter((name) => name === 'pool/get').length, poolSet: calls.filter((name) => name === 'pool/set').length, childSelect: calls.filter((name) => name === 'child/select').length },
      lastPoolSet, lastSettingsSet, lastPriceSet, lastChildSelect, lastInterrupt, lastPrompt, lastResume, lastTeamEnable, openedSessions,
      tiers: structuredClone(state.tiers),
    }
  }

  // ---------------------------------------------------------------- boot
  const run = async () => {
    try {
      mod.factory((name) => { if (name === 'react') return React; throw new Error('unexpected require ' + name) }).apply(ctx)
      const Portal = ({ children }) => ReactDOM.createPortal(children, document.body)
      const surfaceEntry = surface === 'popover' ? registered.get('conversation.input.right') : registered.get('main')
      if (surfaceEntry === undefined) throw new Error('missing registered component for surface ' + surface)
      if (surface === 'popover') {
        const root = ReactDOM.createRoot(document.getElementById('slot'))
        renderRoot = () => {
          root.render(h(surfaceEntry.Component, {
            sessionId: SID, t,
            useSession: (selector) => selector({ subagent: addressed ? { id: 'child-session' } : null }),
            useSessions: (selector) => selector({ byId: { [SID]: { origin: listed ? 'subagent' : 'root' } } }),
            useProjection: (key) => projectionsBySession[SID].values[key],
            useDocumentPortal: () => Portal,
          }))
        }
        renderRoot()
        await sleep(150)
        const trigger = document.querySelector('.smp-trigger')
        if (trigger !== null) {
          trigger.click()
          await sleep(220)
          if (panelEl() === null) { trigger.click(); await sleep(220) }
        }
        if (panelEl() !== null && tabParam !== 'pool') {
          document.querySelector(`.smp-tab[data-tab="${tabParam}"]`)?.click()
          await sleep(100)
        }
      } else {
        const sidebarEntry = registered.get('sidebar.panellist')
        const settingsEntry = registered.get('settings.section')
        document.getElementById('app').style.display = 'none'
        const style = document.createElement('style')
        style.textContent = `
          .harnessShell { position: fixed; inset: 0; display: flex; min-height: 0; background: var(--dsw-alias-bg-layer-0, var(--dsw-alias-bg-layer-1)); }
          .harnessSidebar { flex: 0 0 180px; display: flex; flex-direction: column; gap: 4px; padding: 12px 8px; border-right: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); }
          .harnessSidebarItem { display: flex; align-items: center; gap: 8px; width: 100%; height: 34px; padding: 0 10px; border: none; border-radius: 8px; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
          .harnessSidebarItem[data-active="true"] { background: var(--dsw-alias-interactive-bg-active, var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2))); }
          .harnessSidebarItem svg { flex: 0 0 auto; }
          .harnessMain { flex: 1 1 auto; min-width: 0; min-height: 0; overflow: hidden; display: flex; }
          .harnessMain > * { flex: 1 1 auto; min-width: 0; }
          .harnessSettingsWrap { flex: 1 1 auto; min-width: 0; height: 100%; overflow: auto; padding: 24px clamp(16px, 4vw, 40px); }
          .harnessSettingsWrap > * { max-width: 920px; margin: 0 auto; }
          @media (max-width: 640px) { .harnessSidebar { display: none; } }
        `
        document.head.append(style)
        const host = document.createElement('div')
        host.id = 'surfaceHost'
        host.style.cssText = 'position:fixed;inset:0;z-index:1;'
        document.body.append(host)
        function Shell() {
          const [view, setView] = React.useState(surface === 'settings' ? 'settings' : 'main')
          return h('div', { className: 'harnessShell' },
            h('aside', { className: 'harnessSidebar' },
              sidebarEntry !== undefined && h('button', {
                type: 'button', className: 'harnessSidebarItem', 'data-active': view === 'main' ? 'true' : 'false',
                title: descLabel(sidebarEntry) ?? '', 'aria-label': descLabel(sidebarEntry) ?? '',
                onClick: () => { setView('main') },
              }, h(sidebarEntry.Component, { size: 18 }), h('span', null, descLabel(sidebarEntry) ?? 'sidebar'))),
            h('div', { className: 'harnessMain' },
              view === 'settings' && settingsEntry !== undefined
                ? h('div', { className: 'harnessSettingsWrap' }, h(settingsEntry.Component, { t }))
                : h(surfaceEntry.Component, { t })))
        }
        const root = ReactDOM.createRoot(host)
        renderRoot = () => { root.render(h(Shell)) }
        renderRoot()
        await sleep(250)
      }
      for (const step of actParam.split(';')) {
        if (step.trim() === '') continue
        await runStep(step.trim())
        await sleep(130)
      }
      if (params.get('scroll') === 'bottom' && panelEl() !== null) { panelEl().scrollTop = panelEl().scrollHeight; await sleep(60) }
      await sleep(120)
      finish(collect())
    } catch (failure) {
      finish({ error: String(failure?.stack || failure), scene, act: actParam, tabParam, lang, pageErrors: window.__harnessErrors ?? [] })
    }
  }
  run()
})()
