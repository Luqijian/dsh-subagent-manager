/**
 * Host smoke tests for dsh-subagent-manager against the v2 RPC contract
 * (docs/RPC.md) and the PLAN (P1 + P2 acceptance).
 *
 * Run: node --test test/smoke.mjs   (or: node --test 'test/**\/*.mjs')
 *
 * Billing convention (PLAN §8.2, settled by the DSH TokenUsage docs: the counts
 * are DISJOINT — `inputTokens` is uncached input only, cached prompt tokens are
 * reported separately in `cacheReadTokens` / `cacheWriteTokens`), confirmed by lead:
 *
 *   billed input = inputTokens + cacheReadTokens + cacheWriteTokens
 *   cost         = (inputTokens*input + outputTokens*output
 *                   + cacheReadTokens*cacheRead + cacheWriteTokens*cacheWrite) / 1e6
 *   cacheHitRate = cacheReadTokens / billedInput
 *
 * All expected-cost arithmetic goes through expectedCost()/expectedHitRate()
 * (and the `usage()` helper's totalTokens), so a convention change is a
 * one-place edit here.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply, inject, name } from '../index.js'

// ------------------------------------------------------------------ fixtures --

const OWNER = { principal: { kind: 'owner' } }

const CHAT = { provider: 'deepseek-account', model: 'deepseek-chat' }
const GLM = { provider: 'zhipu', model: 'glm-4.6' }

const CATALOG = {
  routableProviders: ['deepseek-account', 'zhipu'],
  groups: [
    {
      id: 'deepseek-account',
      name: 'DeepSeek',
      models: [
        {
          id: 'deepseek-chat',
          name: 'DeepSeek Chat',
          reasoning: { efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }], defaultEffort: 'medium' },
        },
        { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] } },
        { id: 'deepseek-vl', name: 'DeepSeek VL' },
        { id: 'shared-model', name: 'Shared Model', reasoning: { efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }] } },
      ],
    },
    {
      id: 'zhipu',
      name: 'Zhipu',
      models: [
        { id: 'glm-4.6', name: 'GLM 4.6', reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] } },
        { id: 'glm-4-flash', name: 'GLM 4 Flash' },
        { id: 'shared-model', name: 'Shared Model' },
      ],
    },
    { id: 'other', name: 'Other', models: [{ id: 'x', name: 'X' }] },
  ],
}

const NEW_DEFAULTS = {
  version: 2,
  routes: [],
  assign: 'tier-first',
  defaultTier: 'light',
  fork: 'inherit',
  budget: null,
  autoUpgrade: 'off',
}

const jsonClone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)))
const tick = () => new Promise((resolve) => setImmediate(resolve))
const settle = () => new Promise((resolve) => setTimeout(resolve, 25))

/** In-memory storage backend with the v1 kv facet shape and v2 tables. */
function createStorage(initial = {}) {
  const seed = jsonClone(initial) ?? {}
  const tables = { sessions: {}, usage: {}, settings: {}, ...seed }
  const calls = []
  const opened = []
  const backend = {
    names: () => ['sqlite', 'none'],
    get: (backendName) => (backendName === 'none'
      ? {}
      : {
        kv: {
          open: async (descriptor) => {
            opened.push(descriptor)
            return {
              loadAll: async () => ({ tables: jsonClone(tables) }),
              putRecord: async (table, key, value) => {
                calls.push({ op: 'put', table, key, value: jsonClone(value) })
                if (tables[table] === undefined) tables[table] = {}
                tables[table][key] = jsonClone(value)
              },
              deleteRecord: async (table, key) => {
                calls.push({ op: 'delete', table, key })
                if (tables[table] !== undefined) delete tables[table][key]
              },
              close: async () => {},
            }
          },
        },
      }),
  }
  return { tables, calls, opened, backend, storage: { backend } }
}

function createFake(options = {}) {
  const log = []
  const listeners = new Map()
  const disposers = []
  const calls = {
    activated: [],
    selectModel: [],
    prompt: [],
    interrupt: [],
    systemPromptContexts: [],
    inject: [],
    listDescendants: [],
    setEnabled: [],
  }
  const order = []
  const storage = options.storage ?? createStorage(options.tables)
  const catalog = options.catalog ?? jsonClone(CATALOG)
  const state = { teamEnabled: options.teamEnabled ?? true }
  let descendants = options.descendants ?? []

  const parent = { id: 'lead', session: { id: 'lead' } }
  const childAgent = { id: 'child-agent', session: { id: 'child-session' } }
  const agents = new Map([['lead', parent]])
  const sessions = new Map(Object.entries(options.sessions ?? {}))
  const rpcHandlers = new Map()

  const systemPrompt = {
    context: (definition) => {
      calls.systemPromptContexts.push(definition)
      return () => {}
    },
  }
  const agentTeams = {
    isEnabled: () => state.teamEnabled,
    setEnabled: async (agent, enabled, signal) => {
      calls.setEnabled.push({ agent, enabled, signal })
      if (options.setEnabledThrows) throw new Error('setEnabled failed')
      state.teamEnabled = enabled === true
    },
  }

  const subagents = {
    rootOf: (agent) => {
      if (typeof options.rootOf === 'function') return options.rootOf(agent)
      return agent === parent || agent === childAgent ? parent : undefined
    },
    getProvider: (providerName) => {
      if (typeof options.getProvider === 'function') return options.getProvider(providerName)
      return ({ spawn: { inheritsParentContext: false }, fork: { inheritsParentContext: true } })[providerName]
    },
    async startActivation(spec) {
      calls.activated.push(spec)
      return { childId: `c${calls.activated.length}` }
    },
    async selectModel(childId, selection, authority, signal) {
      calls.selectModel.push({ childId, selection, authority, signal })
      order.push(['selectModel', childId])
      return selection
    },
    async prompt(request) {
      calls.prompt.push(request)
      order.push(['prompt', request?.childSessionId])
      assert.equal(typeof request?.requestId, 'string', 'prompt request needs a string requestId')
      assert.ok(request.requestId.length > 0, 'prompt requestId must not be empty')
      assert.equal(typeof request?.childSessionId, 'string', 'prompt request needs childSessionId')
      assert.ok(['queue', 'steer'].includes(request?.delivery), `prompt delivery must be queue|steer, got ${request?.delivery}`)
      assert.ok(Array.isArray(request?.content), 'prompt content must be an array of text parts')
      for (const part of request.content) {
        assert.equal(part?.type, 'text', 'prompt content parts must be { type: "text", text }')
        assert.equal(typeof part?.text, 'string', 'prompt content parts need text')
      }
      return { messageId: `message-${calls.prompt.length}` }
    },
    interrupt(targetSessionId, authority) {
      calls.interrupt.push({ targetSessionId, authority })
      order.push(['interrupt', targetSessionId])
    },
    listDescendants: async (rootId) => {
      calls.listDescendants.push({ rootId })
      return typeof descendants === 'function' ? descendants(rootId) : descendants
    },
  }

  const originalStartActivation = subagents.startActivation
  let disposed = false
  const ctx = {
    logger: {
      info: (message) => log.push(['info', String(message)]),
      warn: (message) => log.push(['warn', String(message)]),
      error: (message) => log.push(['error', String(message)]),
    },
    get(key) {
      if (key === 'storage') return storage.storage
      if (key === 'agentTeams') return agentTeams
      if (key === 'systemPrompt') return systemPrompt
      return undefined
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') {
        disposers.push(dispose)
        return dispose
      }
      return () => {}
    },
    modelController: {
      catalog: async () => {
        if (options.catalogThrows) throw new Error('catalog unavailable')
        return catalog
      },
    },
    agents: { get: (id) => agents.get(id), list: () => [...agents.values()] },
    subagents,
    sessions: {
      get: (id) => sessions.get(id),
      list: () => [...sessions.values()],
    },
    connection: {
      rpc: {
        handle: (channel, handler) => {
          rpcHandlers.set(channel, handler)
          return async () => { rpcHandlers.delete(channel) }
        },
      },
    },
    inject: (deps, callback) => {
      const list = Array.isArray(deps) ? deps : [deps]
      calls.inject.push(list)
      if (typeof callback !== 'function') return undefined
      const scope = {
        systemPrompt,
        agentTeams,
        subagents,
        agents: ctx.agents,
        modelController: ctx.modelController,
        connection: ctx.connection,
        sessions: ctx.sessions,
        logger: ctx.logger,
        get: ctx.get,
        effect: ctx.effect,
        on: ctx.on,
        inject: ctx.inject,
      }
      const result = callback(scope)
      if (typeof result === 'function') disposers.push(result)
      return () => {}
    },
    on: (event, listener) => {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      return () => {
        const index = list.indexOf(listener)
        if (index >= 0) list.splice(index, 1)
      }
    },
    agentTeams,
    systemPrompt,
  }

  const h = {
    ctx,
    originalStartActivation,
    storage,
    parent,
    childAgent,
    calls,
    order,
    log,
    state,
    setDescendants: (value) => { descendants = value },
    addSession: (id, session) => { sessions.set(id, session) },
    call: async (method, payload = {}, peer = OWNER) => {
      const handler = rpcHandlers.get('/subagent-manager')
      assert.ok(handler, 'RPC handler must be registered on /subagent-manager')
      return handler(method, payload, undefined, peer)
    },
    emit: async (event, payload) => {
      for (const listener of [...(listeners.get(event) ?? [])]) await listener(payload)
    },
    errors: () => log.filter(([level]) => level === 'error'),
    warns: () => log.filter(([level]) => level === 'warn'),
    dispose: async () => {
      if (disposed) return
      disposed = true
      for (const dispose of disposers.reverse()) {
        try { await dispose() } catch { /* already asserted elsewhere */ }
      }
      for (const list of listeners.values()) list.length = 0
    },
  }
  return h
}

async function harness(t, options = {}) {
  const h = createFake(options)
  await apply(h.ctx)
  await tick()
  t.after(async () => {
    await h.dispose()
    assert.deepEqual(h.errors(), [], `plugin must not log errors: ${JSON.stringify(h.errors())}`)
  })
  // Warm the plugin's storage-ready path so later steps are deterministic.
  const warm = await h.call('pool/get', { sessionId: '__smoke_warm__' })
  assert.equal(warm.ok, true, `pool/get warm-up failed: ${JSON.stringify(warm)}`)
  return h
}

async function rpcOk(h, method, payload = {}) {
  const result = await h.call(method, payload)
  assert.equal(result?.ok, true, `${method} should succeed: ${JSON.stringify(result)}`)
  return result.value
}

async function rpcErr(h, method, payload = {}, peer = OWNER) {
  const result = await h.call(method, payload, peer)
  assert.equal(result?.ok, false, `${method} should fail: ${JSON.stringify(result)}`)
  return result.error ?? {}
}

async function setPolicy(h, routes, extra = {}, sessionId = 'lead') {
  const payload = { sessionId, ...extra }
  if (routes !== undefined) payload.routes = routes
  return rpcOk(h, 'pool/set', payload)
}

