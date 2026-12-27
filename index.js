/**
 * Subagent manager — host half (v2).
 *
 * The owner picks, per root Session, a policy: a set of catalog routes
 * (provider + model + optional reasoning effort + optional tier), the default
 * assignment strategy, how fork providers are treated, an optional budget,
 * and auto-upgrade behaviour. The policy is persisted in the storage hub and
 * applied to every child that a member of that Session's subagent tree
 * delegates:
 *
 * - `tier-first` (default): unnamed delegations round-robin inside the default
 *   tier; when that tier is empty they fall back to every routable route;
 * - `round-robin`: unnamed delegations round-robin across every routable route;
 * - a delegation that names a pool route keeps it (provider+model, model-only
 *   or provider-only when the pool holds exactly one match);
 * - fork providers (`inheritsParentContext`) keep the parent's model when
 *   `fork === 'inherit'`, otherwise they are treated like any other child;
 * - no pool → delegation is left untouched (children inherit the lead's model).
 *
 * The module also exposes the prompt context that tells the lead which tiers
 * exist, per-child usage/cost accounting with user-supplied unit prices, and
 * the RPC surface documented in docs/RPC.md. Nothing here appends Session
 * events or changes user defaults.
 * @module dsh-subagent-manager
 */

/** Cordis plugin name. */
export const name = 'subagent-manager'

/** The hook and the browser channel need these services; storage stays optional. */
export const inject = ['subagents', 'agents', 'modelController', 'connection']

const CHANNEL = '/subagent-manager'
const TABLE = 'sessions'
const SETTINGS_TABLE = 'settings'
const USAGE_TABLE = 'usage'
const SETTINGS_KEY = 'global'
// Storage unit name: dsh-storage-json requires UNIT_NAME_RE = /^[a-z][a-z0-9_]*$/ (no hyphens);
// a hyphenated name makes kv.open throw `invalid unit name`. Kept at the historical
// `subagent_model_pool` value so session pools, settings and usage survive the plugin rename.
const UNIT_NAME = 'subagent_model_pool'
const UNIT_DESCRIPTOR = { name: UNIT_NAME, version: 2, tables: [TABLE, SETTINGS_TABLE, USAGE_TABLE], hasGlobal: false }
const CATALOG_TTL_MS = 30_000
const CATALOG_WAIT_MS = 1500
const PROMPT_CONTEXT_NAME = 'subagent:manager'
const PROMPT_CONTEXT_ORDER = 120
const AUTO_UPGRADE_LIMIT = 2

/** Ordered tiers; the index is also the "how heavy" rank. */
const TIERS = ['light', 'medium', 'heavy']
const TIER_TEXT = {
  light: 'reading, searching, summarizing, formatting, small localized edits',
  medium: 'routine implementation, tests, and reviews',
  heavy: 'design, cross-module refactoring, hard debugging, security review',
}
const ASSIGNS = ['tier-first', 'round-robin']
const FORKS = ['inherit', 'pool']
const AUTO_UPGRADES = ['off', 'resume']
const BUDGET_MODES = ['warn', 'block']

/** Stable identity of a provider/model route. */
const routeKey = (route) => `${route.provider}\0${route.model}`
/** Identity of a priced model. */
const priceKey = (provider, model) => `${provider}::${model}`

/** Structural check for a stored pool entry. */
const isRoute = (value) =>
  typeof value?.provider === 'string' && value.provider !== ''
  && typeof value?.model === 'string' && value.model !== ''

const detachedRoute = (route) => {
  const copy = { provider: route.provider, model: route.model }
  if (typeof route.reasoningEffort === 'string' && route.reasoningEffort !== '') copy.reasoningEffort = route.reasoningEffort
  if (TIERS.includes(route.tier)) copy.tier = route.tier
  return copy
}

/** Fresh built-in policy for a Session without a record. */
const defaultPolicy = () => ({
  version: 2,
  routes: [],
  assign: 'tier-first',
  defaultTier: 'light',
  fork: 'inherit',
  budget: null,
  autoUpgrade: 'off',
})

const cloneBudget = (budget) => {
  if (budget === null || typeof budget !== 'object') return null
  const next = { mode: BUDGET_MODES.includes(budget.mode) ? budget.mode : 'warn' }
  if (typeof budget.tokens === 'number' && Number.isFinite(budget.tokens) && budget.tokens > 0) next.tokens = budget.tokens
  if (typeof budget.money === 'number' && Number.isFinite(budget.money) && budget.money > 0) next.money = budget.money
  return next.tokens === undefined && next.money === undefined ? null : next
}

/**
 * Normalise a stored policy object (lenient: unknown values fall back).
 * @param value - Raw stored policy.
 * @returns A fresh policy object.
 */
const normalizeStoredPolicy = (value) => {
  const policy = defaultPolicy()
  if (value === null || typeof value !== 'object') return policy
  if (Array.isArray(value.routes)) policy.routes = value.routes.filter(isRoute).map(detachedRoute)
  if (ASSIGNS.includes(value.assign)) policy.assign = value.assign
  if (TIERS.includes(value.defaultTier)) policy.defaultTier = value.defaultTier
  if (FORKS.includes(value.fork)) policy.fork = value.fork
  if (AUTO_UPGRADES.includes(value.autoUpgrade)) policy.autoUpgrade = value.autoUpgrade
  if (value.budget === null) policy.budget = null
  else if (value.budget !== undefined) policy.budget = cloneBudget(value.budget)
  return policy
}

/** Deep-enough copy of one policy, safe to hand to callers. */
const clonePolicy = (policy) => ({
  version: 2,
  routes: (policy.routes ?? []).filter(isRoute).map(detachedRoute),
  assign: ASSIGNS.includes(policy.assign) ? policy.assign : 'tier-first',
  defaultTier: TIERS.includes(policy.defaultTier) ? policy.defaultTier : 'light',
  fork: FORKS.includes(policy.fork) ? policy.fork : 'inherit',
  budget: cloneBudget(policy.budget),
  autoUpgrade: AUTO_UPGRADES.includes(policy.autoUpgrade) ? policy.autoUpgrade : 'off',
})

/** The wire shape returned by pool/get and pool/set. */
const poolView = (policy) => clonePolicy(policy)

/** Normalise a `budget` field from a client write; `undefined` means invalid/ignored. */
const normalizeBudgetInput = (value) => {
  if (value === null) return null
  if (typeof value !== 'object' || Array.isArray(value)) return undefined
  return cloneBudget(value)
}

/** Non-negative finite number from a loose value, or undefined. */
const looseNumber = (value) => {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : undefined
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined
  }
  return undefined
}

const num = (value) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0)

