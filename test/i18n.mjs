/**
 * i18n alignment test for client.js.
 *
 * Loads the real client.js through a fake `window.__ModuleLoader__.load`, calls
 * its factory with a stub React, applies it with a fake ctx and captures the
 * messages passed to `ctx.locale.register('subagent-manager', messages)`.
 *
 * Run standalone: node test/i18n.mjs
 * Also picked up by: node --test 'test/**\/*.mjs'
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const NS = 'subagent-manager'
const CLIENT_PATH = fileURLToPath(new URL('../client.js', import.meta.url))

function stubReact() {
  const base = {
    createElement: () => null,
    Fragment: Symbol('Fragment'),
    useCallback: (fn) => fn,
    useEffect: () => {},
    useId: () => ':r0:',
    useMemo: (fn) => fn(),
    useRef: (value) => ({ current: value }),
    useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  }
  return new Proxy(base, {
    get(target, key) {
      if (key in target) return target[key]
      if (key === '__esModule') return true
      if (typeof key !== 'string') return undefined
      return () => null
    },
  })
}

/** Load client.js in a sandbox and return the messages registered on apply(). */
function loadClientMessages() {
  const source = fs.readFileSync(CLIENT_PATH, 'utf8')
  let loaded = null
  const window = {
    __ModuleLoader__: {
      load(definition) { loaded = definition },
    },
  }
  const document = {
    createElement: () => ({ setAttribute() {}, remove() {}, textContent: '' }),
    head: { append() {} },
    getElementById: () => null,
    querySelector: () => null,
  }
  const sandbox = { window, document, console, setTimeout, clearTimeout, URL, Symbol }
  vm.createContext(sandbox)
  vm.runInContext(source, sandbox, { filename: CLIENT_PATH })

  assert.ok(loaded !== null, 'client.js must call window.__ModuleLoader__.load({ id, factory })')
  assert.equal(typeof loaded.factory, 'function', 'loaded definition needs a factory(require)')

  const react = stubReact()
  const requireStub = (request) => {
    if (request === 'react') return react
    throw new Error(`client.js required an unexpected module: ${String(request)}`)
  }
  const exported = loaded.factory(requireStub)
  assert.equal(typeof exported.apply, 'function', 'factory must return { apply, inject }')
  assert.ok(Array.isArray(exported.inject), 'factory must return an inject array')

  const registered = []
  const disposers = []
  const ctx = {
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') {
        disposers.push(dispose)
        return dispose
      }
      return () => {}
    },
    locale: {
      register(ns, messages) {
        registered.push({ ns, messages })
        return () => {}
      },
      bind: () => (key) => String(key),
    },
    slots: {
      inject: () => () => {},
      register: () => () => {},
    },
    get: () => undefined,
    sessions: { get: () => undefined },
    logger: { info() {}, warn() {}, error() {} },
  }
  exported.apply(ctx)
  for (const dispose of disposers.reverse()) {
    try { dispose() } catch { /* best effort */ }
  }

  const entry = registered.find((item) => item.ns === NS)
  assert.ok(
    entry !== undefined,
    `client.js must register messages under "${NS}"; registered: ${registered.map((item) => item.ns).join(', ') || '(none)'}`,
  )
  return { id: loaded.id, messages: entry.messages }
}

const placeholdersOf = (value) => [...new Set([...value.matchAll(/\{(\w+)\}/g)].map((match) => match[1]))].sort()

test('client.js locale messages: zh/en key sets and placeholders are aligned', () => {
  const { messages } = loadClientMessages()
  assert.ok(messages !== null && typeof messages === 'object', 'registered messages must be an object')
  assert.ok(messages.zh !== null && typeof messages.zh === 'object', 'messages.zh must exist')
  assert.ok(messages.en !== null && typeof messages.en === 'object', 'messages.en must exist')

  const zh = messages.zh
  const en = messages.en
  const zhKeys = Object.keys(zh)
  const enKeys = Object.keys(en)
  assert.ok(zhKeys.length > 0, 'messages.zh must not be empty')

  const missingInEn = zhKeys.filter((key) => !Object.prototype.hasOwnProperty.call(en, key))
  const missingInZh = enKeys.filter((key) => !Object.prototype.hasOwnProperty.call(zh, key))
  assert.deepEqual(missingInEn, [], `keys present in zh but missing in en: ${missingInEn.join(', ')}`)
  assert.deepEqual(missingInZh, [], `keys present in en but missing in zh: ${missingInZh.join(', ')}`)

  const problems = []
  for (const key of zhKeys) {
    const zhValue = zh[key]
    const enValue = en[key]
    if (typeof zhValue !== 'string') { problems.push(`${key}: zh value is not a string`); continue }
    if (typeof enValue !== 'string') { problems.push(`${key}: en value is not a string`); continue }
    if (zhValue.trim() === '') problems.push(`${key}: zh value is empty`)
    if (enValue.trim() === '') problems.push(`${key}: en value is empty`)
    const zhPlaceholders = placeholdersOf(zhValue)
    const enPlaceholders = placeholdersOf(enValue)
    if (JSON.stringify(zhPlaceholders) !== JSON.stringify(enPlaceholders)) {
      problems.push(`${key}: placeholders differ — zh {${zhPlaceholders.join(', ')}} vs en {${enPlaceholders.join(', ')}}`)
    }
  }
  assert.deepEqual(problems, [], `i18n mismatches:\n${problems.join('\n')}`)

  console.log(`i18n OK: ${zhKeys.length} keys, zh/en keys aligned, placeholders aligned`)
})