async function delegate(h, agentOptions, provider = 'spawn', parent = h.parent) {
  const spec = { provider, parent, prompt: [] }
  if (agentOptions !== undefined) spec.agentOptions = agentOptions
  const before = h.calls.activated.length
  await h.ctx.subagents.startActivation(spec)
  assert.equal(h.calls.activated.length, before + 1, 'activation must reach the original startActivation exactly once')
  return h.calls.activated.at(-1)
}

async function promptContext(h) {
  const started = Date.now()
  for (;;) {
    const found = h.calls.systemPromptContexts.find((definition) => definition?.name === 'subagent:manager')
    if (found !== undefined) return found
    if (Date.now() - started > 500) assert.fail('systemPrompt context "subagent:manager" was not registered')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

async function renderPrompt(h, agent, signal) {
  const definition = await promptContext(h)
  const value = typeof definition.text === 'function'
    ? await definition.text({ agent, signal: signal ?? new AbortController().signal })
    : definition.text
  assert.equal(typeof value, 'string', 'prompt context text must resolve to a string')
  return value
}

const hasLine = (text, ...needles) => text
  .split('\n')
  .some((line) => needles.every((needle) => line.toLowerCase().includes(needle.toLowerCase())))

// ------------------------------------------------------------------ usage fakes --

function usage(inputTokens = 0, outputTokens = 0, cacheReadTokens = 0, cacheWriteTokens = 0, reasoningTokens = 0) {
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    reasoningTokens,
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
  }
}

function assistantEvent(seq, time, provider, model, tokenUsage) {
  return {
    type: 'assistant/message',
    seq,
    time,
    data: {
      turn: 1,
      step: seq + 1,
      message: { role: 'assistant', source: { kind: 'model', provider, model } },
      stream: [],
      usage: tokenUsage,
    },
  }
}

function selectionEvent(seq, time, provider, model, reasoningEffort) {
  const data = { provider, model }
  if (reasoningEffort !== undefined) data.reasoningEffort = reasoningEffort
  return { type: 'model/selection', seq, time, data }
}

function ownSession(id, events, extra = {}) {
  return {
    id,
    seq: events.length,
    ownEvents: () => events,
    snapshotEvents: () => events,
    readEvents: () => events,
    header: {},
    ...extra,
  }
}

const PRICES_CHAT = { input: 2, output: 8, cacheRead: 0.5, cacheWrite: 2.5 }
const PRICES_GLM = { input: 1, output: 4, cacheRead: 0.2, cacheWrite: 1 }

// Expected cost for one bucket under the disjoint TokenUsage convention.
function expectedCost(tokens, price) {
  return (
    tokens.inputTokens * price.input
    + tokens.outputTokens * price.output
    + tokens.cacheReadTokens * price.cacheRead
    + tokens.cacheWriteTokens * price.cacheWrite
  ) / 1e6
}

function expectedHitRate(tokens) {
  const billedInput = tokens.inputTokens + tokens.cacheReadTokens + tokens.cacheWriteTokens
  return tokens.cacheReadTokens / billedInput
}

function assertClose(actual, expectedValue, label) {
  assert.equal(typeof actual, 'number', `${label}: expected a number, got ${typeof actual}`)
  assert.ok(Math.abs(actual - expectedValue) < 1e-9, `${label}: expected ~${expectedValue}, got ${actual}`)
}

const USAGE_EXPECT = {
  'child-1': { inputTokens: 3000, outputTokens: 1500, cacheReadTokens: 400, cacheWriteTokens: 100, reasoningTokens: 50, totalTokens: 5000, requests: 2 },
  'child-2': { inputTokens: 500, outputTokens: 200, cacheReadTokens: 100, cacheWriteTokens: 0, reasoningTokens: 0, totalTokens: 800, requests: 1 },
  'child-fork': { inputTokens: 100, outputTokens: 50, cacheReadTokens: 20, cacheWriteTokens: 0, reasoningTokens: 0, totalTokens: 170, requests: 1 },
  'child-4': { inputTokens: 1000, outputTokens: 400, cacheReadTokens: 200, cacheWriteTokens: 50, reasoningTokens: 10, totalTokens: 1650, requests: 2 },
  total: { inputTokens: 4600, outputTokens: 2150, cacheReadTokens: 720, cacheWriteTokens: 150, reasoningTokens: 60, totalTokens: 7620, requests: 6 },
}
const CHILD4_GLM_TOKENS = { inputTokens: 400, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 50, reasoningTokens: 0, totalTokens: 550, requests: 1 }
const CHILD4_CHAT_TOKENS = { inputTokens: 600, outputTokens: 300, cacheReadTokens: 200, cacheWriteTokens: 0, reasoningTokens: 10, totalTokens: 1100, requests: 1 }

const USAGE_POOL = [
  { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'low', tier: 'light' },
  { provider: 'zhipu', model: 'glm-4.6', reasoningEffort: 'high', tier: 'heavy' },
]

/** Attach four child sessions (+ a diagnostic row) to a harness. */
function setupUsage(h) {
  const forkOwn = [assistantEvent(5, 3_000_000, 'deepseek-account', 'deepseek-chat', usage(100, 50, 20, 0, 0))]
  const forkInherited = [assistantEvent(0, 1_000, 'zhipu', 'glm-4.6', usage(9999, 9999, 0, 0, 0))]
  h.addSession('child-1', ownSession('child-1', [
    assistantEvent(0, 1_000_000, 'deepseek-account', 'deepseek-chat', usage(1000, 500, 400, 100, 50)),
    assistantEvent(1, 1_004_000, 'deepseek-account', 'deepseek-chat', usage(2000, 1000, 0, 0, 0)),
  ]))
  h.addSession('child-2', ownSession('child-2', [
    assistantEvent(0, 2_000_000, 'zhipu', 'glm-4.6', usage(500, 200, 100, 0, 0)),
  ]))
  h.addSession('child-fork', ownSession('child-fork', forkOwn, {
    inheritedEventCount: 1,
    snapshotEvents: () => [...forkInherited, ...forkOwn],
    readEvents: () => [...forkInherited, ...forkOwn],
  }))
  h.addSession('child-4', ownSession('child-4', [
    assistantEvent(0, 4_000_000, 'zhipu', 'glm-4.6', usage(400, 100, 0, 50, 0)),
    assistantEvent(1, 4_000_500, 'deepseek-account', 'deepseek-chat', usage(600, 300, 200, 0, 10)),
  ]))
  h.setDescendants([
    { id: 'child-1', kind: 'child', activity: 'inactive', mode: 'continuable', name: 'researcher', hasChildren: false, parentId: 'lead', depth: 1 },
    { id: 'child-2', kind: 'child', activity: 'inactive', mode: 'one-shot', name: 'builder', hasChildren: false, parentId: 'lead', depth: 1 },
    { id: 'child-fork', kind: 'child', activity: 'inactive', mode: 'continuable', name: 'forker', hasChildren: false, parentId: 'lead', depth: 1 },
    { id: 'child-4', kind: 'child', activity: 'running', mode: 'continuable', name: 'improver', hasChildren: false, parentId: 'lead', depth: 1 },
    { id: 'diagnostic-1', kind: 'diagnostic', reason: 'unavailable' },
  ])
}

function assertSummary(actual, expectedValue, label) {
  for (const key of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens', 'totalTokens', 'requests']) {
    assert.equal(actual?.[key], expectedValue[key], `${label}.${key}`)
  }
}

function tokensFromPersisted(persisted) {
  if (persisted?.tokens) return persisted.tokens
  const sum = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, requests: 0 }
  for (const bucket of Object.values(persisted?.routes ?? {})) {
    for (const key of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens', 'requests']) {
      sum[key] += typeof bucket?.[key] === 'number' ? bucket[key] : 0
    }
  }
  sum.totalTokens = sum.inputTokens + sum.outputTokens + sum.cacheReadTokens + sum.cacheWriteTokens
  return sum
}

function promptTextOf(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === 'string' ? part : String(part?.text ?? ''))).join('')
  }
  if (content !== null && typeof content === 'object' && typeof content.text === 'string') return content.text
  return JSON.stringify(content)
}

// =============================================================== exports & v1 ==

test('exports: name is subagent-manager and inject is exactly the four v1 services', () => {
  assert.equal(name, 'subagent-manager')
  assert.deepEqual(inject, ['subagents', 'agents', 'modelController', 'connection'])
})

test('rpc channel: registers through inject(["connection", "webServer"]) for DSH >= 0.3.0-rc.5', async (t) => {
  const h = await harness(t)
  assert.ok(
    h.calls.inject.some((deps) => deps.includes('connection') && deps.includes('webServer')),
    `channel must register inside an inject of connection + webServer: ${JSON.stringify(h.calls.inject)}`,
  )
  const result = await h.call('pool/get', { sessionId: '__channel_inject__' })
  assert.equal(result.ok, true, 'channel handler must be reachable through the inject scope')
})

test('v1 behavior: pool/set filters invalid, duplicate, unroutable routes and unsupported efforts', async (t) => {
  const h = await harness(t)
  const policy = await setPolicy(h, [
    { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'low' },
    { provider: 'deepseek-account', model: 'deepseek-reasoner' },
    { provider: 'other', model: 'x' }, // provider not routable
    { provider: 'deepseek-account', model: 'nope' }, // model not in catalog
    { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'bogus' }, // duplicate
    { provider: 'zhipu', model: 'glm-4.6', reasoningEffort: 'bogus' }, // unsupported effort -> dropped, route kept
    'junk',
    null,
    { provider: '', model: 'x' },
  ])
  assert.deepEqual(policy.routes, [
    { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'low' },
    { provider: 'deepseek-account', model: 'deepseek-reasoner' },
    { provider: 'zhipu', model: 'glm-4.6' },
  ])
  assert.equal(policy.version, 2)
  assert.ok(Array.isArray(h.storage.tables.sessions.lead?.routes), 'record must be stored as a v2 policy object')
  assert.deepEqual(h.storage.tables.sessions.lead.routes, policy.routes)
})

test('v1 behavior: migrated round-robin session rotates across the pool routes', async (t) => {
  const routes = [
    { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'low' },
    { provider: 'deepseek-account', model: 'deepseek-reasoner' },
  ]
  const h = await harness(t, { tables: { sessions: { lead: routes } } })
  const policy = await rpcOk(h, 'pool/get', { sessionId: 'lead' })
  assert.deepEqual(policy, {
    version: 2,
    routes,
    assign: 'round-robin',
    defaultTier: 'light',
    fork: 'pool',
    budget: null,
    autoUpgrade: 'off',
  })
  const first = await delegate(h)
  const second = await delegate(h)
  const third = await delegate(h)
  assert.deepEqual(first.agentOptions, routes[0])
  assert.deepEqual(second.agentOptions, routes[1])
  assert.deepEqual(third.agentOptions, routes[0])
})