/** Best-effort UUID without requiring crypto in odd hosts. */
const newRequestId = () => {
  try {
    if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID()
  } catch { /* fall through */ }
  return `pool-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

/**
 * Index the model catalog by route.
 * @param catalog - Result of `ctx.modelController.catalog()`.
 * @returns Map keyed by `provider\0model`.
 */
function indexCatalog(catalog) {
  const index = new Map()
  const routable = new Set(Array.isArray(catalog?.routableProviders) ? catalog.routableProviders : [])
  for (const group of Array.isArray(catalog?.groups) ? catalog.groups : []) {
    const models = Array.isArray(group?.models) ? group.models : []
    for (const model of models) {
      const efforts = (model.reasoning?.efforts ?? [])
        .map((effort) => effort?.id)
        .filter((id) => typeof id === 'string' && id !== '')
      index.set(`${group.id}\0${model.id}`, {
        provider: group.id,
        providerName: typeof group.name === 'string' && group.name !== '' ? group.name : group.id,
        model: model.id,
        modelName: typeof model.name === 'string' && model.name !== '' ? model.name : model.id,
        efforts,
        defaultEffort: typeof model.reasoning?.defaultEffort === 'string' ? model.reasoning.defaultEffort : undefined,
        routable: routable.size === 0 || routable.has(group.id),
      })
    }
  }
  return index
}

// ------------------------------------------------------------- token maths --
const emptyTokens = () => ({
  inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0,
})

/**
 * Aggregate token counts across route buckets.
 * @param byRoute - Map of `provider\0model` → bucket.
 * @returns TokenSummary.
 */
const summarizeTokens = (byRoute) => {
  const tokens = emptyTokens()
  let requests = 0
  for (const bucket of byRoute.values()) {
    tokens.inputTokens += num(bucket.inputTokens)
    tokens.outputTokens += num(bucket.outputTokens)
    tokens.cacheReadTokens += num(bucket.cacheReadTokens)
    tokens.cacheWriteTokens += num(bucket.cacheWriteTokens)
    tokens.reasoningTokens += num(bucket.reasoningTokens)
    requests += num(bucket.requests)
  }
  return {
    ...tokens,
    totalTokens: tokens.inputTokens + tokens.outputTokens + tokens.cacheReadTokens + tokens.cacheWriteTokens,
    requests,
  }
}

/** Cache hit rate over billed input (uncached input + cache reads + cache writes). */
const hitRate = (tokens) => {
  const billed = tokens.inputTokens + tokens.cacheReadTokens + tokens.cacheWriteTokens
  return billed === 0 ? null : tokens.cacheReadTokens / billed
}

const copyRoutesInto = (target, byRoute) => {
  for (const [key, bucket] of byRoute) {
    const existing = target.get(key)
    if (existing === undefined) {
      target.set(key, {
        provider: bucket.provider, model: bucket.model,
        inputTokens: num(bucket.inputTokens), outputTokens: num(bucket.outputTokens),
        cacheReadTokens: num(bucket.cacheReadTokens), cacheWriteTokens: num(bucket.cacheWriteTokens),
        reasoningTokens: num(bucket.reasoningTokens), requests: num(bucket.requests),
      })
    } else {
      existing.inputTokens += num(bucket.inputTokens)
      existing.outputTokens += num(bucket.outputTokens)
      existing.cacheReadTokens += num(bucket.cacheReadTokens)
      existing.cacheWriteTokens += num(bucket.cacheWriteTokens)
      existing.reasoningTokens += num(bucket.reasoningTokens)
      existing.requests += num(bucket.requests)
    }
  }
}

/**
 * Scan one Session's own events.
 * @param events - `ownEvents()` or `readSession().events.slice(inheritedEventCount)`.
 * @returns Summary used by usage/get and child/resume.
 */
const summarizeEvents = (events) => {
  const byRoute = new Map()
  let firstAt = null
  let lastAt = null
  let lastModel = null
  let lastStopReason = null
  for (const event of events ?? []) {
    if (event === null || typeof event !== 'object' || typeof event.type !== 'string') continue
    const time = typeof event.time === 'number' && Number.isFinite(event.time) ? event.time : null
    if (time !== null) {
      if (firstAt === null || time < firstAt) firstAt = time
      if (lastAt === null || time > lastAt) lastAt = time
    }
    if (event.type === 'assistant/message') {
      const data = event.data
      const usage = data?.usage
      const source = data?.message?.source
      if (source?.kind === 'model' && typeof source.provider === 'string' && typeof source.model === 'string') {
        lastModel = { provider: source.provider, model: source.model }
        if (usage !== null && typeof usage === 'object') {
          const key = routeKey(source)
          let bucket = byRoute.get(key)
          if (bucket === undefined) {
            bucket = {
              provider: source.provider, model: source.model,
              inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, requests: 0,
            }
            byRoute.set(key, bucket)
          }
          bucket.inputTokens += num(usage.inputTokens)
          bucket.outputTokens += num(usage.outputTokens)
          bucket.cacheReadTokens += num(usage.cacheReadTokens)
          bucket.cacheWriteTokens += num(usage.cacheWriteTokens)
          bucket.reasoningTokens += num(usage.reasoningTokens)
          bucket.requests += 1
        }
      }
    } else if (event.type === 'turn/end') {
      const kind = event.data?.reason?.kind
      if (typeof kind === 'string') lastStopReason = kind
    } else if (event.type === 'model/selection') {
      const data = event.data
      if (typeof data?.provider === 'string' && typeof data?.model === 'string') {
        lastModel = { provider: data.provider, model: data.model }
      }
    }
  }
  return { byRoute, firstAt, lastAt, lastModel, lastStopReason }
}

/**
 * Install the pool store, the browser channel, the delegation hook, the
 * prompt context and the usage accounting.
 * @param ctx - Plugin context; `inject` already guarantees the hard services.
 */
export function apply(ctx) {
  const logger = ['info', 'warn', 'error'].every((level) => typeof ctx.logger?.[level] === 'function')
    ? ctx.logger
    : console

  /** Cordis service lookup that tolerates missing optional services. */
  const getService = (serviceName) => {
    let value
    try { value = ctx[serviceName] } catch { value = undefined }
    if (value !== undefined && value !== null) return value
    try {
      if (typeof ctx.get === 'function') return ctx.get(serviceName)
    } catch { /* not provided */ }
    return undefined
  }

  // ---------------------------------------------------------------- storage --
  /** Root Session id → persisted v2 policy. */
  const policies = new Map()
  /** Root Session id → round-robin turn for multi-route pools (memory only). */
  const counters = new Map()
  /** Child Session id → root Session id (memory only). */
  const childRoots = new Map()
  /** Child Session id → number of auto upgrades already performed. */
  const autoUpgrades = new Map()
  /** Root Session id → persisted usage archive `{ children: { [childId]: entry } }`. */
  const usageArchive = new Map()
  /** Global settings: prices, currency, presets, new-session policy, model tiers. */
  const settings = {
    currency: '¥',
    prices: {},
    presets: [],
    newSession: null,
    /** provider::model → tier; shared by every session and preset. */
    tiers: {},
  }
  /** Set whenever hoistRouteTiers folds a legacy route tier into `settings.tiers`. */
  let tiersHoisted = false
  let unit = null
  let disposed = false
  const ready = (async () => {
    let storage
    try { storage = ctx.get('storage') } catch { storage = undefined }
    let backendNames = []
    try { backendNames = storage?.backend?.names?.() ?? [] } catch { backendNames = [] }
    const backendName = backendNames.find((candidate) => {
      try { return storage.backend.get(candidate)?.kv != null } catch { return false }
    })
    if (backendName === undefined) {
      logger.warn('[subagent-manager] no storage backend with a kv facet is registered; pools stay in memory')
      return
    }
    try {
      const opened = await storage.backend.get(backendName).kv.open({ ...UNIT_DESCRIPTOR })
      if (disposed) { await opened.close?.(); return }
      unit = opened
      const snapshot = await unit.loadAll()
      const tables = snapshot?.tables ?? {}
      const sessionRecords = tables[TABLE] ?? {}
      for (const [sessionId, value] of Object.entries(sessionRecords)) {
        if (Array.isArray(value)) {
          // v1 record: a bare route list. Keep its behaviour: round-robin across all routes, fork goes through the pool.
          policies.set(sessionId, normalizeStoredPolicy({ routes: value, assign: 'round-robin', defaultTier: 'light', fork: 'pool' }))
        } else if (value !== null && typeof value === 'object') {
          policies.set(sessionId, normalizeStoredPolicy(value))
        }
      }
      const globalRecord = (tables[SETTINGS_TABLE] ?? {})[SETTINGS_KEY]
      tiersHoisted = false
      if (globalRecord !== null && typeof globalRecord === 'object') applySettingsRecord(globalRecord)
      // Older records kept a tier on each session route; move them into the
      // global map once and rewrite the stripped records so a later tier reset
      // cannot be resurrected by stale route data.
      let tiersDirty = false
      let settingsDirty = tiersHoisted
      for (const [sessionId, policy] of policies) {
        if (hoistRouteTiers(policy.routes)) {
          tiersDirty = true
          await writePolicy(sessionId)
        }
      }
      if (settings.newSession !== null && hoistRouteTiers(settings.newSession.routes)) {
        tiersDirty = true
        settingsDirty = true
      }
      for (const preset of settings.presets) {
        if (hoistRouteTiers(preset.config.routes)) {
          tiersDirty = true
          settingsDirty = true
        }
      }
      if (tiersDirty || settingsDirty) await writeSettings()
      const usageRecords = tables[USAGE_TABLE] ?? {}
      for (const [rootId, value] of Object.entries(usageRecords)) {
        if (value !== null && typeof value === 'object' && value.children !== null && typeof value.children === 'object') {
          for (const [childId, entry] of Object.entries(value.children)) {
            if (entry !== null && typeof entry === 'object') {
              if (typeof entry.parentRootId === 'string') childRoots.set(childId, entry.parentRootId)
            }
          }
          usageArchive.set(rootId, { children: { ...value.children } })
        }
      }
      logger.info(`[subagent-manager] restored ${policies.size} session pool(s) from backend "${backendName}"`)
    } catch (error) {
      logger.warn(`[subagent-manager] could not open pool storage: ${error instanceof Error ? error.message : String(error)}`)
    }
  })()
  ctx.effect(() => () => {
    disposed = true
    const closing = unit
    unit = null
    void closing?.close?.()
  })

  /** Write one Session's policy through, or clear it when absent (no ready wait). */
  const writePolicy = async (sessionId) => {
    if (unit === null) return
    const policy = policies.get(sessionId)
    if (policy === undefined) await unit.deleteRecord(TABLE, sessionId)
    else await unit.putRecord(TABLE, sessionId, clonePolicy(policy))
  }

  const writeSettings = async () => {
    if (unit === null) return
    await unit.putRecord(SETTINGS_TABLE, SETTINGS_KEY, {
      currency: settings.currency,
      prices: { ...settings.prices },
      presets: settings.presets.map((preset) => ({ id: preset.id, name: preset.name, config: clonePolicy(preset.config) })),
      newSession: settings.newSession === null ? null : clonePolicy(settings.newSession),
      tiers: { ...settings.tiers },
    })
  }

  /**
   * Write one Session's policy through, or clear it when absent.
   * @param sessionId - Root Session id.
   */
  const persistPolicy = async (sessionId) => {
    await ready
    await writePolicy(sessionId)
  }

  const persistSettings = async () => {
    await ready
    await writeSettings()
  }

  const persistUsage = async (rootId) => {
    await ready
    if (unit === null) return
    const record = usageArchive.get(rootId)
    if (record === undefined || Object.keys(record.children).length === 0) {
      if (record !== undefined) await unit.deleteRecord(USAGE_TABLE, rootId)
      return
    }
    await unit.putRecord(USAGE_TABLE, rootId, { children: { ...record.children } })
  }

  /** Fold a stored global settings record into memory (lenient). */
  function applySettingsRecord(record) {
    if (typeof record.currency === 'string' && record.currency.trim() !== '') settings.currency = record.currency.trim().slice(0, 8)
    if (record.prices !== null && typeof record.prices === 'object' && !Array.isArray(record.prices)) {
      const prices = {}
      for (const [key, value] of Object.entries(record.prices)) {
        const price = normalizePriceRecord(value)
        if (price !== undefined) prices[key] = price
      }
      settings.prices = prices
    }
    if (Array.isArray(record.presets)) {
      settings.presets = []
      for (const preset of record.presets) {
        const normalized = normalizePreset(preset)
        if (normalized !== undefined) settings.presets.push(normalized)
      }
    }
    if (record.newSession === null) settings.newSession = null
    else if (record.newSession !== null && typeof record.newSession === 'object') settings.newSession = normalizeStoredPolicy(record.newSession)
    if (record.tiers !== null && typeof record.tiers === 'object' && !Array.isArray(record.tiers)) {
      settings.tiers = normalizeTierRecord(record.tiers)
    }
  }

  /** Keep only well-formed `provider::model → tier` entries. */
  const normalizeTierRecord = (value) => {
    const tiers = {}
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return tiers
    for (const [key, tier] of Object.entries(value)) {
      const separator = key.indexOf('::')
      if (separator <= 0 || separator + 2 >= key.length) continue
      if (TIERS.includes(tier)) tiers[key] = tier
    }
    return tiers
  }

  const tierKeyOf = (route) => priceKey(route.provider, route.model)

  /**
   * Move any legacy per-route tier into the global map and strip it from the
   * route. `override` lets a direct write replace an existing global tier;
   * migration keeps the existing value.
   * @returns Whether at least one route carried a tier.
   */
  const hoistRouteTiers = (routes, { override = false } = {}) => {
    let changed = false
    for (const route of Array.isArray(routes) ? routes : []) {
      if (!TIERS.includes(route.tier)) continue
      const key = tierKeyOf(route)
      if (override || !Object.prototype.hasOwnProperty.call(settings.tiers, key)) settings.tiers[key] = route.tier
      delete route.tier
      changed = true
    }
    if (changed) tiersHoisted = true
    return changed
  }

  const stripRouteTiers = (routes) => {
    for (const route of Array.isArray(routes) ? routes : []) delete route.tier
  }

  /** Current global tier of one model, if assigned. */
  const globalTierOf = (route) => {
    const tier = settings.tiers[tierKeyOf(route)]
    return TIERS.includes(tier) ? tier : undefined
  }

  /** A fresh policy with the global model tiers overlaid onto its routes. */
  const withGlobalTiers = (policy) => {
    const next = clonePolicy(policy)
    for (const route of next.routes) {
      const tier = globalTierOf(route)
      if (tier === undefined) delete route.tier
      else route.tier = tier
    }
    return next
  }

  const normalizePriceRecord = (value) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
    const price = {}
    for (const field of ['input', 'output', 'cacheRead', 'cacheWrite']) {
      const n = looseNumber(value[field])
      if (n !== undefined) price[field] = n
    }
    return Object.keys(price).length === 0 ? undefined : price
  }

  const normalizePreset = (value) => {
    if (value === null || typeof value !== 'object') return undefined
    if (typeof value.id !== 'string' || value.id === '' || typeof value.name !== 'string' || value.name === '') return undefined
    if (value.config === null || typeof value.config !== 'object') return undefined
    const config = clonePolicy(normalizeStoredPolicy(value.config))
    hoistRouteTiers(config.routes)
    return { id: value.id, name: value.name, config }
  }

  // ---------------------------------------------------------------- catalog --
  let catalogIndex = null
  let catalogPromise = null
  let catalogAt = 0
  /**
   * Read the model catalog through a short-lived cache.
   * @returns The catalog; the route index is refreshed as a side effect.
   */
  const loadCatalog = () => {
    if (catalogPromise !== null && Date.now() - catalogAt < CATALOG_TTL_MS) return catalogPromise
    catalogAt = Date.now()
    catalogPromise = Promise.resolve(ctx.modelController.catalog()).then((catalog) => {
      catalogIndex = indexCatalog(catalog)
      return catalog
    }, (error) => {
      catalogPromise = null
      throw error
    })
    return catalogPromise
  }
  /** Best-effort catalog index for the delegation hook; never throws. */
  const freshIndex = async () => {
    try {
      await Promise.race([loadCatalog(), sleep(CATALOG_WAIT_MS).then(() => { throw new Error('catalog timed out') })])
    } catch (error) {
      logger.warn(`[subagent-manager] model catalog unavailable, delegation keeps its own route: ${error instanceof Error ? error.message : String(error)}`)
    }
    return catalogIndex
  }
  // Warm the catalog so prompt-time route filtering has something to work with.
  void (async () => { await ready; try { await loadCatalog() } catch { /* best effort */ } })()

  // ------------------------------------------------------------- pool logic --
  const requireSessionId = (payload) => {
    if (typeof payload?.sessionId !== 'string' || payload.sessionId === '') throw new Error('sessionId is required')
    return payload.sessionId
  }
  const requireChildId = (payload) => {
    if (typeof payload?.childId !== 'string' || payload.childId === '') throw new Error('childId is required')
    return payload.childId
  }

  /**
   * Validate requested routes against the catalog; unknown, non-routable and
   * duplicate routes, and unknown efforts/tiers, are dropped.
   * @param requested - Candidate routes from the client.
   * @returns The routes that survived validation.
   */
  const validateRoutes = async (requested) => {
    await loadCatalog()
    const index = catalogIndex
    const seen = new Set()
    const routes = []
    for (const item of Array.isArray(requested) ? requested : []) {
      if (!isRoute(item)) continue
      const entry = index?.get(routeKey(item))
      if (entry === undefined || !entry.routable || seen.has(routeKey(item))) continue
      seen.add(routeKey(item))
      const route = { provider: entry.provider, model: entry.model }
      if (typeof item.reasoningEffort === 'string' && entry.efforts.includes(item.reasoningEffort)) route.reasoningEffort = item.reasoningEffort
      if (TIERS.includes(item.tier)) route.tier = item.tier
      routes.push(route)
    }
    return routes
  }

  /** Filter a stored route list against the current catalog index (best effort). */
  const availableRoutes = (routes, index) => {
    if (index === null) return [...routes]
    return routes.filter((route) => index.get(routeKey(route))?.routable === true)
  }

  /**
   * Effective policy of a Session: the stored record, else the new-session
   * default (routes validated against the catalog), else the built-in default.
   * @param sessionId - Root Session id.
   * @returns A fresh policy object.
   */
  const effectivePolicy = async (sessionId) => {
    await ready
    const stored = policies.get(sessionId)
    if (stored !== undefined) return withGlobalTiers(stored)
    if (settings.newSession !== null) {
      const next = clonePolicy(settings.newSession)
      try { next.routes = await validateRoutes(next.routes) } catch { /* keep the configured routes */ }
      return withGlobalTiers(next)
    }
    return withGlobalTiers(defaultPolicy())
  }

  /** Synchronous policy view for the prompt context (uses the cached catalog index). */
  const syncPolicy = (sessionId) => {
    const stored = policies.get(sessionId)
    if (stored !== undefined) return withGlobalTiers(stored)
    if (settings.newSession !== null) return withGlobalTiers(settings.newSession)
    return withGlobalTiers(defaultPolicy())
  }

  /** Root Session id of an Agent-like value or session id. */
  const rootSessionId = (agent) => {
    let root = agent
    try {
      const resolved = ctx.subagents.rootOf(agent)
      if (resolved !== undefined && resolved !== null) root = resolved
    } catch { /* keep the input */ }
    if (typeof root === 'string') return root
    return root?.session?.id
  }

  // ------------------------------------------------------------- usage maths --
  const liveSession = (sessionId) => {
    const sessions = getService('sessions')
    if (sessions === undefined || typeof sessions.get !== 'function') return undefined
    try { return sessions.get(sessionId) } catch { return undefined }
  }

  /**
   * Read one Session's own events: the live Session when it is loaded, else
   * its persisted log without inherited (fork) events.
   * @returns An event array, or null when the log cannot be read.
   */
  const readOwnEvents = async (sessionId) => {
    const live = liveSession(sessionId)
    if (live !== undefined && typeof live.ownEvents === 'function') {
      try { return live.ownEvents() } catch { /* fall through to the log */ }
    }
    const query = getService('sessionQuery')
    if (query !== undefined && typeof query.readSession === 'function') {
      try {
        const data = await query.readSession(sessionId)
        if (!Array.isArray(data?.events)) return null
        const offset = Number.isInteger(data.inheritedEventCount) && data.inheritedEventCount > 0 ? data.inheritedEventCount : 0
        return data.events.slice(offset)
      } catch { return null }
    }
    return null
  }

  const readOwnEventsSync = (sessionId) => {
    const live = liveSession(sessionId)
    if (live !== undefined && typeof live.ownEvents === 'function') {
      try { return live.ownEvents() } catch { return null }
    }
    return null
  }

  /** Price lookup for one route. */
  const priceOf = (provider, model) => settings.prices[priceKey(provider, model)]

  /**
   * Cost of one set of route buckets; null when any used route has no price.
   * @param byRoute - Map of route key → bucket.
   * @returns Cost in `settings.currency`, or null.
   */
  const costOfRoutes = (byRoute) => {
    let cost = 0
    for (const bucket of byRoute.values()) {
      if (num(bucket.inputTokens) + num(bucket.outputTokens) + num(bucket.cacheReadTokens) + num(bucket.cacheWriteTokens) === 0) continue
      const price = priceOf(bucket.provider, bucket.model)
      if (price === undefined) return null
      cost += (num(bucket.inputTokens) * num(price.input)
        + num(bucket.outputTokens) * num(price.output)
        + num(bucket.cacheReadTokens) * num(price.cacheRead)
        + num(bucket.cacheWriteTokens) * num(price.cacheWrite)) / 1e6
    }
    return cost
  }

  /**
   * Merge live events with the persisted usage archive for one child.
   * @param childId - Child Session id.
   * @param archived - Persisted archive entry, if any.
   * @returns Normalised stats.
   */
  const archivedRouteMap = (archived) => {
    const byRoute = new Map()
    const archiveRoutes = archived?.routes
    if (archiveRoutes !== null && typeof archiveRoutes === 'object') {
      for (const [key, bucket] of Object.entries(archiveRoutes)) {
        if (bucket === null || typeof bucket !== 'object') continue
        const provider = typeof bucket.provider === 'string' ? bucket.provider : undefined
        const model = typeof bucket.model === 'string' ? bucket.model : undefined
        if (provider === undefined || model === undefined) continue
        byRoute.set(key, {
          provider, model,
          inputTokens: num(bucket.inputTokens), outputTokens: num(bucket.outputTokens),
          cacheReadTokens: num(bucket.cacheReadTokens), cacheWriteTokens: num(bucket.cacheWriteTokens),
          reasoningTokens: num(bucket.reasoningTokens), requests: num(bucket.requests),
        })
      }
    }
    return byRoute
  }

  const childStats = async (childId, archived) => {
    const events = await readOwnEvents(childId)
    let summary = null
    if (events !== null) summary = summarizeEvents(events)
    const byRoute = archivedRouteMap(archived)
    if (summary !== null && summary.byRoute.size > 0) {
      // Live events are the source of truth once they exist; persisted numbers would double count.
      byRoute.clear()
      for (const [key, bucket] of summary.byRoute) byRoute.set(key, {
        provider: bucket.provider, model: bucket.model,
        inputTokens: num(bucket.inputTokens), outputTokens: num(bucket.outputTokens),
        cacheReadTokens: num(bucket.cacheReadTokens), cacheWriteTokens: num(bucket.cacheWriteTokens),
        reasoningTokens: num(bucket.reasoningTokens), requests: num(bucket.requests),
      })
    }
    const firstAt = summary?.firstAt ?? archived?.firstAt ?? null
    const lastAt = summary?.lastAt ?? archived?.lastAt ?? null
    const durationMs = summary?.firstAt !== null && summary?.firstAt !== undefined && summary.lastAt !== null
      ? summary.lastAt - summary.firstAt
      : (typeof archived?.durationMs === 'number' ? archived.durationMs : null)
    return {
      byRoute,
      firstAt,
      lastAt,
      durationMs,
      lastModel: summary?.lastModel ?? archived?.model ?? null,
      stopReason: summary?.lastStopReason ?? archived?.stopReason ?? null,
      archived,
    }
  }

  /**
   * Compute the usage report for a root Session: its own usage plus every
   * descendant's own usage (fork-inherited events excluded).
   * @param rootId - Root Session id.
   * @param options - `{ signal }` for the RPC call.
   * @returns Usage payload described in docs/RPC.md.
   */
  const buildUsage = async (rootId, options = {}) => {
    await ready
    const policy = await effectivePolicy(rootId)
    let entries = []
    try {
      const listed = await ctx.subagents.listDescendants?.(rootId, options.signal)
      if (Array.isArray(listed)) entries = listed
    } catch { entries = [] }
    const archive = usageArchive.get(rootId)?.children ?? {}
    const rows = []
    const seen = new Set()
    const totalsByRoute = new Map()

    const rootEvents = await readOwnEvents(rootId)
    if (rootEvents !== null) copyRoutesInto(totalsByRoute, summarizeEvents(rootEvents).byRoute)

    const buildRow = (entry, stats, childId) => {
      const archived = stats.archived ?? {}
      const model = stats.lastModel ?? archived.model ?? null
      const route = model === null ? undefined : policy.routes.find((item) => item.provider === model.provider && item.model === model.model)
      const tier = route !== undefined && TIERS.includes(route.tier) ? route.tier : null
      const currentRank = tier === null ? 0 : TIERS.indexOf(tier)
      const canUpgrade = policy.routes.some((item) => TIERS.includes(item.tier) && TIERS.indexOf(item.tier) > currentRank)
      const tokens = summarizeTokens(stats.byRoute)
      return {
        childId,
        name: (typeof entry?.name === 'string' && entry.name !== '' ? entry.name : undefined)
          ?? (typeof entry?.label === 'string' && entry.label !== '' ? entry.label : undefined)
          ?? (typeof archived.name === 'string' && archived.name !== '' ? archived.name : undefined)
          ?? childId,
        activity: entry?.activity === 'running' ? 'running' : 'inactive',
        mode: typeof entry?.mode === 'string' ? entry.mode : null,
        model,
        tier,
        tokens,
        cost: costOfRoutes(stats.byRoute),
        durationMs: stats.durationMs,
        stopReason: stats.stopReason,
        continuable: entry?.mode === 'continuable' || archived.continuable === true,
        canUpgrade,
      }
    }

    for (const entry of entries) {
      if (entry === null || typeof entry !== 'object' || typeof entry.id !== 'string' || entry.id === '') continue
      if (entry.kind !== undefined && entry.kind !== 'child') continue
      seen.add(entry.id)
      childRoots.set(entry.id, rootId)
      const stats = await childStats(entry.id, archive[entry.id])
      copyRoutesInto(totalsByRoute, stats.byRoute)
      rows.push(buildRow(entry, stats, entry.id))
    }
    for (const [childId, archived] of Object.entries(archive)) {
      if (seen.has(childId)) continue
      childRoots.set(childId, rootId)
      const stats = await childStats(childId, archived)
      copyRoutesInto(totalsByRoute, stats.byRoute)
      rows.push(buildRow(null, stats, childId))
    }

    const tokens = summarizeTokens(totalsByRoute)
    const cost = costOfRoutes(totalsByRoute)
    const totals = { ...tokens, cost, cacheHitRate: hitRate(tokens) }
    return {
      totals,
      children: rows,
      priced: cost !== null,
      currency: settings.currency,
    }
  }

  /** Live-only synchronous usage estimate for the prompt context's budget line. */
  const syncUsageTotals = (rootId) => {
    const totalsByRoute = new Map()
    const addSession = (sessionId) => {
      const events = readOwnEventsSync(sessionId)
      if (events === null) return false
      copyRoutesInto(totalsByRoute, summarizeEvents(events).byRoute)
      return true
    }
    addSession(rootId)
    const archive = usageArchive.get(rootId)?.children ?? {}
    for (const [childId, archived] of Object.entries(archive)) {
      const knownRoot = childRoots.get(childId)
      if (knownRoot !== undefined && knownRoot !== rootId) continue
      if (!addSession(childId)) {
        childRoots.set(childId, rootId)
        copyRoutesInto(totalsByRoute, archivedRouteMap(archived))
      }
    }
    for (const [childId, knownRoot] of childRoots) {
      if (knownRoot !== rootId || childId === rootId) continue
      if (Object.prototype.hasOwnProperty.call(archive, childId)) continue
      addSession(childId)
    }
    return { tokens: summarizeTokens(totalsByRoute), cost: costOfRoutes(totalsByRoute) }
  }

  const budgetExceeded = (budget, totals) => {
    const overTokens = typeof budget.tokens === 'number' && totals.tokens.totalTokens >= budget.tokens
    const overMoney = typeof budget.money === 'number' && totals.cost !== null && totals.cost >= budget.money
    return overTokens || overMoney
  }

  // ---------------------------------------------------------- prompt context --
  /**
   * Text of the `subagent:manager` prompt context, or '' when it should not be injected.
   * @param context - systemPrompt context (`context.agent` is the addressed Agent).
   */
  const buildPromptText = (context) => {
    try {
      const agent = context?.agent
      if (agent === null || agent === undefined) return ''
      const agentTeams = getService('agentTeams')
      if (agentTeams === undefined || typeof agentTeams.isEnabled !== 'function') return ''
      let teamOn = false
      try { teamOn = agentTeams.isEnabled(agent) === true } catch { teamOn = false }
      if (!teamOn) return ''
      const rootId = rootSessionId(agent)
      if (typeof rootId !== 'string' || rootId === '') return ''
      const policy = syncPolicy(rootId)
      const routes = availableRoutes(policy.routes, catalogIndex)
      if (routes.length === 0) return ''

      const lines = ['Subagent manager (set by the user for this session):']
      for (const tier of TIERS) {
        const tierRoutes = routes.filter((route) => route.tier === tier)
        for (const route of tierRoutes) lines.push(routeLine(tier, route, true))
      }
      for (const route of routes.filter((item) => !TIERS.includes(item.tier))) lines.push(routeLine('unassigned', route, false))

      const tiered = routes.filter((route) => TIERS.includes(route.tier) && route.tier === policy.defaultTier)
      if (policy.assign === 'tier-first') {
        if (tiered.length > 0) {
          lines.push(`Tasks you do not route explicitly go to the "${policy.defaultTier}" tier. To pick a tier, pass the provider and model of one of its models (and reasoning_effort when useful) to the \`subagent\` tool; use a higher tier only when the task needs it. Models outside the pool are rewritten to the pool.`)
        } else {
          lines.push(`Tasks you do not route explicitly are spread across all pool models in turn because no model is assigned to the "${policy.defaultTier}" tier. To pick a tier, pass the provider and model of one of its models (and reasoning_effort when useful) to the \`subagent\` tool; use a higher tier only when the task needs it. Models outside the pool are rewritten to the pool.`)
        }
      } else {
        lines.push('Tasks you do not route explicitly are spread across the pool in turn. Pass the provider and model of a pool model (and reasoning_effort when useful) only when a specific model is needed. Models outside the pool are rewritten to the pool.')
      }

      if (policy.budget !== null && policy.budget.mode === 'warn' && (policy.budget.tokens !== undefined || policy.budget.money !== undefined)) {
        const used = syncUsageTotals(rootId)
        const parts = []
        if (policy.budget.tokens !== undefined) parts.push(`${used.tokens.totalTokens} of ${policy.budget.tokens} tokens`)
        if (policy.budget.money !== undefined) {
          const spent = used.cost === null ? 'n/a' : `${used.cost.toFixed(4)} ${settings.currency}`
          parts.push(`${spent} of ${policy.budget.money} ${settings.currency}`)
        }
        lines.push(`Budget: used ${parts.join('; ')}. Keep the work inside the budget; when it is exhausted new subagents may be refused.`)
      }
      return lines.join('\n')
    } catch {
      return ''
    }
  }

  const routeLine = (tier, route, withDescription) => {
    const effort = typeof route.reasoningEffort === 'string' && route.reasoningEffort !== '' ? `, effort ${route.reasoningEffort}` : ''
    return `- ${tier}: ${route.model} [provider ${route.provider}]${effort}${withDescription ? ` — ${TIER_TEXT[tier]}` : ''}`
  }

  const registerPromptContext = () => {
    const register = (sp) => {
      if (sp === undefined || sp === null || typeof sp.context !== 'function') return
      sp.context({
        name: PROMPT_CONTEXT_NAME,
        order: PROMPT_CONTEXT_ORDER,
        interpolate: false,
        text: (context) => buildPromptText(context),
      })
    }
    try {
      if (typeof ctx.inject === 'function') {
        ctx.inject(['systemPrompt'], (scope) => {
          register(scope?.systemPrompt ?? getService('systemPrompt'))
        })
        return
      }
      register(getService('systemPrompt'))
    } catch (error) {
      logger.warn(`[subagent-manager] could not register the prompt context: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // ------------------------------------------------------------- pool apply --
  /**
   * Rewrite one delegation's agent options from the delegating tree's policy.
   * @param spec - Activation spec handed to `subagents.startActivation`.
   * @returns The spec to activate; the input object when no pool applies.
   */
  const applyPool = async (spec) => {
    const parent = spec?.parent
    if (parent === undefined) return spec
    let rootId
    try { rootId = ctx.subagents.rootOf(parent)?.session?.id } catch { return spec }
    if (typeof rootId !== 'string' || rootId === '') return spec
    await ready
    if (disposed) return spec
    const policy = await effectivePolicy(rootId)
    if (policy.routes.length === 0) return spec

    if (policy.budget !== null && policy.budget.mode === 'block') {
      const report = await buildUsage(rootId).catch(() => null)
      const totals = report === null ? null : { tokens: report.totals, cost: report.totals.cost }
      if (totals !== null && budgetExceeded(policy.budget, totals)) {
        const error = new Error('subagent manager budget exhausted; new delegations are blocked until the budget is raised or turned off')
        error.code = 'subagent-manager/budget-exhausted'
        throw error
      }
    }

    const index = await freshIndex()
    const available = availableRoutes(policy.routes, index)
    if (available.length === 0) {
      logger.warn(`[subagent-manager] session ${rootId} names no route that is currently routable; delegation keeps its own route`)
      return spec
    }
    const requested = spec.agentOptions
    const requestedProvider = typeof requested?.provider === 'string' ? requested.provider : undefined
    const requestedModel = typeof requested?.model === 'string' ? requested.model : undefined

    // 1. A named route inside the pool is kept as-is.
    let explicit
    if (requestedProvider !== undefined && requestedModel !== undefined) {
      explicit = available.find((route) => route.provider === requestedProvider && route.model === requestedModel)
    } else if (requestedModel !== undefined && requestedProvider === undefined) {
      const matches = available.filter((route) => route.model === requestedModel)
      if (matches.length === 1) explicit = matches[0]
    } else if (requestedProvider !== undefined && requestedModel === undefined) {
      const matches = available.filter((route) => route.provider === requestedProvider)
      if (matches.length === 1) explicit = matches[0]
    }

    // 2. Fork providers keep the parent's model when configured to inherit (and consume no turn).
    if (explicit === undefined && policy.fork === 'inherit' && typeof spec.provider === 'string') {
      let inherits = false
      try {
        const provider = ctx.subagents.getProvider?.(spec.provider)
        inherits = provider?.inheritsParentContext === true
        if (!inherits && provider !== null && typeof provider === 'object') {
          const entry = provider[spec.provider]
          inherits = entry !== null && typeof entry === 'object' && entry.inheritsParentContext === true
        }
      } catch { inherits = false }
      if (inherits) return spec
    }

    let chosen
    if (explicit !== undefined) {
      chosen = explicit
    } else {
      let candidates = available
      if (policy.assign === 'tier-first') {
        const inTier = available.filter((route) => route.tier === policy.defaultTier)
        if (inTier.length > 0) candidates = inTier
      }
      const turn = counters.get(rootId) ?? 0
      counters.set(rootId, turn + 1)
      chosen = candidates[turn % candidates.length]
    }
    // An effort chosen for another model says nothing about this one.
    const { reasoningEffort: _dropped, ...requestedRest } = requested ?? {}
    const requestedEffort = typeof requested?.reasoningEffort === 'string' ? requested.reasoningEffort : undefined
    let reasoningEffort = chosen.reasoningEffort
    if (explicit !== undefined && requestedEffort !== undefined) {
      const allowed = index?.get(routeKey(chosen))?.efforts
      if (allowed === undefined || allowed.includes(requestedEffort)) reasoningEffort = requestedEffort
    }
    return {
      ...spec,
      agentOptions: {
        ...requestedRest,
        provider: chosen.provider,
        model: chosen.model,
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
      },
    }
  }

  // -------------------------------------------------------------- delegation --
  const service = ctx.subagents
  const original = service.startActivation
  // A pool failure must never fail the delegation itself: fall back to the untouched spec.
  // The one intentional exception is the budget guard.
  const hooked = function (spec) {
    return applyPool(spec).then(
      (next) => original.call(this, next),
      (error) => {
        if (error?.code === 'subagent-manager/budget-exhausted') throw error
        return original.call(this, spec)
      },
    )
  }
  ctx.effect(() => {
    if (typeof original !== 'function') {
      logger.warn('[subagent-manager] subagents.startActivation is not a function; the pool will only switch existing children')
      return () => {}
    }
    let restore = null
    try {
      const hadOwn = Object.prototype.hasOwnProperty.call(service, 'startActivation')
      const previousOwn = service.startActivation
      service.startActivation = hooked
      if (service.startActivation === hooked) {
        restore = hadOwn
          ? () => { service.startActivation = previousOwn }
          : () => { delete service.startActivation }
      }
    } catch { /* read-only instance: fall through to the prototype */ }
    if (restore === null && service.startActivation !== hooked) {
      const proto = Object.getPrototypeOf(service)
      const previousProto = proto?.startActivation
      try { proto.startActivation = hooked } catch { /* sealed prototype */ }
      if (proto?.startActivation !== hooked) {
        logger.warn('[subagent-manager] could not hook subagents.startActivation; the pool will only switch existing children')
        return () => {}
      }
      restore = () => { proto.startActivation = previousProto }
    }
    if (restore === null) return () => {}
    logger.info('[subagent-manager] delegation hook installed')
    return () => { restore() }
  })

  // ------------------------------------------------------- child end / auto --
  const resolveRootId = async (info) => {
    const childId = info?.id
    if (typeof childId === 'string' && childRoots.has(childId)) return childRoots.get(childId)
    const agents = getService('agents')
    const tryAgent = async (sessionId) => {
      if (typeof sessionId !== 'string' || sessionId === '') return undefined
      try {
        const agent = agents?.get?.(sessionId)
        if (agent === undefined || agent === null) return undefined
        const root = ctx.subagents.rootOf?.(agent) ?? agent
        const rootId = typeof root === 'string' ? root : root?.session?.id
        return typeof rootId === 'string' && rootId !== '' ? rootId : undefined
      } catch { return undefined }
    }
    const fromChild = await tryAgent(childId)
    if (fromChild !== undefined) return fromChild
    const parentSessionId = info?.parentSessionId
    if (typeof parentSessionId !== 'string' || parentSessionId === '') return undefined
    if (childRoots.has(parentSessionId)) return childRoots.get(parentSessionId)
    const fromParent = await tryAgent(parentSessionId)
    if (fromParent !== undefined) return fromParent
    return parentSessionId
  }

  /** Pick the lowest higher tier route in the pool for a child's current model. */
  const upgradeSelection = (policy, currentModel, index) => {
    const routes = availableRoutes(policy.routes, index)
    const currentRoute = currentModel === null ? undefined : routes.find((route) => route.provider === currentModel.provider && route.model === currentModel.model)
    const currentTier = currentRoute !== undefined && TIERS.includes(currentRoute.tier) ? currentRoute.tier : 'light'
    const currentRank = TIERS.indexOf(currentTier)
    const candidates = routes
      .filter((route) => TIERS.includes(route.tier) && TIERS.indexOf(route.tier) > currentRank)
      .sort((a, b) => TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier))
    return { currentTier, next: candidates[0] }
  }

  const promptText = (text) => [{ type: 'text', text }]

  const upgradeAndContinue = async (rootId, childId, signal) => {
    const policy = await effectivePolicy(rootId)
    const index = await freshIndex()
    const events = await readOwnEvents(childId)
    const currentModel = events === null ? null : summarizeEvents(events).lastModel
    const archived = usageArchive.get(rootId)?.children?.[childId]
    const model = currentModel ?? archived?.model ?? null
    const { currentTier, next } = upgradeSelection(policy, model, index)
    if (next === undefined) {
      const error = new Error('no higher-tier model in the pool')
      error.code = 'subagent-manager/no-higher-tier'
      throw error
    }
    const selection = next.reasoningEffort === undefined
      ? { provider: next.provider, model: next.model }
      : { provider: next.provider, model: next.model, reasoningEffort: next.reasoningEffort }
    const recorded = await ctx.subagents.selectModel(childId, selection, { kind: 'user' }, signal)
    await ctx.subagents.prompt({
      requestId: newRequestId(),
      childSessionId: childId,
      delivery: 'queue',
      content: promptText('继续'),
    }, signal)
    return { upgraded: true, tier: next.tier, fromTier: currentTier, selection: recorded ?? selection }
  }

  const handleSubagentEnd = async (info) => {
    try {
      if (info === null || typeof info !== 'object' || typeof info.id !== 'string' || info.id === '') return
      await ready
      const rootId = await resolveRootId(info)
      if (typeof rootId !== 'string' || rootId === '') return
      const childId = info.id
      childRoots.set(childId, rootId)
      const record = usageArchive.get(rootId) ?? { children: {} }
      const previous = record.children[childId]
      const stats = await childStats(childId, previous)
      const routes = {}
      for (const [key, bucket] of stats.byRoute) {
        routes[key] = {
          provider: bucket.provider, model: bucket.model,
          inputTokens: num(bucket.inputTokens), outputTokens: num(bucket.outputTokens),
          cacheReadTokens: num(bucket.cacheReadTokens), cacheWriteTokens: num(bucket.cacheWriteTokens),
          reasoningTokens: num(bucket.reasoningTokens), requests: num(bucket.requests),
        }
      }
      const stopReason = typeof info.stopReason === 'string' ? info.stopReason : (stats.stopReason ?? null)
      record.children[childId] = {
        name: typeof previous?.name === 'string' ? previous.name : undefined,
        model: stats.lastModel ?? previous?.model ?? null,
        routes,
        firstAt: stats.firstAt,
        lastAt: stats.lastAt,
        durationMs: stats.durationMs,
        stopReason,
        continuable: previous?.continuable === true,
        parentRootId: rootId,
      }
      usageArchive.set(rootId, record)
      await persistUsage(rootId)

      const policy = await effectivePolicy(rootId)
      if (policy.autoUpgrade !== 'resume' || stopReason !== 'max-tokens') return
      const used = autoUpgrades.get(childId) ?? 0
      if (used >= AUTO_UPGRADE_LIMIT) return
      autoUpgrades.set(childId, used + 1)
      await upgradeAndContinue(rootId, childId)
    } catch (error) {
      if (error?.code !== 'subagent-manager/no-higher-tier') {
        logger.warn(`[subagent-manager] subagent/end handling failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
  if (typeof ctx.on === 'function') ctx.on('subagent/end', (info) => handleSubagentEnd(info))

  // ------------------------------------------------------------ settings --
  const settingsView = () => ({
    currency: settings.currency,
    prices: { ...settings.prices },
    presets: settings.presets.map((preset) => ({ id: preset.id, name: preset.name, config: clonePolicy(preset.config) })),
    newSession: settings.newSession === null ? null : clonePolicy(settings.newSession),
    tiers: { ...settings.tiers },
  })

  /**
   * Apply a policy patch (assign / defaultTier / fork / budget / autoUpgrade)
   * to a policy object in place. Invalid values are ignored.
   * @returns Whether at least one policy field was validly provided.
   */
  const applyPolicyFields = (target, payload) => {
    let provided = false
    if (ASSIGNS.includes(payload.assign)) { target.assign = payload.assign; provided = true }
    if (TIERS.includes(payload.defaultTier)) { target.defaultTier = payload.defaultTier; provided = true }
    if (FORKS.includes(payload.fork)) { target.fork = payload.fork; provided = true }
    if (AUTO_UPGRADES.includes(payload.autoUpgrade)) { target.autoUpgrade = payload.autoUpgrade; provided = true }
    if (Object.prototype.hasOwnProperty.call(payload, 'budget')) {
      const budget = normalizeBudgetInput(payload.budget)
      if (budget !== undefined) { target.budget = budget; provided = true }
    }
    return provided
  }

  // ------------------------------------------------------------------ channel --
  // DSH >= 0.3.0-rc.5 resolves RPC channels only when `webServer` is in scope,
  // so the channel registers inside an inject of both (same pattern as
  // dsh-mnemon). Older hosts without `ctx.inject` keep the plain handle.
  const registerChannel = (connection) => {
    if (connection === undefined || typeof connection.rpc?.handle !== 'function') return () => {}
    const dispose = connection.rpc.handle(CHANNEL, async (method, payload, signal, peer) => {
      if (peer?.principal?.kind !== 'owner') {
        return { ok: false, error: { code: 'subagent-manager/forbidden', message: 'Only the local owner may manage the subagent manager.', details: {} } }
      }
      try {
        switch (method) {
          case 'pool/get': {
            const sessionId = requireSessionId(payload)
            return { ok: true, value: poolView(await effectivePolicy(sessionId)) }
          }
          case 'pool/set': {
            const sessionId = requireSessionId(payload)
            await ready
            const existed = policies.has(sessionId)
            const current = withGlobalTiers(await effectivePolicy(sessionId))
            const hasRoutes = Array.isArray(payload.routes)
            let next = clonePolicy(current)
            const applied = applyPolicyFields(next, payload)
            let settingsChanged = false
            if (!existed && !hasRoutes && !applied) return { ok: true, value: poolView(current) }
            if (hasRoutes) {
              const routes = await validateRoutes(payload.routes)
              if (routes.length === 0 && !applied) {
                if (existed) {
                  policies.delete(sessionId)
                  await persistPolicy(sessionId)
                }
                return { ok: true, value: poolView(await effectivePolicy(sessionId)) }
              }
              // A tier sent alongside a route is global; fold it out of the
              // session record so tiers are never stored per session.
              if (hoistRouteTiers(routes, { override: true })) settingsChanged = true
              next.routes = routes
            }
            if (!hasRoutes && !applied) {
              // Nothing valid was sent: keep the current state untouched.
              return { ok: true, value: poolView(current) }
            }
            next.version = 2
            stripRouteTiers(next.routes)
            policies.set(sessionId, next)
            if (settingsChanged) await persistSettings()
            await persistPolicy(sessionId)
            return { ok: true, value: poolView(withGlobalTiers(next)) }
          }
          case 'catalog': {
            const catalog = await loadCatalog()
            return { ok: true, value: catalog }
          }
          case 'child/select': {
            const childId = requireChildId(payload)
            if (!isRoute(payload)) throw new Error('provider and model are required')
            await loadCatalog()
            const entry = catalogIndex.get(routeKey(payload))
            if (entry === undefined || !entry.routable) throw new Error(`route "${payload.provider}/${payload.model}" is not available`)
            const reasoningEffort = typeof payload.reasoningEffort === 'string' && entry.efforts.includes(payload.reasoningEffort)
              ? payload.reasoningEffort
              : undefined
            const selection = reasoningEffort === undefined
              ? { provider: entry.provider, model: entry.model }
              : { provider: entry.provider, model: entry.model, reasoningEffort }
            const recorded = await ctx.subagents.selectModel(childId, selection, { kind: 'user' }, signal)
            return { ok: true, value: { selected: recorded } }
          }
          case 'child/interrupt': {
            const childId = requireChildId(payload)
            await ctx.subagents.interrupt(childId, { kind: 'user' })
            return { ok: true, value: { interrupted: true } }
          }
          case 'child/prompt': {
            const childId = requireChildId(payload)
            if (typeof payload.content !== 'string' || payload.content === '') throw new Error('content is required')
            const delivery = payload.delivery === 'queue' ? 'queue' : 'steer'
            await ctx.subagents.prompt({
              requestId: newRequestId(),
              childSessionId: childId,
              delivery,
              content: promptText(payload.content),
            }, signal)
            return { ok: true, value: { prompted: true } }
          }
          case 'child/resume': {
            const sessionId = requireSessionId(payload)
            const childId = requireChildId(payload)
            return { ok: true, value: await upgradeAndContinue(sessionId, childId, signal) }
          }
          case 'usage/get': {
            const sessionId = requireSessionId(payload)
            return { ok: true, value: await buildUsage(sessionId, { signal }) }
          }
          case 'price/get': {
            return { ok: true, value: { prices: { ...settings.prices }, currency: settings.currency } }
          }
          case 'price/set': {
            if (typeof payload?.provider !== 'string' || payload.provider === '' || typeof payload?.model !== 'string' || payload.model === '') {
              throw new Error('provider and model are required')
            }
            const key = priceKey(payload.provider, payload.model)
            const price = {}
            for (const field of ['input', 'output', 'cacheRead', 'cacheWrite']) {
              const raw = payload[field]
              if (raw === undefined || raw === null || raw === '') continue
              const n = looseNumber(raw)
              if (n === undefined) throw new Error(`price "${field}" must be a non-negative number`)
              price[field] = n
            }
            const next = { ...settings.prices }
            if (Object.keys(price).length === 0) delete next[key]
            else next[key] = price
            settings.prices = next
            await persistSettings()
            return { ok: true, value: { prices: { ...settings.prices }, currency: settings.currency } }
          }
          case 'settings/get': {
            return { ok: true, value: settingsView() }
          }
          case 'settings/set': {
            await ready
            if (payload === null || typeof payload !== 'object') throw new Error('payload is required')
            let changed = false
            if (typeof payload.currency === 'string' && payload.currency.trim() !== '') {
              settings.currency = payload.currency.trim().slice(0, 8)
              changed = true
            }
            if (Object.prototype.hasOwnProperty.call(payload, 'tiers')) {
              settings.tiers = normalizeTierRecord(payload.tiers)
              changed = true
            }
            if (Array.isArray(payload.presets)) {
              const presets = []
              for (const preset of payload.presets) {
                const normalized = normalizePreset(preset)
                if (normalized !== undefined) presets.push(normalized)
              }
              settings.presets = presets
              changed = true
            }
            if (Object.prototype.hasOwnProperty.call(payload, 'newSession')) {
              if (payload.newSession === null) {
                settings.newSession = null
                changed = true
              } else if (payload.newSession !== null && typeof payload.newSession === 'object') {
                const nextSession = clonePolicy(normalizeStoredPolicy(payload.newSession))
                hoistRouteTiers(nextSession.routes)
                settings.newSession = nextSession
                changed = true
              }
            }
            if (changed) await persistSettings()
            return { ok: true, value: settingsView() }
          }
          case 'team/enable': {
            const sessionId = requireSessionId(payload)
            const agents = getService('agents')
            const agentTeams = getService('agentTeams')
            if (agentTeams === undefined || typeof agentTeams.setEnabled !== 'function') throw new Error('agent teams service is not available')
            const agent = typeof agents?.get === 'function' ? agents.get(sessionId) : undefined
            if (agent === undefined || agent === null) throw new Error(`session ${sessionId} is not available in this host`)
            let root = agent
            try {
              const resolved = ctx.subagents.rootOf?.(agent)
              if (resolved !== undefined && resolved !== null) root = resolved
            } catch { /* keep the agent */ }
            await agentTeams.setEnabled(root, true, signal)
            return { ok: true, value: { enabled: true } }
          }
          default:
            return { ok: false, error: { code: 'subagent-manager/unknown-method', message: `Unknown method "${String(method)}"`, details: {} } }
        }
      } catch (error) {
        const code = typeof error?.code === 'string' && error.code.startsWith('subagent-manager/')
          ? error.code
          : 'subagent-manager/failed'
        return { ok: false, error: { code, message: error instanceof Error ? error.message : String(error), details: {} } }
      }
    })
    return () => { void dispose() }
  }
  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection', 'webServer'], (scope) => { registerChannel(scope?.connection) })
  } else {
    registerChannel(ctx.connection)
  }

  // Prompt context is registered after the store so prompt builds see loaded policies.
  registerPromptContext()
}