test('v1 behavior: explicit in-pool route is kept, requested effort wins, route effort applies otherwise', async (t) => {
  const routes = [
    { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'low' },
    { provider: 'deepseek-account', model: 'deepseek-reasoner' },
  ]
  const h = await harness(t, { tables: { sessions: { lead: routes } } })
  // requested effort wins, unrecognised fields are preserved
  const withEffort = await delegate(h, { provider: 'deepseek-account', model: 'deepseek-reasoner', reasoningEffort: 'low', maxTokens: 5 })
  assert.deepEqual(withEffort.agentOptions, {
    provider: 'deepseek-account',
    model: 'deepseek-reasoner',
    reasoningEffort: 'low',
    maxTokens: 5,
  })
  // no requested effort -> the route's own effort
  const routeEffort = await delegate(h, { provider: 'deepseek-account', model: 'deepseek-chat' })
  assert.deepEqual(routeEffort.agentOptions, {
    provider: 'deepseek-account',
    model: 'deepseek-chat',
    reasoningEffort: 'low',
  })
})

test('v1 behavior: explicit out-of-pool route is rewritten by the pool', async (t) => {
  const routes = [
    { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'low' },
    { provider: 'deepseek-account', model: 'deepseek-reasoner' },
  ]
  const h = await harness(t, { tables: { sessions: { lead: routes } } })
  const spec = await delegate(h, { provider: 'other', model: 'x' })
  assert.deepEqual(spec.agentOptions, routes[0])
})

test('v1 behavior: unrelated parent passes through untouched', async (t) => {
  const h = await harness(t, {
    tables: { sessions: { lead: [{ provider: 'deepseek-account', model: 'deepseek-chat' }] } },
  })
  const unrelated = { id: 'z', session: { id: 'z' } }
  const withOptions = await delegate(h, { provider: 'p', model: 'm' }, 'spawn', unrelated)
  assert.deepEqual(withOptions.agentOptions, { provider: 'p', model: 'm' })
  const bare = await delegate(h, undefined, 'spawn', unrelated)
  assert.equal(bare.agentOptions, undefined)
})

test('v1 behavior: child/select validates the route and records user authority; unknown method/forbidden rejected', async (t) => {
  const h = await harness(t)
  const selected = await rpcOk(h, 'child/select', {
    childId: 'c1',
    provider: 'deepseek-account',
    model: 'deepseek-chat',
    reasoningEffort: 'high',
  })
  assert.deepEqual(selected, {
    selected: { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'high' },
  })
  assert.equal(h.calls.selectModel.length, 1)
  assert.equal(h.calls.selectModel[0].childId, 'c1')
  assert.deepEqual(h.calls.selectModel[0].selection, {
    provider: 'deepseek-account',
    model: 'deepseek-chat',
    reasoningEffort: 'high',
  })
  assert.deepEqual(h.calls.selectModel[0].authority, { kind: 'user' })

  // effort not supported by the model -> dropped
  const noEffort = await rpcOk(h, 'child/select', {
    childId: 'c1',
    provider: 'deepseek-account',
    model: 'deepseek-vl',
    reasoningEffort: 'high',
  })
  assert.deepEqual(noEffort.selected, { provider: 'deepseek-account', model: 'deepseek-vl' })
  assert.equal('reasoningEffort' in noEffort.selected, false)

  assert.equal((await rpcErr(h, 'child/select', { childId: 'c1', provider: 'other', model: 'x' })).code, 'subagent-manager/failed')
  assert.equal((await rpcErr(h, 'child/select', { childId: 'c1', provider: 'deepseek-account', model: 'nope' })).code, 'subagent-manager/failed')
  assert.equal((await rpcErr(h, 'child/select', { provider: 'deepseek-account', model: 'deepseek-chat' })).code, 'subagent-manager/failed')
  assert.equal((await rpcErr(h, 'child/select', { childId: 'c1', model: 'deepseek-chat' })).code, 'subagent-manager/failed')

  assert.equal((await rpcErr(h, 'bogus', {})).code, 'subagent-manager/unknown-method')
  assert.equal((await rpcErr(h, 'pool/get', {}, { principal: { kind: 'other' } })).code, 'subagent-manager/forbidden')
  assert.equal((await rpcErr(h, 'pool/get', {})).code, 'subagent-manager/failed')

  // selectModel failure becomes an error envelope, not a throw
  const original = h.ctx.subagents.selectModel
  h.ctx.subagents.selectModel = async () => { throw new Error('select failed') }
  assert.equal((await rpcErr(h, 'child/select', { childId: 'c1', provider: 'deepseek-account', model: 'deepseek-chat' })).code, 'subagent-manager/failed')
  h.ctx.subagents.selectModel = original
})

test('v1 behavior: catalog returns modelController.catalog() unchanged', async (t) => {
  const h = await harness(t)
  const value = await rpcOk(h, 'catalog', {})
  assert.deepEqual(value, CATALOG)
  assert.equal(value.groups.length, 3)
})

test('v1 behavior: clearing the pool deletes the record, returns defaults and restores passthrough', async (t) => {
  const h = await harness(t)
  const set = await setPolicy(h, [{ provider: 'deepseek-account', model: 'deepseek-chat' }])
  assert.deepEqual(set.routes, [{ provider: 'deepseek-account', model: 'deepseek-chat' }])
  assert.ok(h.storage.tables.sessions.lead)

  const cleared = await setPolicy(h, [])
  assert.deepEqual(cleared, NEW_DEFAULTS)
  assert.equal(h.storage.tables.sessions.lead, undefined, 'empty routes must delete the session record')
  assert.ok(h.storage.calls.some((entry) => entry.op === 'delete' && entry.table === 'sessions' && entry.key === 'lead'))
  assert.deepEqual(await rpcOk(h, 'pool/get', { sessionId: 'lead' }), NEW_DEFAULTS)

  const bare = await delegate(h)
  assert.equal(bare.agentOptions, undefined)
  const explicit = await delegate(h, { provider: 'p', model: 'm' })
  assert.deepEqual(explicit.agentOptions, { provider: 'p', model: 'm' })
})

test('v1 behavior: dispose restores startActivation and no error is logged', async (t) => {
  const h = await harness(t)
  assert.notEqual(h.ctx.subagents.startActivation, h.originalStartActivation, 'apply must install the delegation hook')
  await h.dispose()
  assert.equal(h.ctx.subagents.startActivation, h.originalStartActivation)
  assert.deepEqual(h.errors(), [])
})

test('migration: a v1 record reads as a v2 policy and is written back as a v2 object', async (t) => {
  const v1Routes = [
    { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'low' },
    { provider: 'deepseek-account', model: 'deepseek-reasoner' },
  ]
  const h = await harness(t, { tables: { sessions: { lead: v1Routes } } })
  assert.deepEqual(await rpcOk(h, 'pool/get', { sessionId: 'lead' }), {
    version: 2,
    routes: v1Routes,
    assign: 'round-robin',
    defaultTier: 'light',
    fork: 'pool',
    budget: null,
    autoUpgrade: 'off',
  })

  // pool/set without policy fields keeps the migrated round-robin / fork=pool
  const updated = await setPolicy(h, [
    { provider: 'zhipu', model: 'glm-4.6' },
    { provider: 'deepseek-account', model: 'deepseek-chat' },
  ])
  assert.equal(updated.version, 2)
  assert.equal(updated.assign, 'round-robin')
  assert.equal(updated.defaultTier, 'light')
  assert.equal(updated.fork, 'pool')
  assert.deepEqual(updated.routes, [
    { provider: 'zhipu', model: 'glm-4.6' },
    { provider: 'deepseek-account', model: 'deepseek-chat' },
  ])
  const stored = h.storage.tables.sessions.lead
  assert.ok(stored !== null && typeof stored === 'object' && !Array.isArray(stored), 'record must be written as a v2 object, not a plain array')
  assert.deepEqual(jsonClone(stored), jsonClone(updated))
  // round-robin behaviour survives the write-back
  const first = await delegate(h)
  const second = await delegate(h)
  assert.equal(first.agentOptions.model, 'glm-4.6')
  assert.equal(second.agentOptions.model, 'deepseek-chat')
})

test('defaults: recordless session returns the new v2 defaults and first pool/set uses them', async (t) => {
  const h = await harness(t)
  assert.deepEqual(await rpcOk(h, 'pool/get', { sessionId: 'never-seen' }), NEW_DEFAULTS)

  const policy = await setPolicy(h, [
    { provider: 'deepseek-account', model: 'deepseek-chat' },
    { provider: 'zhipu', model: 'glm-4.6' },
  ])
  assert.equal(policy.version, 2)
  assert.equal(policy.assign, 'tier-first')
  assert.equal(policy.defaultTier, 'light')
  assert.equal(policy.fork, 'inherit')
  assert.equal(policy.budget, null)
  assert.equal(policy.autoUpgrade, 'off')
  assert.deepEqual(policy.routes, [
    { provider: 'deepseek-account', model: 'deepseek-chat' },
    { provider: 'zhipu', model: 'glm-4.6' },
  ])
  // with no tier assigned and defaultTier light, tier-first falls back to all routes
  const first = await delegate(h)
  const second = await delegate(h)
  assert.equal(first.agentOptions.model, 'deepseek-chat')
  assert.equal(second.agentOptions.model, 'glm-4.6')
})

test('pool/set: policy-only write on a recordless session persists routes:[]; nothing valid writes nothing', async (t) => {
  const h = await harness(t)
  const policyOnly = await rpcOk(h, 'pool/set', {
    sessionId: 'policy-only',
    assign: 'tier-first',
    defaultTier: 'medium',
    fork: 'pool',
  })
  assert.deepEqual(policyOnly.routes, [])
  assert.equal(policyOnly.version, 2)
  assert.equal(policyOnly.assign, 'tier-first')
  assert.equal(policyOnly.defaultTier, 'medium')
  assert.equal(policyOnly.fork, 'pool')
  assert.ok(h.storage.tables.sessions['policy-only'], 'policy-only write must persist a routes:[] policy record')
  assert.deepEqual(h.storage.tables.sessions['policy-only'], jsonClone(policyOnly))
  assert.deepEqual(await rpcOk(h, 'pool/get', { sessionId: 'policy-only' }), policyOnly)

  // no routes and no valid policy field -> no record, built-in defaults
  const noop = await rpcOk(h, 'pool/set', { sessionId: 'no-write', assign: 'bogus' })
  assert.deepEqual(noop, NEW_DEFAULTS)
  assert.equal(h.storage.tables.sessions['no-write'], undefined)

  // explicit empty routes never writes a record
  const empty = await rpcOk(h, 'pool/set', { sessionId: 'never-recorded', routes: [] })
  assert.deepEqual(empty, NEW_DEFAULTS)
  assert.equal(h.storage.tables.sessions['never-recorded'], undefined)

  // a policy-only write keeps a previously stored routes array
  await rpcOk(h, 'pool/set', { sessionId: 'sorted', routes: [CHAT] })
  const policyChanged = await rpcOk(h, 'pool/set', { sessionId: 'sorted', defaultTier: 'heavy' })
  assert.deepEqual(policyChanged.routes, [CHAT])
  assert.equal(policyChanged.defaultTier, 'heavy')
})

test('robustness: a hook failure falls back to the untouched spec (delegation never fails because of the pool)', async (t) => {
  const h = await harness(t)
  await setPolicy(h, [{ provider: 'deepseek-account', model: 'deepseek-chat' }])
  h.ctx.subagents.rootOf = () => { throw new Error('rootOf exploded') }
  const spec = await delegate(h, { provider: 'p', model: 'm' })
  assert.deepEqual(spec.agentOptions, { provider: 'p', model: 'm' })
  assert.equal(h.calls.activated.length, 1)
})

// =================================================================== 3.2 alloc ==

test('alloc: explicit in-pool provider+model keeps the route; requested effort wins, route effort applies otherwise', async (t) => {
  const h = await harness(t)
  await setPolicy(h, [
    { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'low', tier: 'light' },
    { provider: 'zhipu', model: 'glm-4.6', reasoningEffort: 'high', tier: 'heavy' },
  ])
  const routeEffort = await delegate(h, { provider: 'deepseek-account', model: 'deepseek-chat' })
  assert.deepEqual(routeEffort.agentOptions, { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'low' })

  const requestedWins = await delegate(h, { provider: 'zhipu', model: 'glm-4.6', reasoningEffort: 'low' })
  assert.deepEqual(requestedWins.agentOptions, { provider: 'zhipu', model: 'glm-4.6', reasoningEffort: 'low' })

  // an explicitly named heavy route is kept even though defaultTier is light
  const heavy = await delegate(h, { provider: 'zhipu', model: 'glm-4.6' })
  assert.deepEqual(heavy.agentOptions, { provider: 'zhipu', model: 'glm-4.6', reasoningEffort: 'high' })

  // unrelated requested fields survive and the rest of the spec is preserved
  const withMax = await delegate(h, { provider: 'deepseek-account', model: 'deepseek-chat', maxTokens: 7 })
  assert.deepEqual(withMax.agentOptions, { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'low', maxTokens: 7 })
  assert.equal(withMax.provider, 'spawn')
  assert.equal(withMax.parent, h.parent)
  assert.deepEqual(withMax.prompt, [])
})

test('alloc: model-only request hits a unique pool model and misses when the model id is ambiguous', async (t) => {
  const h = await harness(t)
  await setPolicy(h, [
    { provider: 'deepseek-account', model: 'shared-model', reasoningEffort: 'low', tier: 'heavy' },
    { provider: 'zhipu', model: 'glm-4-flash', tier: 'light' },
  ])
  const hit = await delegate(h, { model: 'shared-model' })
  assert.equal(hit.agentOptions.provider, 'deepseek-account')
  assert.equal(hit.agentOptions.model, 'shared-model')
  assert.equal(hit.agentOptions.reasoningEffort, 'low', 'unique model hit keeps the route effort')

  // two routes share the model id -> ambiguous -> treated as unnamed -> default tier (light) = zhipu
  await setPolicy(h, [
    { provider: 'deepseek-account', model: 'shared-model', tier: 'heavy' },
    { provider: 'zhipu', model: 'shared-model', tier: 'light' },
  ], { defaultTier: 'light' })
  const miss = await delegate(h, { model: 'shared-model', maxTokens: 4 })
  assert.equal(miss.agentOptions.provider, 'zhipu', 'ambiguous model id must not match either route explicitly')
  assert.equal(miss.agentOptions.model, 'shared-model')
  assert.equal(miss.agentOptions.maxTokens, 4)
})

test('alloc: provider-only request hits a unique provider route and misses when the provider has several routes', async (t) => {
  const h = await harness(t)
  await setPolicy(h, [
    { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'low', tier: 'light' },
    { provider: 'zhipu', model: 'glm-4.6', reasoningEffort: 'high', tier: 'light' },
  ])
  const hit = await delegate(h, { provider: 'zhipu' })
  assert.deepEqual(hit.agentOptions, { provider: 'zhipu', model: 'glm-4.6', reasoningEffort: 'high' })

  // two routes for deepseek-account with different tiers -> ambiguous -> default tier (light) = reasoner
  await setPolicy(h, [
    { provider: 'deepseek-account', model: 'deepseek-chat', tier: 'heavy' },
    { provider: 'deepseek-account', model: 'deepseek-reasoner', tier: 'light' },
  ], { defaultTier: 'light' })
  const miss = await delegate(h, { provider: 'deepseek-account' })
  assert.equal(miss.agentOptions.provider, 'deepseek-account')
  assert.equal(miss.agentOptions.model, 'deepseek-reasoner', 'ambiguous provider must not match the first route explicitly')
})

test('alloc: unnamed delegation under tier-first round-robins only inside defaultTier', async (t) => {
  const h = await harness(t)
  const routes = [
    { provider: 'zhipu', model: 'glm-4.6', tier: 'heavy' },
    { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'low', tier: 'light' },
    { provider: 'deepseek-account', model: 'deepseek-reasoner', tier: 'light' },
    { provider: 'zhipu', model: 'glm-4-flash' }, // unassigned, never a default-tier candidate
  ]
  await setPolicy(h, routes)
  const wire = ({ tier, ...route }) => route
  const expected = [routes[1], routes[2], routes[1], routes[2], routes[1], routes[2]].map(wire)
  for (const route of expected) {
    const spec = await delegate(h)
    assert.deepEqual(spec.agentOptions, route)
  }

  // changing defaultTier switches the candidate set (heavy)
  await setPolicy(h, routes, { defaultTier: 'heavy' })
  const heavy = await delegate(h)
  assert.deepEqual(heavy.agentOptions, { provider: 'zhipu', model: 'glm-4.6' })
})

test('alloc: tier-first falls back to all routable routes when defaultTier has no candidates', async (t) => {
  const h = await harness(t)
  await setPolicy(h, [
    { provider: 'deepseek-account', model: 'deepseek-chat', tier: 'heavy' },
    { provider: 'zhipu', model: 'glm-4-flash' }, // unassigned, counts only in the fallback pool
  ])
  const first = await delegate(h)
  const second = await delegate(h)
  const third = await delegate(h)
  assert.deepEqual(first.agentOptions, { provider: 'deepseek-account', model: 'deepseek-chat' })
  assert.deepEqual(second.agentOptions, { provider: 'zhipu', model: 'glm-4-flash' })
  assert.deepEqual(third.agentOptions, { provider: 'deepseek-account', model: 'deepseek-chat' })
})

test('alloc: tier-first treats an out-of-pool named route as unnamed and drops its reasoning effort', async (t) => {
  const h = await harness(t)
  await setPolicy(h, [
    { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'low', tier: 'light' },
    { provider: 'zhipu', model: 'glm-4.6', reasoningEffort: 'high', tier: 'heavy' },
  ])
  const spec = await delegate(h, { provider: 'deepseek-account', model: 'deepseek-vl', reasoningEffort: 'high' })
  assert.deepEqual(spec.agentOptions, {
    provider: 'deepseek-account',
    model: 'deepseek-chat',
    reasoningEffort: 'low',
  })

  // when the chosen route has no effort, the out-of-pool requested effort must not leak in
  await setPolicy(h, [{ provider: 'deepseek-account', model: 'deepseek-reasoner', tier: 'light' }], { defaultTier: 'light' })
  const noEffort = await delegate(h, { provider: 'deepseek-account', model: 'deepseek-vl', reasoningEffort: 'high' })
  assert.deepEqual(noEffort.agentOptions, { provider: 'deepseek-account', model: 'deepseek-reasoner' })
  assert.equal('reasoningEffort' in noEffort.agentOptions, false)
})

test('alloc: round-robin rotates across all routable routes regardless of tier', async (t) => {
  const h = await harness(t)
  await setPolicy(h, [
    { provider: 'deepseek-account', model: 'deepseek-chat', tier: 'light' },
    { provider: 'zhipu', model: 'glm-4.6', tier: 'heavy' },
  ], { assign: 'round-robin' })
  const first = await delegate(h)
  const second = await delegate(h)
  const third = await delegate(h)
  assert.equal(first.agentOptions.model, 'deepseek-chat')
  assert.equal(second.agentOptions.model, 'glm-4.6')
  assert.equal(third.agentOptions.model, 'deepseek-chat')

  // an out-of-pool named route is rotated as well (v1 semantics)
  const out = await delegate(h, { provider: 'other', model: 'x' })
  assert.deepEqual(out.agentOptions, { provider: 'zhipu', model: 'glm-4.6' })
})

test('alloc: fork with fork=inherit passes through untouched and does not consume a round-robin turn', async (t) => {
  const h = await harness(t)
  await setPolicy(h, [
    { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'low', tier: 'light' },
    { provider: 'deepseek-account', model: 'deepseek-reasoner', tier: 'light' },
    { provider: 'zhipu', model: 'glm-4.6', tier: 'heavy' },
  ]) // new default: fork=inherit, defaultTier=light, assign=tier-first

  const forkOptions = { provider: 'deepseek-account', model: 'deepseek-vl', reasoningEffort: 'high' }
  const passthrough = await delegate(h, forkOptions, 'fork')
  assert.equal(passthrough.provider, 'fork')
  assert.deepEqual(passthrough.agentOptions, forkOptions, 'fork delegation must keep its own model when fork=inherit')
  const bare = await delegate(h, undefined, 'fork')
  assert.equal(bare.agentOptions, undefined)

  // naming an in-pool route explicitly still hits rule 1 (the route's effort applies)
  const named = await delegate(h, { provider: 'deepseek-account', model: 'deepseek-chat' }, 'fork')
  assert.deepEqual(named.agentOptions, { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'low' })

  // none of the three fork delegations may consume the round-robin turn
  const normal1 = await delegate(h)
  const normal2 = await delegate(h)
  assert.deepEqual(normal1.agentOptions, { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'low' })
  assert.deepEqual(normal2.agentOptions, { provider: 'deepseek-account', model: 'deepseek-reasoner' })
})

test('alloc: fork=pool applies the pool to fork delegations', async (t) => {
  const h = await harness(t)
  await setPolicy(h, [
    { provider: 'deepseek-account', model: 'deepseek-chat', tier: 'light' },
    { provider: 'zhipu', model: 'glm-4.6', tier: 'heavy' },
  ], { fork: 'pool' })
  const rewritten = await delegate(h, { provider: 'deepseek-account', model: 'deepseek-vl' }, 'fork')
  assert.deepEqual(rewritten.agentOptions, { provider: 'deepseek-account', model: 'deepseek-chat' })
  const bare = await delegate(h, undefined, 'fork')
  assert.deepEqual(bare.agentOptions, { provider: 'deepseek-account', model: 'deepseek-chat' })
  const named = await delegate(h, { provider: 'zhipu', model: 'glm-4.6' }, 'fork')
  assert.deepEqual(named.agentOptions, { provider: 'zhipu', model: 'glm-4.6' })
})

test('alloc: getProvider throwing or returning undefined is treated as non-fork; non-fork providers always get the pool', async (t) => {
  const cases = [
    {
      label: 'getProvider throws',
      options: { getProvider: () => { throw new Error('no such provider') } },
      provider: 'fork',
    },
    {
      label: 'getProvider returns undefined',
      options: { getProvider: () => undefined },
      provider: 'fork',
    },
    {
      label: 'non-fork provider with fork=inherit',
      options: { getProvider: () => ({ inheritsParentContext: false }) },
      provider: 'spawn',
    },
  ]
  for (const entry of cases) {
    const h = await harness(t, entry.options)
    await setPolicy(h, [{ provider: 'deepseek-account', model: 'deepseek-chat', tier: 'light' }])
    const spec = await delegate(h, { provider: 'other', model: 'x' }, entry.provider)
    assert.deepEqual(spec.agentOptions, { provider: 'deepseek-account', model: 'deepseek-chat' }, entry.label)
  }
})

test('alloc: policy fields survive omission; invalid values are ignored; invalid tier is dropped; empty routes clears', async (t) => {
  const h = await harness(t)
  let policy = await rpcOk(h, 'pool/set', {
    sessionId: 'lead',
    routes: [CHAT, GLM],
    assign: 'tier-first',
    defaultTier: 'heavy',
    fork: 'pool',
  })
  assert.equal(policy.assign, 'tier-first')
  assert.equal(policy.defaultTier, 'heavy')
  assert.equal(policy.fork, 'pool')

  // routes-only update keeps every policy field
  policy = await rpcOk(h, 'pool/set', { sessionId: 'lead', routes: [CHAT] })
  assert.deepEqual(policy.routes, [CHAT])
  assert.equal(policy.assign, 'tier-first')
  assert.equal(policy.defaultTier, 'heavy')
  assert.equal(policy.fork, 'pool')

  // invalid policy values are ignored (previous values kept)
  policy = await rpcOk(h, 'pool/set', {
    sessionId: 'lead',
    routes: [CHAT],
    assign: 'sometimes',
    defaultTier: 'ultra',
    fork: 'maybe',
    autoUpgrade: 'later',
  })
  assert.equal(policy.assign, 'tier-first', `invalid assign landed: ${policy.assign}`)
  assert.equal(policy.defaultTier, 'heavy', `invalid defaultTier landed: ${policy.defaultTier}`)
  assert.equal(policy.fork, 'pool', `invalid fork landed: ${policy.fork}`)
  assert.equal(policy.autoUpgrade, 'off', `invalid autoUpgrade landed: ${policy.autoUpgrade}`)

  // budget and autoUpgrade round-trip and survive omission
  policy = await rpcOk(h, 'pool/set', {
    sessionId: 'lead',
    routes: [CHAT],
    budget: { tokens: 1000, mode: 'warn' },
    autoUpgrade: 'resume',
  })
  assert.deepEqual(policy.budget, { tokens: 1000, mode: 'warn' })
  assert.equal(policy.autoUpgrade, 'resume')
  policy = await rpcOk(h, 'pool/set', { sessionId: 'lead', routes: [CHAT] })
  assert.deepEqual(policy.budget, { tokens: 1000, mode: 'warn' })
  assert.equal(policy.autoUpgrade, 'resume')

  // budget normalization: no tokens and no money -> null; non-block mode -> warn
  policy = await rpcOk(h, 'pool/set', { sessionId: 'lead', routes: [CHAT], budget: { mode: 'nah' } })
  assert.equal(policy.budget, null, `empty budget should normalize to null, got ${JSON.stringify(policy.budget)}`)
  policy = await rpcOk(h, 'pool/set', { sessionId: 'lead', routes: [CHAT], budget: { tokens: 500, mode: 'nah' } })
  assert.deepEqual(policy.budget, { tokens: 500, mode: 'warn' })

  // invalid tier on a route is dropped, valid tier kept
  policy = await rpcOk(h, 'pool/set', {
    sessionId: 'lead',
    routes: [
      { provider: 'deepseek-account', model: 'deepseek-chat', tier: 'ultra' },
      { provider: 'zhipu', model: 'glm-4.6', tier: 'medium' },
    ],
  })
  assert.deepEqual(policy.routes, [
    { provider: 'deepseek-account', model: 'deepseek-chat' },
    { provider: 'zhipu', model: 'glm-4.6', tier: 'medium' },
  ])
  assert.equal('tier' in policy.routes[0], false)

  // routes: [] with only invalid policy fields is still a plain clear (deletes the record)
  await rpcOk(h, 'pool/set', { sessionId: 'lead', routes: [CHAT] })
  policy = await rpcOk(h, 'pool/set', { sessionId: 'lead', routes: [], assign: 'bogus' })
  assert.deepEqual(policy, NEW_DEFAULTS)
  assert.equal(h.storage.tables.sessions.lead, undefined)

  // empty routes deletes the record and returns the new defaults
  policy = await rpcOk(h, 'pool/set', { sessionId: 'lead', routes: [] })
  assert.deepEqual(policy, NEW_DEFAULTS)
  assert.equal(h.storage.tables.sessions.lead, undefined)
})

// ============================================================== 3.3 prompt ====

test('prompt: context is registered as subagent:manager with interpolate false and numeric order', async (t) => {
  const h = await harness(t)
  const definition = await promptContext(h)
  assert.equal(definition.name, 'subagent:manager')
  assert.equal(definition.interpolate, false)
  assert.equal(typeof definition.order, 'number')
  assert.ok(Number.isFinite(definition.order))
  assert.equal(typeof definition.text, 'function')
})

test('prompt: text lists tiers, models, providers, efforts and rules; tier-first differs from round-robin', async (t) => {
  const h = await harness(t)
  const routes = [
    { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'low', tier: 'light' },
    { provider: 'deepseek-account', model: 'deepseek-reasoner', tier: 'medium' },
    { provider: 'zhipu', model: 'glm-4.6', reasoningEffort: 'high', tier: 'heavy' },
    { provider: 'zhipu', model: 'glm-4-flash' },
  ]
  await setPolicy(h, routes)
  const tierFirst = await renderPrompt(h, h.parent)

  assert.ok(hasLine(tierFirst, 'light', 'deepseek-chat', 'deepseek-account', 'low'), 'light tier line must list model/provider/effort')
  assert.ok(hasLine(tierFirst, 'medium', 'deepseek-reasoner', 'deepseek-account'), 'medium tier line must list model/provider')
  assert.ok(hasLine(tierFirst, 'heavy', 'glm-4.6', 'zhipu', 'high'), 'heavy tier line must list model/provider/effort')
  assert.ok(hasLine(tierFirst, 'unassigned', 'glm-4-flash', 'zhipu'), 'unassigned models must be listed under unassigned')
  assert.ok(/default|explicit|not route|un-?named|without nam/i.test(tierFirst), 'tier-first text must explain that unnamed tasks use the default tier')
  assert.ok(/rewrit|replac|overrid/i.test(tierFirst), 'text must explain that out-of-pool routes are rewritten')

  await setPolicy(h, routes, { assign: 'round-robin' })
  const roundRobin = await renderPrompt(h, h.parent)
  assert.notEqual(roundRobin, tierFirst, 'tier-first and round-robin wording must differ')
  assert.ok(/round[- ]?robin|rotat|take turns|in turn|alternat/i.test(roundRobin), 'round-robin text must explain rotation')
  assert.ok(hasLine(roundRobin, 'light', 'deepseek-chat'), 'round-robin text still lists the pool models')
})

test('prompt: no pool, no agent, or team disabled renders the empty string', async (t) => {
  const h = await harness(t)
  assert.equal(await renderPrompt(h, h.parent), '')
  assert.equal(await renderPrompt(h, undefined), '')

  const hTeam = await harness(t, { teamEnabled: false })
  await setPolicy(hTeam, [CHAT])
  assert.equal(await renderPrompt(hTeam, hTeam.parent), '', 'team disabled must render "" even with a pool')

  const hUnrelated = await harness(t)
  await setPolicy(hUnrelated, [CHAT])
  const unrelated = { id: 'z', session: { id: 'z' } }
  assert.equal(await renderPrompt(hUnrelated, unrelated), '', 'agent outside the root tree must render ""')
})

test('prompt: a child session renders the same text as its root', async (t) => {
  const h = await harness(t)
  await setPolicy(h, [
    { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'low', tier: 'light' },
    { provider: 'zhipu', model: 'glm-4.6', reasoningEffort: 'high', tier: 'heavy' },
  ])
  const rootText = await renderPrompt(h, h.parent)
  const childText = await renderPrompt(h, h.childAgent)
  assert.ok(rootText.length > 0)
  assert.equal(childText, rootText)
})

test('prompt: routes missing from the catalog are omitted from the text', async (t) => {
  const h = await harness(t, {
    tables: {
      sessions: {
        lead: [
          { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'low', tier: 'light' },
          { provider: 'deepseek-account', model: 'ghost-model', tier: 'heavy' },
          { provider: 'ghost-provider', model: 'ghost-model-2', tier: 'medium' },
        ],
      },
    },
  })
  await rpcOk(h, 'catalog', {}) // ensure the catalog index is loaded
  const text = await renderPrompt(h, h.parent)
  assert.ok(text.includes('deepseek-chat'), 'available routes must still be listed')
  assert.ok(!text.includes('ghost-model'), 'a route missing from the catalog must not appear')
  assert.ok(!text.includes('ghost-provider'))
  assert.ok(!text.includes('ghost-model-2'))
})

// ================================================================ 3.4 usage ===

test('usage: only ownEvents count, totals aggregate, models bucket by (provider,model), cost is null without prices', async (t) => {
  const h = await harness(t)
  await setPolicy(h, USAGE_POOL)
  setupUsage(h)
  const value = await rpcOk(h, 'usage/get', { sessionId: 'lead' })

  assert.equal(value.priced, false)
  assert.equal(value.totals.cost, null)
  assert.equal(value.currency, '¥')
  assertSummary(value.totals, USAGE_EXPECT.total, 'totals')
  assertClose(value.totals.cacheHitRate, expectedHitRate(USAGE_EXPECT.total), 'totals.cacheHitRate')

  const byId = Object.fromEntries(value.children.map((child) => [child.childId, child]))
  assert.equal(byId['diagnostic-1'], undefined, 'diagnostic rows must be skipped')
  assert.deepEqual(Object.keys(byId).sort(), ['child-1', 'child-2', 'child-4', 'child-fork'])
  for (const id of Object.keys(USAGE_EXPECT)) {
    if (id === 'total') continue
    assertSummary(byId[id]?.tokens, USAGE_EXPECT[id], `${id}.tokens`)
    assert.equal(byId[id]?.cost, null, `${id}.cost must be null without prices`)
  }

  assertSummary(byId['child-fork'].tokens, USAGE_EXPECT['child-fork'], 'child-fork.tokens')
  assert.equal(byId['child-fork'].model.model, 'deepseek-chat')

  assert.equal(byId['child-1'].name, 'researcher')
  assert.equal(byId['child-1'].activity, 'inactive')
  assert.equal(byId['child-1'].mode, 'continuable')
  assert.equal(byId['child-1'].model.provider, 'deepseek-account')
  assert.equal(byId['child-1'].model.model, 'deepseek-chat')
  assert.equal(byId['child-1'].tier, 'light')
  assert.equal(byId['child-1'].durationMs, 4000)
  assert.equal(byId['child-1'].continuable, true)
  assert.equal(byId['child-2'].tier, 'heavy')
  assert.equal(byId['child-2'].continuable, false)
  assert.equal(byId['child-1'].canUpgrade, true)
  assert.equal(byId['child-2'].canUpgrade, false)
  assert.equal(byId['child-4'].activity, 'running')
  assert.equal(byId['child-4'].model.model, 'deepseek-chat', 'child model is the last usage-bearing model')
  assert.equal(byId['child-4'].durationMs, 500)
  assert.equal(byId['child-4'].tier, 'light')

  assert.equal((await rpcErr(h, 'usage/get', {})).code, 'subagent-manager/failed')
})

test('usage: price/set + price/get price each field; missing prices keep cost null and priced false', async (t) => {
  const h = await harness(t)
  await setPolicy(h, USAGE_POOL)
  setupUsage(h)

  const empty = await rpcOk(h, 'price/get', {})
  assert.deepEqual(empty.prices, {})
  assert.equal(empty.currency, '¥')

  // price one model only (deepseek-chat): zhipu usage still unpriced
  const pricedOne = await rpcOk(h, 'price/set', { provider: 'deepseek-account', model: 'deepseek-chat', ...PRICES_CHAT })
  assert.deepEqual(pricedOne.prices['deepseek-account::deepseek-chat'], PRICES_CHAT)
  assert.equal(pricedOne.currency, '¥')
  const partial = await rpcOk(h, 'usage/get', { sessionId: 'lead' })
  assert.equal(partial.priced, false, 'not every used model is priced yet')
  assert.equal(partial.totals.cost, null)
  const partialById = Object.fromEntries(partial.children.map((child) => [child.childId, child]))
  assertClose(partialById['child-1'].cost, expectedCost(USAGE_EXPECT['child-1'], PRICES_CHAT), 'child-1 cost')
  assert.equal(partialById['child-2'].cost, null, 'child-2 uses only an unpriced model')
  assertClose(partialById['child-fork'].cost, expectedCost(USAGE_EXPECT['child-fork'], PRICES_CHAT), 'child-fork cost')
  assert.equal(partialById['child-4'].cost, null, 'child-4 used an unpriced model too')

  // price the second model too
  const pricedBoth = await rpcOk(h, 'price/set', { provider: 'zhipu', model: 'glm-4.6', ...PRICES_GLM })
  assert.deepEqual(Object.keys(pricedBoth.prices).sort(), ['deepseek-account::deepseek-chat', 'zhipu::glm-4.6'])
  const priced = await rpcOk(h, 'usage/get', { sessionId: 'lead' })
  assert.equal(priced.priced, true)
  const pricedById = Object.fromEntries(priced.children.map((child) => [child.childId, child]))
  const expectedTotal = (
    expectedCost(USAGE_EXPECT['child-1'], PRICES_CHAT)
    + expectedCost(USAGE_EXPECT['child-2'], PRICES_GLM)
    + expectedCost(USAGE_EXPECT['child-fork'], PRICES_CHAT)
    + expectedCost(CHILD4_GLM_TOKENS, PRICES_GLM)
    + expectedCost(CHILD4_CHAT_TOKENS, PRICES_CHAT)
  )
  assertClose(priced.totals.cost, expectedTotal, 'totals.cost')
  assertClose(pricedById['child-1'].cost, expectedCost(USAGE_EXPECT['child-1'], PRICES_CHAT), 'child-1 cost')
  assertClose(pricedById['child-2'].cost, expectedCost(USAGE_EXPECT['child-2'], PRICES_GLM), 'child-2 cost')
  assertClose(pricedById['child-fork'].cost, expectedCost(USAGE_EXPECT['child-fork'], PRICES_CHAT), 'child-fork cost')
  assertClose(
    pricedById['child-4'].cost,
    expectedCost(CHILD4_GLM_TOKENS, PRICES_GLM) + expectedCost(CHILD4_CHAT_TOKENS, PRICES_CHAT),
    'child-4 cost must be bucketed per (provider, model)',
  )

  const get = await rpcOk(h, 'price/get', {})
  assert.deepEqual(get.prices['deepseek-account::deepseek-chat'], PRICES_CHAT)
  assert.deepEqual(get.prices['zhipu::glm-4.6'], PRICES_GLM)
  assert.equal(get.currency, '¥')
})

test('usage: price/set with all four values empty deletes that model price', async (t) => {
  const h = await harness(t)
  setupUsage(h)
  await rpcOk(h, 'price/set', { provider: 'deepseek-account', model: 'deepseek-chat', ...PRICES_CHAT })
  let prices = (await rpcOk(h, 'price/get', {})).prices
  assert.ok('deepseek-account::deepseek-chat' in prices)

  const deleted = await rpcOk(h, 'price/set', { provider: 'deepseek-account', model: 'deepseek-chat' })
  assert.equal('deepseek-account::deepseek-chat' in deleted.prices, false)
  prices = (await rpcOk(h, 'price/get', {})).prices
  assert.deepEqual(prices, {})
  const usageValue = await rpcOk(h, 'usage/get', { sessionId: 'lead' })
  assert.equal(usageValue.totals.cost, null)
  assert.equal(usageValue.priced, false)
})

test('usage: subagent/end persists per root and a restarted host still shows history; unloaded children do not error', async (t) => {
  const h = await harness(t)
  await setPolicy(h, USAGE_POOL)
  setupUsage(h)
  await rpcOk(h, 'usage/get', { sessionId: 'lead' })

  await h.emit('subagent/end', {
    runId: 'run-1',
    provider: 'spawn',
    parentSessionId: 'lead',
    id: 'child-1',
    local: true,
    stopReason: 'completed',
  })
  await settle()
  const storedRoot = h.storage.tables.usage.lead
  assert.ok(storedRoot !== null && typeof storedRoot === 'object', 'usage table must hold { children } under the root session id')
  const persisted = storedRoot.children?.['child-1']
  assert.ok(persisted, 'subagent/end must persist the child summary under usage[root].children[childId]')
  assertSummary(tokensFromPersisted(persisted), USAGE_EXPECT['child-1'], 'persisted child-1 tokens')
  assert.equal(persisted.stopReason, 'completed')
  const persistedModel = persisted.model
  assert.equal(typeof persistedModel === 'object' && persistedModel !== null ? persistedModel.model : persistedModel, 'deepseek-chat')

  // "restart": a fresh apply() over the same storage. Sessions are gone (unloaded).
  const h2 = await harness(t, { tables: jsonClone(h.storage.tables) })
  h2.setDescendants([
    { id: 'child-1', kind: 'child', activity: 'inactive', mode: 'continuable', name: 'researcher', hasChildren: false, parentId: 'lead', depth: 1 },
    { id: 'vanished', kind: 'child', activity: 'inactive', mode: 'one-shot', name: 'gone', hasChildren: false, parentId: 'lead', depth: 1 },
  ])
  const after = await rpcOk(h2, 'usage/get', { sessionId: 'lead' })
  const restored = after.children.find((child) => child.childId === 'child-1')
  assert.ok(restored, 'persisted child summary must be visible after restart')
  assertSummary(restored.tokens, USAGE_EXPECT['child-1'], 'restored child-1 tokens')
  assert.equal(restored.stopReason, 'completed')
  assert.equal(restored.model?.model ?? restored.model, 'deepseek-chat')
})

// ==================================================================== P2 ======

function setupResumeFixture(h) {
  h.addSession('child-1', ownSession('child-1', [
    selectionEvent(0, 500, 'deepseek-account', 'deepseek-chat', 'low'),
    assistantEvent(1, 1_000, 'deepseek-account', 'deepseek-chat', usage(100, 50)),
  ]))
  h.addSession('child-2', ownSession('child-2', [
    selectionEvent(0, 600, 'zhipu', 'glm-4.6', 'high'),
    assistantEvent(1, 2_000, 'zhipu', 'glm-4.6', usage(100, 50)),
  ]))
  h.setDescendants([
    { id: 'child-1', kind: 'child', activity: 'inactive', mode: 'continuable', name: 'worker', hasChildren: false, parentId: 'lead', depth: 1 },
    { id: 'child-2', kind: 'child', activity: 'inactive', mode: 'continuable', name: 'heavy-worker', hasChildren: false, parentId: 'lead', depth: 1 },
  ])
}

const RESUME_POOL = [
  { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'low', tier: 'light' },
  { provider: 'deepseek-account', model: 'deepseek-reasoner', tier: 'medium' },
  { provider: 'zhipu', model: 'glm-4.6', reasoningEffort: 'high', tier: 'heavy' },
]

test('p2: child/interrupt calls subagents.interrupt(childId, {kind:"user"})', async (t) => {
  const h = await harness(t)
  const value = await rpcOk(h, 'child/interrupt', { childId: 'child-1' })
  assert.deepEqual(value, { interrupted: true })
  assert.equal(h.calls.interrupt.length, 1)
  assert.equal(h.calls.interrupt[0].targetSessionId, 'child-1')
  assert.deepEqual(h.calls.interrupt[0].authority, { kind: 'user' })
  assert.equal((await rpcErr(h, 'child/interrupt', {})).code, 'subagent-manager/failed')
})

test('p2: child/prompt defaults to steer delivery, wraps content in a text part, and queue passes through', async (t) => {
  const h = await harness(t)
  const first = await rpcOk(h, 'child/prompt', { childId: 'child-1', content: '继续' })
  assert.deepEqual(first, { prompted: true })
  assert.equal(h.calls.prompt.length, 1)
  assert.equal(h.calls.prompt[0].childSessionId, 'child-1')
  assert.equal(h.calls.prompt[0].delivery, 'steer')
  assert.equal(typeof h.calls.prompt[0].requestId, 'string')
  assert.deepEqual(h.calls.prompt[0].content, [{ type: 'text', text: '继续' }])

  await rpcOk(h, 'child/prompt', { childId: 'child-1', content: 'now', delivery: 'queue' })
  assert.equal(h.calls.prompt[1].delivery, 'queue')
  assert.deepEqual(h.calls.prompt[1].content, [{ type: 'text', text: 'now' }])
  assert.notEqual(h.calls.prompt[1].requestId, h.calls.prompt[0].requestId, 'each prompt needs its own requestId')

  assert.equal((await rpcErr(h, 'child/prompt', { childId: 'child-1' })).code, 'subagent-manager/failed')
})

test('p2: child/resume selects the next higher tier and then queues the "继续" prompt', async (t) => {
  const h = await harness(t)
  await setPolicy(h, RESUME_POOL)
  setupResumeFixture(h)
  await rpcOk(h, 'usage/get', { sessionId: 'lead' })
  await h.emit('subagent/end', { runId: 'r1', provider: 'spawn', parentSessionId: 'lead', id: 'child-1', local: true, stopReason: 'max-tokens' })

  const value = await rpcOk(h, 'child/resume', { sessionId: 'lead', childId: 'child-1' })
  assert.equal(value.upgraded, true)
  assert.equal(value.fromTier, 'light')
  assert.equal(value.tier, 'medium')
  assert.equal(value.selection.provider, 'deepseek-account')
  assert.equal(value.selection.model, 'deepseek-reasoner')

  assert.equal(h.calls.selectModel.length, 1)
  assert.equal(h.calls.selectModel[0].childId, 'child-1')
  assert.equal(h.calls.selectModel[0].selection.provider, 'deepseek-account')
  assert.equal(h.calls.selectModel[0].selection.model, 'deepseek-reasoner')

  assert.equal(h.calls.prompt.length, 1)
  assert.equal(h.calls.prompt[0].childSessionId, 'child-1')
  assert.equal(h.calls.prompt[0].delivery, 'queue')
  assert.equal(promptTextOf(h.calls.prompt[0].content), '继续')
  assert.deepEqual(h.calls.prompt[0].content, [{ type: 'text', text: '继续' }])

  assert.deepEqual(
    h.order.filter(([op]) => op === 'selectModel' || op === 'prompt').map(([op]) => op),
    ['selectModel', 'prompt'],
    'selectModel must happen before the queued prompt',
  )
  assert.equal((await rpcErr(h, 'child/resume', { childId: 'child-1' })).code, 'subagent-manager/failed')
})

test('p2: child/resume errors with no-higher-tier on the top tier and calls nothing', async (t) => {
  const h = await harness(t)
  await setPolicy(h, RESUME_POOL)
  setupResumeFixture(h)
  await rpcOk(h, 'usage/get', { sessionId: 'lead' })
  await h.emit('subagent/end', { runId: 'r2', provider: 'spawn', parentSessionId: 'lead', id: 'child-2', local: true, stopReason: 'completed' })

  const error = await rpcErr(h, 'child/resume', { sessionId: 'lead', childId: 'child-2' })
  assert.equal(error.code, 'subagent-manager/no-higher-tier')
  assert.equal(h.calls.selectModel.length, 0)
  assert.equal(h.calls.prompt.length, 0)
})

test('p2: subagent/end auto-upgrades only on max-tokens + autoUpgrade=resume, at most twice per child', async (t) => {
  const h = await harness(t)
  await setPolicy(h, RESUME_POOL, { autoUpgrade: 'resume' })
  setupResumeFixture(h)
  await rpcOk(h, 'usage/get', { sessionId: 'lead' })
  const end = (id, stopReason) => h.emit('subagent/end', {
    runId: `run-${id}`, provider: 'spawn', parentSessionId: 'lead', id, local: true, stopReason,
  })

  await end('child-1', 'max-tokens')
  await settle()
  assert.equal(h.calls.selectModel.length, 1, 'max-tokens end must trigger a model upgrade')
  assert.equal(h.calls.selectModel[0].childId, 'child-1')
  assert.deepEqual(h.calls.selectModel[0].selection, { provider: 'deepseek-account', model: 'deepseek-reasoner' })
  assert.equal(h.calls.prompt.length, 1, 'auto-upgrade must queue the "继续" prompt')
  assert.equal(h.calls.prompt[0].childSessionId, 'child-1')
  assert.equal(h.calls.prompt[0].delivery, 'queue')
  assert.equal(promptTextOf(h.calls.prompt[0].content), '继续')
  assert.deepEqual(h.calls.prompt[0].content, [{ type: 'text', text: '继续' }])
  assert.deepEqual(h.order.filter(([op]) => op === 'selectModel' || op === 'prompt').map(([op]) => op), ['selectModel', 'prompt'])

  // normal completion never auto-upgrades
  await end('child-2', 'completed')
  await settle()
  assert.equal(h.calls.selectModel.length, 1)
  assert.equal(h.calls.prompt.length, 1)

  // second max-tokens is allowed, third is capped
  await end('child-1', 'max-tokens')
  await settle()
  assert.equal(h.calls.selectModel.length, 2)
  assert.equal(h.calls.prompt.length, 2)
  await end('child-1', 'max-tokens')
  await settle()
  assert.equal(h.calls.selectModel.length, 2, 'auto-upgrade is capped at two per child')
  assert.equal(h.calls.prompt.length, 2)
})

async function budgetHarness(t, budget, tokenUsage, extraPrices = null) {
  const h = await harness(t)
  await setPolicy(h, [{ provider: 'deepseek-account', model: 'deepseek-chat', tier: 'light' }], { budget })
  if (extraPrices !== null) {
    await rpcOk(h, 'price/set', { provider: 'deepseek-account', model: 'deepseek-chat', ...extraPrices })
  }
  h.addSession('child-big', ownSession('child-big', [
    assistantEvent(0, 1_000, 'deepseek-account', 'deepseek-chat', tokenUsage),
  ]))
  h.setDescendants([
    { id: 'child-big', kind: 'child', activity: 'inactive', mode: 'one-shot', name: 'big', hasChildren: false, parentId: 'lead', depth: 1 },
  ])
  return h
}

const isBudgetExhausted = (error) => {
  assert.ok(error instanceof Error, `expected an Error, got ${String(error)}`)
  const code = error.code ?? ''
  const message = `${error.message ?? ''}`
  const hit = code === 'subagent-manager/budget-exhausted' || message.includes('subagent-manager/budget-exhausted')
  assert.ok(hit, `expected subagent-manager/budget-exhausted, got code=${code} message=${message}`)
  return true
}

test('p2: budget block (tokens) throws subagent-manager/budget-exhausted and never reaches startActivation', async (t) => {
  const blocked = await budgetHarness(t, { tokens: 1000, mode: 'block' }, usage(800, 400))
  await assert.rejects(
    () => blocked.ctx.subagents.startActivation({ provider: 'spawn', parent: blocked.parent, prompt: [] }),
    isBudgetExhausted,
  )
  assert.equal(blocked.calls.activated.length, 0, 'a blocked delegation must not reach the original startActivation')

  const allowed = await budgetHarness(t, { tokens: 5000, mode: 'block' }, usage(800, 400))
  const spec = await delegate(allowed)
  assert.deepEqual(spec.agentOptions, { provider: 'deepseek-account', model: 'deepseek-chat' })
})

test('p2: budget block (money) throws subagent-manager/budget-exhausted', async (t) => {
  const blocked = await budgetHarness(t, { money: 0.001, mode: 'block' }, usage(800, 400), PRICES_CHAT)
  await assert.rejects(
    () => blocked.ctx.subagents.startActivation({ provider: 'spawn', parent: blocked.parent, prompt: [] }),
    isBudgetExhausted,
  )
  assert.equal(blocked.calls.activated.length, 0)
})

test('p2: budget warn does not block and appends a used/limit line to the prompt text', async (t) => {
  const h = await budgetHarness(t, { tokens: 1000, mode: 'warn' }, usage(900, 300))
  const usageValue = await rpcOk(h, 'usage/get', { sessionId: 'lead' })
  assert.equal(usageValue.totals.totalTokens, 1200)

  const spec = await delegate(h)
  assert.deepEqual(spec.agentOptions, { provider: 'deepseek-account', model: 'deepseek-chat' }, 'warn mode must not block delegation')

  const text = await renderPrompt(h, h.parent)
  const budgetLines = text.split('\n').filter((line) => /^Budget: used /.test(line))
  assert.ok(budgetLines.length > 0, `warn budget must add the fixed Budget line to the prompt text:\n${text}`)
  assert.ok(budgetLines[0].includes('of 1000 tokens'), `budget line must state the limit: ${budgetLines[0]}`)
  assert.ok(budgetLines[0].includes('Keep the work inside the budget; when it is exhausted new subagents may be refused.'), `budget line wording: ${budgetLines[0]}`)
  assert.ok((budgetLines[0].match(/Budget: used \d+ of 1000 tokens/) ?? []).length === 1, `budget line must state used tokens: ${budgetLines[0]}`)

  // clearing the budget removes the line
  await rpcOk(h, 'pool/set', { sessionId: 'lead', routes: [{ provider: 'deepseek-account', model: 'deepseek-chat', tier: 'light' }], budget: null })
  const withoutBudget = await renderPrompt(h, h.parent)
  assert.equal(withoutBudget.split('\n').some((line) => /budget/i.test(line)), false)
})

test('p2: settings/get defaults and settings/set presets round-trip while preserving other fields', async (t) => {
  const h = await harness(t)
  const initial = await rpcOk(h, 'settings/get', {})
  assert.deepEqual(initial.prices, {})
  assert.equal(initial.currency, '¥')
  assert.ok(Array.isArray(initial.presets))
  assert.equal(initial.newSession, null)
  assert.deepEqual(initial.tiers, {})

  const presetConfig = {
    routes: [{ provider: 'zhipu', model: 'glm-4.6', reasoningEffort: 'high', tier: 'heavy' }],
    assign: 'tier-first',
    defaultTier: 'heavy',
    fork: 'pool',
    budget: { tokens: 5000, mode: 'warn' },
    autoUpgrade: 'off',
  }
  const saved = await rpcOk(h, 'settings/set', { presets: [{ id: 'preset-1', name: '省钱', config: presetConfig }] })
  assert.equal(saved.presets.length, 1)
  assert.equal(saved.presets[0].id, 'preset-1')
  assert.equal(saved.presets[0].name, '省钱')
  const config = saved.presets[0].config
  // The tier is global: preset configs store routes without tiers, and the
  // legacy tier sent with a config is folded into the global tier map.
  assert.deepEqual(config.routes, [{ provider: 'zhipu', model: 'glm-4.6', reasoningEffort: 'high' }])
  assert.deepEqual(saved.tiers, { 'zhipu::glm-4.6': 'heavy' })
  assert.deepEqual(h.storage.tables.settings.global.tiers, { 'zhipu::glm-4.6': 'heavy' })
  for (const key of ['assign', 'defaultTier', 'fork', 'autoUpgrade']) assert.equal(config[key], presetConfig[key], `preset.config.${key}`)
  assert.deepEqual(config.budget, presetConfig.budget)
  assert.ok(h.storage.tables.settings.global, 'settings must be stored in table settings under key global')
  assert.deepEqual(h.storage.tables.settings.global.presets, saved.presets)

  assert.deepEqual(await rpcOk(h, 'settings/get', {}), saved)

  // deleting a preset is a whole-table replace (the client sends the remaining presets)
  const removed = await rpcOk(h, 'settings/set', { presets: [] })
  assert.deepEqual(removed.presets, [])
  assert.deepEqual(h.storage.tables.settings.global.presets, [])
  assert.deepEqual((await rpcOk(h, 'settings/get', {})).presets, [])
  await rpcOk(h, 'settings/set', { presets: saved.presets })

  // partial update keeps every other field
  const updated = await rpcOk(h, 'settings/set', { currency: '$' })
  assert.equal(updated.currency, '$')
  assert.deepEqual(updated.presets, saved.presets)
  assert.equal(updated.newSession, null)
  assert.deepEqual(updated.prices, {})

  // price/set shares the settings record
  await rpcOk(h, 'price/set', { provider: 'deepseek-account', model: 'deepseek-chat', ...PRICES_CHAT })
  const afterPrice = await rpcOk(h, 'settings/get', {})
  assert.equal(afterPrice.currency, '$')
  assert.deepEqual(afterPrice.presets, saved.presets)
  assert.deepEqual(afterPrice.prices['deepseek-account::deepseek-chat'], PRICES_CHAT)

  // applying the preset through pool/set lands the stored config on the session
  const applied = await rpcOk(h, 'pool/set', { sessionId: 'lead', ...config })
  assert.equal(applied.assign, 'tier-first')
  assert.equal(applied.defaultTier, 'heavy')
  assert.equal(applied.fork, 'pool')
  assert.deepEqual(applied.budget, presetConfig.budget)
  assert.deepEqual(applied.routes, presetConfig.routes)
})

test('p2: settings newSession is returned for recordless sessions with routes validated; existing records win', async (t) => {
  const h = await harness(t)
  await setPolicy(h, [{ provider: 'zhipu', model: 'glm-4.6' }])
  const newSession = {
    routes: [
      { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'low', tier: 'light' },
      { provider: 'deepseek-account', model: 'ghost-model' },
    ],
    assign: 'tier-first',
    defaultTier: 'medium',
    fork: 'pool',
    budget: { tokens: 2000, mode: 'warn' },
    autoUpgrade: 'resume',
  }
  const saved = await rpcOk(h, 'settings/set', { newSession })
  assert.equal(saved.newSession.defaultTier, 'medium')

  const fresh = await rpcOk(h, 'pool/get', { sessionId: 'brand-new' })
  assert.equal(fresh.version, 2)
  assert.deepEqual(fresh.routes, [{ provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'low', tier: 'light' }])
  assert.equal(fresh.assign, 'tier-first')
  assert.equal(fresh.defaultTier, 'medium')
  assert.equal(fresh.fork, 'pool')
  assert.deepEqual(fresh.budget, { tokens: 2000, mode: 'warn' })
  assert.equal(fresh.autoUpgrade, 'resume')

  // a session with its own record is unaffected
  const existing = await rpcOk(h, 'pool/get', { sessionId: 'lead' })
  assert.deepEqual(existing.routes, [{ provider: 'zhipu', model: 'glm-4.6' }])
  assert.equal(existing.defaultTier, 'light')
  assert.equal(existing.fork, 'inherit')

  // explicit clearing on a session with a record returns the newSession config too
  await setPolicy(h, [CHAT])
  const cleared = await setPolicy(h, [])
  assert.equal(cleared.version, 2)
  assert.equal(cleared.defaultTier, 'medium')
  assert.equal(cleared.fork, 'pool')
  assert.deepEqual(cleared.routes, [{ provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'low', tier: 'light' }])
  assert.equal(h.storage.tables.sessions.lead, undefined)

  // clearing newSession restores the built-in new defaults
  await rpcOk(h, 'settings/set', { newSession: null })
  assert.deepEqual(await rpcOk(h, 'pool/get', { sessionId: 'another-new' }), NEW_DEFAULTS)
})

test('global tiers: a model tier set in one session applies to every session and survives restart', async (t) => {
  const h = await harness(t)
  const lead = await setPolicy(h, [{ ...CHAT, tier: 'heavy' }, GLM])
  assert.deepEqual(lead.routes, [{ ...CHAT, tier: 'heavy' }, GLM])
  assert.equal('tier' in h.storage.tables.sessions.lead.routes[0], false, 'tiers must not be stored on session routes')
  assert.deepEqual(h.storage.tables.settings.global.tiers, { 'deepseek-account::deepseek-chat': 'heavy' })

  // Another session checks the same model without a tier and still sees the global one.
  const other = await rpcOk(h, 'pool/set', { sessionId: 'other', routes: [CHAT] })
  assert.deepEqual(other.routes, [{ ...CHAT, tier: 'heavy' }])
  assert.deepEqual((await rpcOk(h, 'pool/get', { sessionId: 'other' })).routes, [{ ...CHAT, tier: 'heavy' }])

  // Changing the global map updates every session and the prompt text.
  const changed = await rpcOk(h, 'settings/set', { tiers: { 'deepseek-account::deepseek-chat': 'light' } })
  assert.deepEqual(changed.tiers, { 'deepseek-account::deepseek-chat': 'light' })
  assert.deepEqual((await rpcOk(h, 'pool/get', { sessionId: 'lead' })).routes, [{ ...CHAT, tier: 'light' }, GLM])
  assert.deepEqual((await rpcOk(h, 'pool/get', { sessionId: 'other' })).routes, [{ ...CHAT, tier: 'light' }])
  const text = await renderPrompt(h, h.parent)
  assert.ok(hasLine(text, 'light:', 'deepseek-chat'), text)

  // Restart keeps the global tiers and the stripped session records.
  const h2 = await harness(t, { tables: jsonClone(h.storage.tables) })
  assert.deepEqual((await rpcOk(h2, 'pool/get', { sessionId: 'lead' })).routes, [{ ...CHAT, tier: 'light' }, GLM])

  // Clearing the map removes the tier everywhere.
  await rpcOk(h, 'settings/set', { tiers: {} })
  assert.deepEqual((await rpcOk(h, 'pool/get', { sessionId: 'lead' })).routes, [CHAT, GLM])
  assert.deepEqual((await rpcOk(h, 'pool/get', { sessionId: 'other' })).routes, [CHAT])
})

test('global tiers: legacy per-session and preset tiers migrate into settings and are stripped from records', async (t) => {
  const h = await harness(t, {
    tables: {
      sessions: {
        lead: [
          { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'low', tier: 'medium' },
          { provider: 'zhipu', model: 'glm-4.6', tier: 'heavy' },
        ],
        other: [{ provider: 'deepseek-account', model: 'deepseek-chat', tier: 'light' }],
      },
      settings: {
        global: {
          currency: '¥',
          prices: {},
          presets: [{
            id: 'p1',
            name: '预设',
            config: {
              version: 2,
              routes: [{ provider: 'zhipu', model: 'glm-4.6', tier: 'heavy' }],
              assign: 'tier-first',
              defaultTier: 'medium',
              fork: 'inherit',
              budget: null,
              autoUpgrade: 'off',
            },
          }],
          newSession: null,
        },
      },
    },
  })
  // The first legacy session wins the global map; later conflicting values do not override it.
  assert.deepEqual((await rpcOk(h, 'pool/get', { sessionId: 'lead' })).routes, [{ provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'low', tier: 'medium' }, { ...GLM, tier: 'heavy' }])
  assert.deepEqual((await rpcOk(h, 'pool/get', { sessionId: 'other' })).routes, [{ ...CHAT, tier: 'medium' }])
  assert.deepEqual(h.storage.tables.settings.global.tiers, { 'deepseek-account::deepseek-chat': 'medium', 'zhipu::glm-4.6': 'heavy' })
  assert.equal('tier' in h.storage.tables.sessions.lead.routes[0], false, 'migrated session records must be stripped')
  assert.equal('tier' in h.storage.tables.sessions.other.routes[0], false, 'migrated session records must be stripped')
  assert.equal('tier' in h.storage.tables.settings.global.presets[0].config.routes[0], false, 'migrated preset records must be stripped')
})

test('p2: team/enable enables agent teams through agentTeams.setEnabled(agent, true)', async (t) => {
  const h = await harness(t, { teamEnabled: false })
  const value = await rpcOk(h, 'team/enable', { sessionId: 'lead' })
  assert.deepEqual(value, { enabled: true })
  assert.equal(h.calls.setEnabled.length, 1)
  assert.equal(h.calls.setEnabled[0].agent, h.parent)
  assert.equal(h.calls.setEnabled[0].enabled, true)
  assert.equal(h.state.teamEnabled, true)

  // unknown session: contract allows either setEnabled(sessionId, true) fallback or an error
  const unknown = await h.call('team/enable', { sessionId: 'unknown' })
  if (unknown.ok === true) {
    assert.equal(h.calls.setEnabled.length, 2)
    assert.ok(h.calls.setEnabled[1].agent === 'unknown' || h.calls.setEnabled[1].agent === undefined, 'fallback setEnabled must receive the session id')
    assert.equal(h.calls.setEnabled[1].enabled, true)
  } else {
    assert.equal(unknown.error.code, 'subagent-manager/failed')
    assert.equal(h.calls.setEnabled.length, 1)
  }
  assert.equal((await rpcErr(h, 'team/enable', {})).code, 'subagent-manager/failed')
})

test('p2: every new method rejects non-owner peers with forbidden', async (t) => {
  const h = await harness(t)
  const nonOwner = { principal: { kind: 'other' } }
  const calls = [
    ['usage/get', { sessionId: 'lead' }],
    ['price/get', {}],
    ['price/set', { provider: 'deepseek-account', model: 'deepseek-chat', input: 1 }],
    ['settings/get', {}],
    ['settings/set', { currency: '$' }],
    ['child/interrupt', { childId: 'c' }],
    ['child/prompt', { childId: 'c', content: 'x' }],
    ['child/resume', { sessionId: 'lead', childId: 'c' }],
    ['team/enable', { sessionId: 'lead' }],
  ]
  for (const [method, payload] of calls) {
    const error = await rpcErr(h, method, payload, nonOwner)
    assert.equal(error.code, 'subagent-manager/forbidden', method)
  }
  assert.equal(h.calls.setEnabled.length, 0)
  assert.equal(h.calls.interrupt.length, 0)
  assert.equal(h.calls.prompt.length, 0)
  assert.equal(h.calls.selectModel.length, 0)
  assert.deepEqual(h.storage.tables.settings.global, undefined)
})

test('storage: the kv unit name matches the storage backend UNIT_NAME_RE (snake_case, no hyphen)', async (t) => {
  const h = await harness(t)
  assert.equal(h.storage.opened.length, 1, 'the storage kv unit must be opened once')
  const name = h.storage.opened[0].name
  assert.match(name, /^[a-z][a-z0-9_]*$/, `unit name ${JSON.stringify(name)} must match storage-json's UNIT_NAME_RE`)
})
