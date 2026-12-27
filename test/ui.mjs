#!/usr/bin/env node
// Offscreen acceptance for the subagent manager client (contract v2).
// Copies the real client.js into test/harness/, drives index.html through headless
// Chrome with scene params, asserts DOM/RPC facts from #result, and saves screenshots
// to test/harness/shots/. No dependencies beyond a local google-chrome binary.
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const harnessDir = join(here, 'harness')
const shotsDir = join(harnessDir, 'shots')
const profile = join(tmpdir(), 'dshq', 'chrome-profile')
const CHROME = process.env.CHROME || 'google-chrome'
const SIZE = '900x760'
const origin = 'file://' + join(harnessDir, 'index.html')
const sleep = (ms) => new Promise((done) => { setTimeout(done, ms) })

copyFileSync(join(root, 'client.js'), join(harnessDir, 'client.js'))
mkdirSync(shotsDir, { recursive: true })
mkdirSync(join(tmpdir(), 'dshq'), { recursive: true })

let passed = 0
const failures = []
const shots = []
let group = ''

/** Start a named assertion group. */
const group_ = (name) => { group = name }

/** Record one assertion; never throws so a scenario reports all its facts. */
const check = (label, condition, detail) => {
  if (condition) { passed += 1; return }
  failures.push(`${group} :: ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail).slice(0, 600)}`}`)
}

const has = (text, part) => typeof text === 'string' && text.includes(part)
const json = (value) => JSON.stringify(value)
const unescape = (raw) => raw
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
const parseResult = (raw) => {
  const match = raw.match(/<pre id="result">([\s\S]*?)<\/pre>/)
  if (match === null) return { error: 'no #result in DOM' }
  try { return JSON.parse(unescape(match[1])) } catch (failure) { return { error: 'bad #result JSON: ' + String(failure) } }
}

// ---------------------------------------------------------------- chrome runners

/** Normal run: 900x760 viewport, virtual time budget, optional PNG screenshot. */
function run(query, shot) {
  const args = [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', `--window-size=${SIZE}`,
    '--virtual-time-budget=4000', `--user-data-dir=${profile}`, '--dump-dom',
  ]
  if (shot !== undefined) args.push(`--screenshot=${join(shotsDir, shot)}`)
  args.push(`${origin}?${query}`)
  const out = spawnSync(CHROME, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })
  if (shot !== undefined) shots.push(shot)
  const data = parseResult(out.stdout ?? '')
  if (data.error !== undefined) { check('harness result', false, { query, error: data.error }); return null }
  if (data.pageErrors !== undefined && data.pageErrors.length > 0) { check('no page errors', false, { query, pageErrors: data.pageErrors }) }
  return data
}

/** True 360px viewport via CDP device metrics (headless Chrome clamps --window-size to >= 500px). */
async function runNarrow(query, shot) {
  const dir = join(tmpdir(), 'dshq', `cdp-${process.pid}-${Date.now()}`)
  const browser = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=0', `--user-data-dir=${dir}`, 'about:blank',
  ], { stdio: 'ignore' })
  try {
    let port = null
    for (let i = 0; i < 120 && port === null; i += 1) {
      await sleep(100)
      try { port = readFileSync(join(dir, 'DevToolsActivePort'), 'utf8').split('\n')[0] || null } catch { /* wait */ }
    }
    if (port === null) throw new Error('chrome did not open a debugging port')
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    const page = targets.find((item) => item.type === 'page')
    if (page === undefined) throw new Error('no page target')
    const ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((done, reject) => { ws.addEventListener('open', done); ws.addEventListener('error', reject) })
    let seq = 0
    const pending = new Map()
    ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data)
      const done = pending.get(message.id)
      if (done !== undefined) { pending.delete(message.id); done(message) }
    })
    const send = (method, params = {}) => new Promise((done) => {
      seq += 1
      pending.set(seq, done)
      ws.send(JSON.stringify({ id: seq, method, params }))
    })
    await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 760, deviceScaleFactor: 1, mobile: false })
    await send('Page.enable')
    await send('Page.navigate', { url: `${origin}?${query}` })
    let raw = ''
    for (let i = 0; i < 100 && raw === ''; i += 1) {
      await sleep(150)
      const reply = await send('Runtime.evaluate', { expression: 'document.getElementById("result").textContent', returnByValue: true })
      raw = reply.result?.result?.value ?? ''
    }
    if (raw === '') throw new Error('no #result after navigation')
    if (shot !== undefined) {
      const image = await send('Page.captureScreenshot', { format: 'png' })
      writeFileSync(join(shotsDir, shot), Buffer.from(image.result.data, 'base64'))
      shots.push(shot)
    }
    ws.close()
    const data = JSON.parse(raw)
    if (data.error !== undefined) { check('harness result', false, { query, error: data.error }); return null }
    if (data.pageErrors !== undefined && data.pageErrors.length > 0) { check('no page errors', false, { query, pageErrors: data.pageErrors }) }
    return data
  } finally {
    browser.kill('SIGKILL')
  }
}

// ---------------------------------------------------------------- shared assertions

/** Panel geometry: width, no inner/page overflow, no overlapping controls. */
function layout(name, data, expectWidth = 420, expectTabs = true) {
  check('panel open', data.panelOpen === true)
  if (data.panelOpen !== true) return
  check('panel width', data.panel.rect.w === expectWidth, data.panel.rect)
  check('panel inside viewport', data.panel.rect.x >= 0 && data.panel.rect.x + data.panel.rect.w <= data.viewport.w, { rect: data.panel.rect, viewport: data.viewport })
  check('no horizontal scroll in panel', data.panel.hScroll === false && data.panel.scrollWidth <= data.panel.clientWidth, data.panel)
  check('no element overflows panel', data.panel.overflowing.length === 0, data.panel.overflowing)
  check('no overlapping controls', data.overlaps.length === 0, data.overlaps)
  check('no page horizontal scroll', data.bodyHScroll === false)
  check('one tab panel at a time', data.tabPanelCount === (expectTabs ? 1 : 0), data.tabPanelCount)
  check('no page errors', data.pageErrors.length === 0, data.pageErrors)
}

/** Full pool policy payload as pool/set must always carry it. */
function policyPayload(name, payload) {
  check('pool/set payload exists', payload !== null && typeof payload === 'object')
  if (payload === null || typeof payload !== 'object') return
  for (const key of ['sessionId', 'routes', 'assign', 'defaultTier', 'fork', 'budget', 'autoUpgrade']) {
    check(`pool/set carries ${key}`, Object.prototype.hasOwnProperty.call(payload, key), Object.keys(payload))
  }
  check('pool/set sessionId', payload.sessionId === 'sess-root-1', payload.sessionId)
}

// ================================================================ scenarios

console.log('== pool tab (default, zh, light)')
{
  group_('pool-default')
  const data = run('tab=pool', '01-pool-default.png')
  if (data !== null) {
    layout('pool', data)
    check('three tabs', json(data.tabs.map((tab) => tab.tab)) === '["pool","children","usage"]', data.tabs)
    check('pool tab selected', data.activeTab === 'pool' && data.tabPanel === 'pool', { active: data.activeTab, panel: data.tabPanel })
    check('clear button sits in pool tab', data.header.clearInHeader === true && data.header.clearDisabled === false)
    check('defaultTier select', data.policy.defaultTier === 'light', data.policy)
    check('assign tier-first', data.policy.assignActive === 'tier-first', data.policy)
    check('fork inherit', data.policy.forkActive === 'inherit', data.policy)
    check('two checked rows', data.selectedCount === 2 && data.rows.length === 3, data.rows.map((row) => [row.name, row.checked]))
    const [first, second, third] = data.rows
    check('checked row shows tier + effort', first.checked === true && first.hasTier === true && first.hasEffort === true, first)
    check('checked untiered row defaults to empty tier', first.tier === '' && first.effort === 'max', first)
    check('unchecked row has no selects', second.checked === false && second.hasTier === false && second.hasEffort === false, second)
    check('second checked row keeps medium tier', third.checked === true && third.tier === 'medium' && third.effort === 'high', third)
    check('tier-first empty-tier hint', data.hints.some((hint) => has(hint.text, '没有模型在轻量档，未命名任务将在全部已选模型间轮流')), data.hints)
    check('trigger value with default tier', data.trigger.value === '轻量 · 2 个模型', data.trigger)
    check('trigger marks pool active', data.trigger.dataPool === 'true' && data.trigger.expanded === 'true', data.trigger)
    check('no banners without budget', data.banners.length === 0, data.banners)
    check('no bare errors', data.errors.length === 0, data.errors)
  }
}

console.log('== check a new model (defaults to no tier, saved payload)')
{
  group_('pool-check')
  const data = run('tab=pool&act=check', '02-pool-check.png')
  if (data !== null) {
    layout('pool', data)
    policyPayload('check', data.lastPoolSet)
    const payload = data.lastPoolSet ?? {}
    const added = (payload.routes ?? []).find((route) => route.model === 'glm-4.7')
    check('new route added', added !== undefined, payload.routes)
    check('new route has no tier key', added !== undefined && !Object.prototype.hasOwnProperty.call(added, 'tier'), added)
    check('new route keeps default effort', added?.reasoningEffort === 'high', added)
    check('existing route keeps medium tier', data.tiers['deepseek::deepseek-v4'] === 'medium' && (payload.routes ?? []).every((route) => !Object.prototype.hasOwnProperty.call(route, 'tier')), { tiers: data.tiers, routes: payload.routes })
    check('three rows checked', data.selectedCount === 3 && data.rows.filter((row) => row.checked).every((row) => row.hasTier && row.hasEffort), data.rows)
    check('trigger shows 3 models', data.trigger.value === '轻量 · 3 个模型', data.trigger.value)
    check('tier-first empty-tier hint persists', data.hints.some((hint) => has(hint.text, '没有模型在轻量档')), data.hints)
  }
}

console.log('== tier select adds tier + hint switches')
{
  group_('pool-tier')
  const data = run('tab=pool&act=tier~light', '03-pool-tier-light.png')
  if (data !== null) {
    layout('pool', data)
    check('tier saved in global settings', data.lastSettingsSet?.tiers?.['zcode::glm-5.4'] === 'light' && data.lastPoolSet === null, data.lastSettingsSet)
    check('other tiers preserved', data.tiers['deepseek::deepseek-v4'] === 'medium', data.tiers)
    check('tier-first hint names tier', data.hints.some((hint) => has(hint.text, '未点名的任务使用轻量档的 1 个模型。')), data.hints)
    check('rows reflect light tier', data.rows[0].tier === 'light', data.rows[0])
  }
}

console.log('== policy switches (round-robin, fork pool, defaultTier, autoUpgrade)')
{
  group_('pool-policy')
  const data = run('act=assign~round-robin;fork~pool;defaultTier~medium;tab~children;autoUpgrade~resume', '09-children-after-policy.png')
  if (data !== null) {
    layout('children', data)
    policyPayload('policy', data.lastPoolSet)
    check('assign saved', data.lastPoolSet?.assign === 'round-robin', data.lastPoolSet?.assign)
    check('fork saved', data.lastPoolSet?.fork === 'pool', data.lastPoolSet?.fork)
    check('defaultTier saved', data.lastPoolSet?.defaultTier === 'medium', data.lastPoolSet?.defaultTier)
    check('autoUpgrade saved', data.lastPoolSet?.autoUpgrade === 'resume', data.lastPoolSet?.autoUpgrade)
    check('trigger drops tier when round-robin', data.trigger.value === '2 个模型', data.trigger.value)
    check('autoUpgrade resume active', data.policy.hasAutoUpgrade === true && data.policy.autoUpgradeActive === 'resume', data.policy)
    check('autoUpgrade resume hint', data.hints.some((hint) => has(hint.text, '已开启：子智能体在 max-tokens 结束时自动升一档并继续。')), data.hints)
  }
}

console.log('== clear model pool')
{
  group_('pool-clear')
  const data = run('tab=pool&act=assign~tier-first;clear', '27-pool-cleared.png')
  if (data !== null) {
    layout('pool', data)
    policyPayload('clear', data.lastPoolSet)
    check('clear sends empty routes', json(data.lastPoolSet?.routes) === '[]', data.lastPoolSet?.routes)
    check('clear keeps policy fields', data.lastPoolSet?.assign === 'tier-first' && data.lastPoolSet?.fork === 'inherit', data.lastPoolSet)
    check('all rows unchecked', data.selectedCount === 0, data.rows)
    check('hint falls back to inherit main model', data.hints.some((hint) => has(hint.text, '尚未勾选：子智能体沿用主智能体的模型。')), data.hints)
    check('trigger shows default', data.trigger.value === '默认' && data.trigger.dataPool === 'false', data.trigger)
  }
}

console.log('== tab switching through clicks')
{
  group_('tabs')
  const data = run('tab=pool&act=tab~children;tab~usage;tab~pool')
  if (data !== null) {
    layout('pool', data)
    check('ends on pool tab', data.activeTab === 'pool' && data.tabPanel === 'pool', data.activeTab)
    check('pool fetched once', data.counts.poolGet === 1, data.counts)
  }
}

console.log('== usage tab (totals, rows, prices)')
{
  group_('usage-default')
  const data = run('tab=usage', '05-usage-default.png')
  if (data !== null) {
    layout('usage', data)
    const totals = data.usageTotals.map((cell) => `${cell.label}=${cell.value}`)
    check('totals show tokens/cost/cache', json(totals) === json(['tokens=19,000', '费用=¥6.42', '缓存命中=29%']), totals)
    check('one usage row per child', data.usageRows.length === 2 && data.usageRows[0].id === 'c1' && data.usageRows[1].id === 'c2', data.usageRows.map((row) => row.id))
    check('usage row shows model/tier/tokens/cost/time', data.usageRows[0].meta.join('|').includes('模型GLM-5.4 · ZCode') && data.usageRows[0].meta.join('|').includes('档位轻量') && data.usageRows[0].meta.join('|').includes('tokens15,400') && data.usageRows[0].meta.join('|').includes('费用¥6.42') && data.usageRows[0].meta.join('|').includes('耗时1m5s'), data.usageRows[0].meta)
    check('unpriced child shows em dash cost', data.usageRows[1].meta.join('|').includes('费用—'), data.usageRows[1].meta)
    check('usage row shows stopReason badge', data.usageRows[1].badge === '超 token 上限', data.usageRows[1])
    check('usage row shows activity', data.usageRows[0].status === '运行中' && data.usageRows[1].status === '空闲', data.usageRows.map((row) => row.status))
    check('missing price note', has(data.panelText, '缺少单价：费用显示为 —，请在下方填写单价。'), data.panelText.slice(0, 400))
    const priceMap = Object.fromEntries(data.prices.map((row) => [row.key, row.values]))
    check('price rows cover children models', json(Object.keys(priceMap).sort()) === json(['deepseek::deepseek-v4', 'zcode::glm-4.7', 'zcode::glm-5.4']), Object.keys(priceMap))
    check('price fields order', json(data.prices[0].fields) === json(['input', 'output', 'cacheRead', 'cacheWrite']), data.prices[0].fields)
    check('price values loaded', priceMap['zcode::glm-5.4'].input === '2' && priceMap['zcode::glm-5.4'].output === '8' && priceMap['zcode::glm-5.4'].cacheRead === '0.5' && priceMap['zcode::glm-5.4'].cacheWrite === '0', priceMap['zcode::glm-5.4'])
    check('unpriced model has empty inputs', priceMap['deepseek::deepseek-v4'].input === '' && priceMap['deepseek::deepseek-v4'].cacheWrite === '', priceMap['deepseek::deepseek-v4'])
    check('currency loaded', data.currency === '¥', data.currency)
    check('budget defaults to off', data.budget.hasBudgetMode === true && data.budget.mode === 'off' && data.budget.tokens === '' && data.budget.money === '', data.budget)
  }
}

console.log('== price + currency save')
{
  group_('usage-price')
  const data = run('tab=usage&act=price~deepseek::deepseek-v4~input~1.5;price~deepseek::deepseek-v4~output~8;currency~$', '07-usage-prices-filled.png')
  if (data !== null) {
    layout('usage', data)
    check('price/set payload', json(data.lastPriceSet) === json({ provider: 'deepseek', model: 'deepseek-v4', input: 1.5, output: 8, cacheRead: null, cacheWrite: null }), data.lastPriceSet)
    const row = data.prices.find((item) => item.key === 'deepseek::deepseek-v4')
    check('price input updated', row?.values.input === '1.5' && row?.values.output === '8', row)
    check('currency saved', data.lastSettingsSet?.currency === '$' && data.currency === '$', { saved: data.lastSettingsSet, shown: data.currency })
    check('missing price note clears once priced', !has(data.panelText, '缺少单价'), data.panelText.slice(0, 300))
  }
}

console.log('== budget banner (warn)')
{
  group_('budget-warn')
  const data = run('budget=warn&tab=usage', '06-usage-budget-warn.png')
  if (data !== null) {
    layout('usage', data)
    check('one warn banner', data.banners.length === 1 && data.banners[0].tone === 'warn', data.banners)
    check('warn banner names both limits', has(data.banners[0]?.text, '预算提醒') && has(data.banners[0]?.text, 'tokens 19,000 / 10,000') && has(data.banners[0]?.text, '费用 ¥6.42 / ¥5.00'), data.banners)
    check('budget controls loaded', data.budget.mode === 'warn' && data.budget.tokens === '10000' && data.budget.money === '5', data.budget)
  }
}

console.log('== budget edit + block mode')
{
  group_('budget-edit')
  const data = run('tab=usage&act=budgetTokens~50000;budgetMoney~20;budgetMode~block', '08-usage-budget-block.png')
  if (data !== null) {
    layout('usage', data)
    policyPayload('budget', data.lastPoolSet)
    check('budget saved to pool/set', json(data.lastPoolSet?.budget) === json({ mode: 'block', tokens: 50000, money: 20 }), data.lastPoolSet?.budget)
    check('block banner shown', data.banners.length === 1 && data.banners[0].tone === 'error' && has(data.banners[0]?.text, '预算阻止已开启') && has(data.banners[0]?.text, 'tokens 19,000 / 50,000'), data.banners)
    check('controls keep values', data.budget.mode === 'block' && data.budget.tokens === '50000' && data.budget.money === '20', data.budget)
  }
}

console.log('== budget block without limits')
{
  group_('budget-block-nolimit')
  const data = run('budget=blockNoLimit&tab=usage', '28-usage-budget-block-nolimit.png')
  if (data !== null) {
    layout('usage', data)
    check('block banner without limits', data.banners.length === 1 && data.banners[0].tone === 'error' && has(data.banners[0]?.text, '超限后新建子智能体将被拒绝'), data.banners)
  }
}

console.log('== budget under limit -> no banner')
{
  group_('budget-under')
  const data = run('budget=under&tab=usage')
  if (data !== null) {
    layout('usage', data)
    check('no banner under budget', data.banners.length === 0, data.banners)
    check('budget controls loaded', data.budget.mode === 'warn' && data.budget.tokens === '1000000' && data.budget.money === '500', data.budget)
  }
}

console.log('== children tab (rows, meta, actions)')
{
  group_('children-default')
  const data = run('tab=children', '10-children-default.png')
  if (data !== null) {
    layout('children', data)
    check('two child rows', data.children.length === 2 && data.children[0].id === 'c1' && data.children[1].id === 'c2', data.children.map((row) => row.id))
    const [running, idle] = data.children
    check('running row: open + interrupt only', running.hasOpen && running.hasInterrupt && !running.hasResume && running.actions.length === 2, running.actions)
    check('running row meta complete', running.meta.join('|') === '模型GLM-5.4 · ZCode|档位轻量|tokens15,400|费用¥6.42|耗时1m5s', running.meta)
    check('running row model/effort selects', running.modelSelect === 'zcode::glm-5.4' && running.effortSelect === 'max', running)
    check('idle max-tokens row: open + resume only', idle.hasOpen && idle.hasResume && !idle.hasInterrupt && idle.actions.length === 2, idle.actions)
    check('idle row stop badge', idle.badge === '超 token 上限', idle.badge)
    check('idle row cost em dash', idle.meta.join('|').includes('费用—'), idle.meta)
    check('prompt input per row', running.promptInput === true && idle.promptInput === true)
    check('autoUpgrade off active', data.policy.label === '自动升档' && data.policy.autoUpgradeActive === 'off', data.policy)
    check('autoUpgrade off hint', data.hints.some((hint) => has(hint.text, '开启后，子智能体会在 max-tokens 结束时自动升一档并继续。')), data.hints)
  }
}

console.log('== children interactions (select, prompt, interrupt, resume, open, autoUpgrade)')
{
  group_('children-actions')
  const data = run('tab=children&act=childModel~c1~zcode::glm-4.7;childEffort~c1~low;childPrompt~c1~请聚焦接口测试;childInterrupt~c1;childResume~c2;autoUpgrade~resume;childOpen~c2', '11-children-actions.png')
  if (data !== null) {
    layout('children', data)
    check('child/select payload', json(data.lastChildSelect) === json({ childId: 'c1', provider: 'zcode', model: 'glm-4.7', reasoningEffort: 'low' }), data.lastChildSelect)
    check('child/prompt payload (steer)', json(data.lastPrompt) === json({ childId: 'c1', content: '请聚焦接口测试', delivery: 'steer' }), data.lastPrompt)
    check('child/interrupt payload', json(data.lastInterrupt) === json({ childId: 'c1' }), data.lastInterrupt)
    check('child/resume payload', json(data.lastResume) === json({ sessionId: 'sess-root-1', childId: 'c2' }), data.lastResume)
    check('openSession called with child id', data.openedSessions.some((item) => item.sessionId === 'c2'), data.openedSessions)
    policyPayload('autoUpgrade', data.lastPoolSet)
    check('autoUpgrade saved resume', data.lastPoolSet?.autoUpgrade === 'resume', data.lastPoolSet?.autoUpgrade)
    const [c1, c2] = data.children
    check('c1 settled after interrupt', c1.status === '空闲' && c1.badge === '已中止' && c1.isRunning === 'false', c1)
    check('c1 actions swap to resume', c1.hasResume === true && c1.hasInterrupt === false, c1.actions)
    check('c1 notice after interrupt', c1.notice === '已中断', c1.notice)
    check('c1 model switched', c1.meta.join('|').includes('模型GLM-4.7 · ZCode') && c1.modelSelect === 'zcode::glm-4.7', c1)
    check('c1 prompt cleared', c1.promptValue === '', c1.promptValue)
    check('c2 resumed at heavy tier', c2.meta.join('|').includes('档位重度') && c2.notice === '已升档继续 · 重度', c2)
    check('c2 back to running', c2.status === '运行中' && c2.hasInterrupt === true && c2.hasResume === false, c2)
    check('autoUpgrade resume hint', data.hints.some((hint) => has(hint.text, '已开启')), data.hints)
  }
}

console.log('== preset builtins')
{
  group_('preset-builtin')
  const data = run('tab=pool&act=presetBuiltin~medium', '04-pool-preset-medium.png')
  if (data !== null) {
    layout('pool', data)
    policyPayload('builtin', data.lastPoolSet)
    check('three built-in presets', json(data.presets.builtins.map((item) => item.tier)) === json(['light', 'medium', 'heavy']), data.presets.builtins)
    check('builtin labels', data.presets.builtins[0].text === '省钱（轻量）' && data.presets.builtins[1].text === '均衡（中）' && data.presets.builtins[2].text === '质量（重度）', data.presets.builtins)
    check('builtin sets tier-first + defaultTier', data.lastPoolSet?.assign === 'tier-first' && data.lastPoolSet?.defaultTier === 'medium', data.lastPoolSet)
    check('builtin checks the tier models', json(data.lastPoolSet?.routes) === json([{ provider: 'deepseek', model: 'deepseek-v4', reasoningEffort: 'high' }]), data.lastPoolSet)
    check('medium row checked after builtin', data.rows.find((row) => row.name.includes('DeepSeek-V4'))?.checked === true && data.selectedCount === 1, data.rows)
    check('trigger reflects medium', data.trigger.value === '均衡 · 1 个模型', data.trigger.value)
  }
}

console.log('== builtin tier button on a fresh pool')
{
  group_('preset-builtin-check')
  const data = run('tab=pool&act=clear;presetBuiltin~medium', '04b-pool-preset-medium-check.png')
  if (data !== null) {
    layout('pool', data)
    policyPayload('builtin-check', data.lastPoolSet)
    check('cleared pool gets tier models checked', json(data.lastPoolSet?.routes) === json([{ provider: 'deepseek', model: 'deepseek-v4', reasoningEffort: 'high' }]), data.lastPoolSet)
    check('tier models are checked in rows', data.selectedCount === 1 && data.rows.find((row) => row.name.includes('DeepSeek-V4'))?.checked === true, data.rows)
    check('tier-first policy set', data.lastPoolSet?.assign === 'tier-first' && data.lastPoolSet?.defaultTier === 'medium', data.lastPoolSet)
  }
}

console.log('== saved preset quick buttons')
{
  group_('preset-quick')
  const data = run('scene=long&tab=pool&act=presetQuick~p-quality', '04c-pool-preset-quick.png')
  if (data !== null) {
    layout('pool', data)
    policyPayload('preset-quick', data.lastPoolSet)
    check('saved presets shown as quick buttons', data.presets.quicks.some((item) => item.id === 'p-saving' && item.text === '省钱方案') && data.presets.quicks.some((item) => item.id === 'p-quality'), data.presets.quicks)
    check('quick preset checks its models', json(data.lastPoolSet?.routes) === json([{ provider: 'deepseek', model: 'deepseek-v4', reasoningEffort: 'high' }]), data.lastPoolSet)
    check('quick preset applies all policy fields', data.lastPoolSet?.assign === 'round-robin' && data.lastPoolSet?.defaultTier === 'heavy' && data.lastPoolSet?.fork === 'pool' && data.lastPoolSet?.autoUpgrade === 'resume' && data.lastPoolSet?.budget?.tokens === 500000, data.lastPoolSet)
    check('quick preset marks the preset selected', data.presets.selected === 'p-quality', data.presets)
    check('quick preset rows checked', data.selectedCount === 1 && data.rows.find((row) => row.name.includes('DeepSeek-V4'))?.checked === true, data.rows)
  }
}

console.log('== preset save + apply')
{
  group_('preset-save-apply')
  const data = run('tab=pool&act=presetName~我的方案;presetSave;presetSelect~p-saving;presetApply', '12-pool-preset-save-apply.png')
  if (data !== null) {
    layout('pool', data)
    const saved = data.lastSettingsSet?.presets?.find((item) => item.name === '我的方案')
    check('settings/set saves named preset', saved !== undefined, data.lastSettingsSet)
    check('preset config keeps policy fields', saved !== undefined && saved.config?.assign === 'tier-first' && saved.config?.defaultTier === 'light' && saved.config?.routes?.length === 2 && !Object.prototype.hasOwnProperty.call(saved.config, 'version'), saved?.config)
    check('preset routes carry no tier', json(saved?.config?.routes) === json([{ provider: 'zcode', model: 'glm-5.4', reasoningEffort: 'max' }, { provider: 'deepseek', model: 'deepseek-v4', reasoningEffort: 'high' }]), saved?.config?.routes)
    check('existing presets kept', (data.lastSettingsSet?.presets ?? []).some((item) => item.id === 'p-saving'), data.lastSettingsSet?.presets)
    policyPayload('apply', data.lastPoolSet)
    check('apply writes preset policy', json(data.lastPoolSet?.routes) === json([{ provider: 'zcode', model: 'glm-4.7', reasoningEffort: 'low' }]) && data.lastPoolSet?.defaultTier === 'light', data.lastPoolSet)
    check('trigger shows single model', data.trigger.value === '轻量 · 1 个模型', data.trigger.value)
    check('preset select shows saved presets', data.presets.options.some((option) => option.text === '省钱方案'), data.presets.options)
  }
}

console.log('== preset default + clear default')
{
  group_('preset-default')
  const data = run('default=1&tab=pool&act=presetSelect~p-saving;presetDefault', '13-pool-preset-default.png')
  if (data !== null) {
    layout('pool', data)
    check('clear-default button shown when default set', data.presets.hasClearDefault === true, data.presets)
    check('settings/set newSession payload', json(data.lastSettingsSet?.newSession) === json({ routes: [{ provider: 'zcode', model: 'glm-4.7', reasoningEffort: 'low' }], assign: 'tier-first', defaultTier: 'light', fork: 'inherit', budget: null, autoUpgrade: 'off' }), data.lastSettingsSet)
    check('default state reflected on clear button', data.presets.hasClearDefault === true, data.presets)
  }
  const cleared = run('default=1&tab=pool&act=presetClearDefault')
  if (cleared !== null) {
    layout('pool', cleared)
    check('clear default writes null', cleared.lastSettingsSet !== null && cleared.lastSettingsSet.newSession === null, cleared.lastSettingsSet)
    check('clear-default button hidden afterwards', cleared.presets.hasClearDefault === false, cleared.presets)
  }
}

console.log('== preset delete')
{
  group_('preset-delete')
  const idle = run('scene=long&tab=pool', '15-pool-preset-delete-idle.png')
  if (idle !== null) {
    layout('pool', idle)
    check('delete button always rendered', idle.presets.hasDelete === true, idle.presets)
    check('delete disabled without selection', idle.presets.deleteDisabled === true, idle.presets)
  }
  const picked = run('scene=long&tab=pool&act=presetSelect~p-saving', '16-pool-preset-delete-ready.png')
  if (picked !== null) {
    layout('pool', picked)
    check('delete enabled with selection', picked.presets.deleteDisabled === false, picked.presets)
  }
  const data = run('scene=long&tab=pool&act=presetSelect~p-saving;presetDelete', '17-pool-preset-delete.png')
  if (data !== null) {
    layout('pool', data)
    const remaining = data.lastSettingsSet?.presets ?? []
    check('settings/set drops the deleted preset', remaining.every((item) => item.id !== 'p-saving'), data.lastSettingsSet)
    check('settings/set keeps other presets', remaining.length === 1, data.lastSettingsSet)
    check('selection cleared after delete', data.presets.selected === '', data.presets)
    check('delete notice shown', data.notes.includes('方案已删除'), data.notes)
  }
}

console.log('== team off -> one-click enable')
{
  group_('team-enable')
  const data = run('team=off', '14-team-enable.png')
  if (data !== null) {
    layout('pool', data)
    check('trigger click calls team/enable', json(data.lastTeamEnable) === json({ sessionId: 'sess-root-1' }), data.lastTeamEnable)
    check('trigger marks team on', data.trigger.dataTeam === 'on' && data.trigger.dataError === 'false', data.trigger)
    check('pool loaded after enable', data.rows.length === 3 && data.trigger.value === '轻量 · 2 个模型', data.trigger.value)
    check('no fallback button when team on', data.enable.panelButton === false)
  }
  group_('team-enable-fail')
  const failed = run('team=off&teamfail=1&act=enableTeamButton', '15-team-enable-failed.png')
  if (failed !== null) {
    layout('pool', failed, 420, false)
    check('tabs hidden while team is off', failed.tabs.length === 0, failed.tabs)
    check('enable pane shown', failed.enable.panelButton === true && failed.enable.box === true, failed.enable)
    check('trigger shows error state', failed.trigger.dataError === 'true' && has(failed.trigger.title, '开启团队失败'), failed.trigger)
    check('panel shows enable error', failed.errors.some((line) => has(line, '开启团队失败：team enable failed (mock)')), failed.errors)
    check('fallback enable button present', failed.enable.panelButton === true && failed.enable.panelButtonDisabled === false, failed.enable)
    check('team/enable retried', failed.lastTeamEnable !== null && failed.lastTeamEnable.sessionId === 'sess-root-1', failed.lastTeamEnable)
  }
}

console.log('== addressed / listed sessions hide the trigger')
{
  for (const query of ['addressed=1', 'listed=1']) {
    group_(query)
    const data = run(query)
    if (data !== null) {
      check('trigger hidden', data.trigger === null && data.panelOpen === false, data.trigger)
      check('no page errors', data.pageErrors.length === 0, data.pageErrors)
    }
  }
}

console.log('== empty scenes')
{
  group_('empty-pool')
  const pool = run('scene=empty&tab=pool', '16-pool-empty.png')
  if (pool !== null) {
    layout('pool', pool)
    check('empty hint inherits main model', pool.hints.some((hint) => has(hint.text, '尚未勾选：子智能体沿用主智能体的模型。')), pool.hints)
    check('empty trigger default', pool.trigger.value === '默认' && pool.trigger.dataPool === 'false', pool.trigger)
    check('clear disabled on empty pool', pool.header.clearDisabled === true, pool.header)
    check('no saved presets disables select', pool.presets.options.length === 1 && pool.presets.disabled === true, pool.presets)
  }
  const nope = run('scene=empty&catalog=empty&tab=pool', '17-pool-empty-catalog.png')
  if (nope !== null) {
    layout('pool', nope)
    check('empty catalog note', nope.emptyTexts.some((line) => has(line, '没有可选的模型。')), nope.emptyTexts)
    check('no rows on empty catalog', nope.rows.length === 0, nope.rows.length)
  }
  group_('empty-children')
  const kids = run('scene=empty&tab=children', '18-children-empty.png')
  if (kids !== null) {
    layout('children', kids)
    check('empty children note', kids.emptyTexts.some((line) => has(line, '当前会话还没有子智能体。')), kids.emptyTexts)
    check('empty children has no rows', kids.children.length === 0)
  }
  group_('empty-usage')
  const usage = run('scene=empty&tab=usage', '19-usage-empty.png')
  if (usage !== null) {
    layout('usage', usage)
    check('empty totals', json(usage.usageTotals.map((cell) => `${cell.label}=${cell.value}`)) === json(['tokens=0', '费用=¥0.00', '缓存命中=—']), usage.usageTotals)
    check('empty usage notes', usage.emptyTexts.some((line) => has(line, '还没有子智能体的用量记录。')) && usage.emptyTexts.some((line) => has(line, '还没有可定价的模型。')), usage.emptyTexts)
  }
}

console.log('== long scenes (900px)')
{
  group_('long-pool')
  const pool = run('scene=long&tab=pool', '20-pool-long.png')
  if (pool !== null) {
    layout('pool', pool)
    check('long catalog lists 12 rows', pool.rows.length === 12, pool.rows.length)
    check('long pool scrolls', pool.panel.scrolls === true, pool.panel)
    check('saved presets selectable', pool.presets.options.length === 3 && pool.presets.disabled === false, pool.presets.options)
  }
  group_('long-children')
  const kids = run('scene=long&tab=children', '21-children-long.png')
  if (kids !== null) {
    layout('children', kids)
    check('three child rows', kids.children.length === 3 && kids.children[2].id === 'c3', kids.children.map((row) => row.id))
    check('long name kept', kids.children[2].name === 'integration-test-runner-with-a-very-long-name', kids.children[2].name)
    check('long children scroll', kids.panel.scrolls === true, kids.panel)
  }
  group_('long-usage')
  const usage = run('scene=long&tab=usage', '22-usage-long.png')
  if (usage !== null) {
    layout('usage', usage)
    check('long totals', json(usage.usageTotals.map((cell) => `${cell.label}=${cell.value}`)) === json(['tokens=107,000', '费用=¥7.67', '缓存命中=16%']), usage.usageTotals)
    check('long usage rows', usage.usageRows.length === 3, usage.usageRows.length)
    check('long price rows', usage.prices.length === 4, usage.prices.length)
    check('long usage scroll', usage.panel.scrolls === true, usage.panel)
  }
}

console.log('== English locale')
{
  group_('lang-en')
  const pool = run('lang=en&tab=pool', '30-pool-en.png')
  if (pool !== null) {
    layout('pool', pool)
    check('en tabs', json(pool.tabs.map((tab) => tab.text)) === json(['Model pool', 'Subagents', 'Usage']), pool.tabs)
    check('en trigger', pool.trigger.value === 'Light · 2 models', pool.trigger.value)
    check('en empty-tier hint', pool.hints.some((hint) => has(hint.text, 'No model is in the Light tier')), pool.hints)
    check('en clear', pool.header.clearInHeader === true)
  }
  const kids = run('lang=en&tab=children', '31-children-en.png')
  if (kids !== null) {
    layout('children', kids)
    const [running, idle] = kids.children
    check('en row meta', running.meta.join('|') === 'modelGLM-5.4 · ZCode|tierLight|tokens15,400|cost¥6.42|time1m5s', running.meta)
    check('en actions', running.actions.map((action) => action.text).join('|') === 'Open|Interrupt' && idle.actions.map((action) => action.text).join('|') === 'Open|Upgrade & continue', [running.actions, idle.actions])
    check('en badge', idle.badge === 'max tokens', idle.badge)
    check('en autoUpgrade', kids.policy.label === 'Auto-upgrade' && kids.policy.autoUpgradeActive === 'off', kids.policy)
  }
  const usage = run('lang=en&tab=usage', '32-usage-en.png')
  if (usage !== null) {
    layout('usage', usage)
    check('en totals', json(usage.usageTotals.map((cell) => `${cell.label}=${cell.value}`)) === json(['tokens=19,000', 'cost=¥6.42', 'cache hit=29%']), usage.usageTotals)
    check('en unpriced note', has(usage.panelText, 'Prices are missing: costs show as —. Fill in the prices below.'), usage.panelText.slice(0, 300))
    check('en budget labels', usage.budget.hasBudgetMode === true && usage.budget.mode === 'off', usage.budget)
  }
}

console.log('== sidebar & global settings')
{
  group_('settings-page')
  const page = run('surface=settings', '50-settings-zh.png')
  if (page !== null) {
    const g = page.global
    check('all four slots registered', json(page.slotNames) === json(['conversation.input.right', 'main', 'settings.section', 'sidebar.panellist']), page.slotNames)
    check('sidebar entry registered', page.sidebar.registered === true && page.sidebar.mainRegistered === true && page.sidebar.label === '子智能体', page.sidebar)
    check('settings section registered', page.settings.registered === true && page.settings.label === '子智能体', page.settings)
    check('global page rendered', g !== null && g.sections.join(',') === 'tiers,default,presets,pricing', g?.sections)
    check('embedded title', g.title === '子智能体全局设置', g.title)
    check('all catalog models listed', g.modelCount === 3 && g.groups.length === 2 && g.groups[0].count === 2 && g.groups[1].count === 1, g.groups)
    check('tiers loaded from settings', g.tiers['zcode::glm-5.4'] === '' && g.tiers['deepseek::deepseek-v4'] === 'medium' && g.tierDisabled === false, g.tiers)
    check('tier templates reflect global tiers', json(g.templates.map((item) => [item.tier, item.disabled])) === json([['light', true], ['medium', false], ['heavy', true]]), g.templates)
    check('no default yet', g.hasDefault === 'false' && g.hasClearDefault === false && has(g.defaultSummary, '尚未设置新会话默认策略'), { hasDefault: g.hasDefault, summary: g.defaultSummary })
    check('presets loaded', g.presets.quicks.length === 1 && g.presets.quicks[0].text === '省钱方案' && g.presets.options.length === 2, g.presets)
    check('preset delete disabled without choice', g.presets.deleteDisabled === true && g.presets.defaultDisabled === true && g.presets.saveDisabled === true, g.presets)
    check('currency and price rows', g.currency === '¥' && g.prices.length === 3 && g.prices.every((row) => row.fields.length === 4), g.prices)
    check('price values shown', g.prices[0].values.input === '2' && g.prices[1].values.output === '2' && g.prices[2].values.input === '', g.prices)
    check('global page no overflow', g.hScroll === false && g.bodyHScroll === false && g.overlaps.length === 0, { hScroll: g.hScroll, bodyHScroll: g.bodyHScroll, overlaps: g.overlaps })
    check('global page no errors', g.errors.length === 0 && g.notices.length === 0 && page.pageErrors.length === 0, { errors: g.errors, pageErrors: page.pageErrors })
    check('settings page loads three endpoints', json(g.calls) === json(['catalog', 'price/get', 'settings/get']), g.calls)
  }

  group_('sidebar-global-flow')
  const flow = run('surface=sidebar&act=' + encodeURIComponent('gTier~zcode::glm-5.4~light;wait~250;gTemplate~light;wait~250;gPresetName~我的方案;gPresetSave;wait~250;gCurrency~$;wait~200;gPrice~zcode::glm-5.4~input~3;wait~250'), '51-sidebar-global-flow.png')
  if (flow !== null) {
    const g = flow.global
    check('sidebar surface rendered main', g !== null && g.title === '子智能体管理器' && g.sections.length === 4, g?.title)
    check('sidebar shell entry visible', flow.sidebar.itemPresent === true && flow.sidebar.hasIcon === true && flow.sidebar.itemLabel === '子智能体', flow.sidebar)
    check('tier change persisted', g.tiers['zcode::glm-5.4'] === 'light' && g.state.tiers['zcode::glm-5.4'] === 'light', g.state.tiers)
    check('template enabled with model', g.templates[0].tier === 'light' && g.templates[0].disabled === false && has(g.templates[0].text, '1 个模型'), g.templates)
    check('template wrote new-session default', g.hasDefault === 'true' && has(g.defaultSummary, '1 个模型') && has(g.defaultSummary, '按档位') && has(g.defaultSummary, '默认轻量档'), g.defaultSummary)
    check('new-session default payload', g.state.newSession !== null && g.state.newSession.routes.length === 1 && g.state.newSession.routes[0].provider === 'zcode' && g.state.newSession.routes[0].model === 'glm-5.4' && g.state.newSession.defaultTier === 'light' && g.state.newSession.assign === 'tier-first', g.state.newSession)
    check('preset saved and selected', g.presets.quicks.length === 2 && g.presets.quicks[1].text === '我的方案' && g.presets.saveDisabled === true && g.presets.deleteDisabled === false && g.presets.defaultDisabled === false, g.presets)
    check('notice shown', g.notices.some((line) => has(line, '方案已保存')), g.notices)
    check('saved preset payload', g.state.presets.length === 2 && g.state.presets[1].name === '我的方案' && g.state.presets[1].config.defaultTier === 'light' && g.state.presets[1].config.routes.length === 1 && g.state.presets[1].config.version === undefined, g.state.presets)
    check('currency saved', g.currency === '$' && g.state.currency === '$' && json(g.lastSettingsSet) === json({ currency: '$' }), { currency: g.currency, last: g.lastSettingsSet })
    check('price saved with four numbers', g.prices[0].values.input === '3' && g.state.prices['zcode::glm-5.4'].input === 3 && json(g.lastPriceSet) === json({ provider: 'zcode', model: 'glm-5.4', input: 3, output: 8, cacheRead: 0.5, cacheWrite: 0 }), { row: g.prices[0], payload: g.lastPriceSet })
    check('flow calls settings/set and price/set', g.calls.filter((name) => name === 'settings/set').length === 4 && g.calls.includes('price/set'), g.calls)
    check('flow no errors or overflow', g.errors.length === 0 && g.hScroll === false && g.bodyHScroll === false && g.overlaps.length === 0 && flow.pageErrors.length === 0, { errors: g.errors, overlaps: g.overlaps, pageErrors: flow.pageErrors })
  }

  group_('sidebar-preset-delete-clear')
  const cleanup = run('surface=sidebar&act=' + encodeURIComponent('gPresetSelect~p-saving;wait~150;gPresetDelete;wait~250;gTemplate~medium;wait~250;gPresetName~均衡方案;gPresetSave;wait~250;gClearDefault;wait~250'), '52-sidebar-preset-cleanup.png')
  if (cleanup !== null) {
    const g = cleanup.global
    check('preset deleted then new one saved', g.presets.quicks.length === 1 && g.presets.quicks[0].text === '均衡方案' && g.state.presets.length === 1 && g.state.presets[0].name === '均衡方案', g.presets)
    check('medium template uses medium model', g.state.presets[0].config.defaultTier === 'medium' && g.state.presets[0].config.routes.length === 1 && g.state.presets[0].config.routes[0].model === 'deepseek-v4', g.state.presets[0].config)
    check('default cleared', g.hasDefault === 'false' && g.state.newSession === null && has(g.defaultSummary, '尚未设置新会话默认策略'), { hasDefault: g.hasDefault, summary: g.defaultSummary, newSession: g.state.newSession })
    check('save disabled without default', g.presets.saveDisabled === true, g.presets)
    check('cleanup no errors', g.errors.length === 0 && cleanup.pageErrors.length === 0, { errors: g.errors, pageErrors: cleanup.pageErrors })
  }

  group_('settings-en')
  const english = run('surface=settings&lang=en', '53-settings-en.png')
  if (english !== null) {
    const g = english.global
    check('en labels', english.sidebar.label === 'Subagents' && english.settings.label === 'Subagents', { sidebar: english.sidebar.label, settings: english.settings.label })
    check('en embedded title', g.title === 'Subagent global settings' && has(g.description, 'tiers, presets'), { title: g.title, desc: g.description })
    check('en tier select accessible', has(g.pageText, 'No tier') && has(g.pageText, 'Light') && has(g.pageText, 'Balanced') && has(g.pageText, 'Heavy'), g.pageText.slice(0, 400))
    check('en preset buttons', g.presets.options[0].text === 'Choose a saved preset…' && has(g.pageText, 'Delete preset') && has(g.pageText, 'Save current default as preset'), g.pageText.slice(0, 600))
    check('en no overflow', g.hScroll === false && g.bodyHScroll === false && g.overlaps.length === 0, { hScroll: g.hScroll, bodyHScroll: g.bodyHScroll, overlaps: g.overlaps })
  }

  group_('sidebar-dark')
  const dark = run('surface=sidebar&dark=1', '54-sidebar-dark.png')
  if (dark !== null) {
    const g = dark.global
    check('dark sidebar theme set', dark.darkTheme === true && g.title === '子智能体管理器', g.title)
    check('dark sidebar layout', g.sections.length === 4 && g.modelCount === 3 && g.hScroll === false && g.overlaps.length === 0, { sections: g.sections, overlaps: g.overlaps })
    check('dark sidebar no errors', g.errors.length === 0 && dark.pageErrors.length === 0, { errors: g.errors, pageErrors: dark.pageErrors })
  }
}

console.log('== dark theme')
{
  group_('dark-pool')
  const pool = run('dark=1&tab=pool', '40-pool-dark.png')
  if (pool !== null) {
    layout('pool', pool)
    check('dark theme attribute set', pool.darkTheme === true)
    check('dark keeps pool layout', pool.rows.length === 3 && pool.trigger.value === '轻量 · 2 个模型', pool.trigger.value)
  }
  group_('dark-children')
  const kids = run('dark=1&tab=children', '41-children-dark.png')
  if (kids !== null) {
    layout('children', kids)
    check('dark theme attribute set', kids.darkTheme === true)
    check('dark children rows', kids.children.length === 2)
  }
  group_('dark-usage-warn')
  const usage = run('dark=1&budget=warn&tab=usage', '42-usage-dark-budget-warn.png')
  if (usage !== null) {
    layout('usage', usage)
    check('dark theme attribute set', usage.darkTheme === true)
    check('dark warn banner', usage.banners.length === 1 && usage.banners[0].tone === 'warn', usage.banners)
  }
}

console.log('== save failure rolls back')
{
  group_('save-fail')
  const data = run('fail=save&tab=pool&act=tier~light', '29-pool-save-error.png')
  if (data !== null) {
    layout('pool', data)
    check('save error shown', data.errors.some((line) => has(line, '保存设置失败：save failed (mock)')), data.errors)
    check('tier rolled back', data.rows[0].tier === '', data.rows[0])
    check('hint rolled back', data.hints.some((hint) => has(hint.text, '没有模型在轻量档')), data.hints)
    check('trigger unchanged', data.trigger.value === '轻量 · 2 个模型', data.trigger.value)
  }
}

// ---------------------------------------------------------------- 360px narrow (CDP)

console.log('== 360px narrow viewport')
{
  for (const [name, query] of [
    ['narrow-pool', 'scene=long&tab=pool&narrow=1'],
    ['narrow-children', 'scene=long&tab=children&narrow=1'],
    ['narrow-usage', 'scene=long&tab=usage&narrow=1'],
    ['narrow-en-dark-pool', 'scene=long&tab=pool&narrow=1&lang=en&dark=1'],
    ['narrow-en-dark-children', 'scene=long&tab=children&narrow=1&lang=en&dark=1'],
    ['narrow-sidebar', 'surface=sidebar&narrow=1'],
    ['narrow-settings-en-dark', 'surface=settings&narrow=1&lang=en&dark=1'],
  ]) {
    group_(name)
    const shot = `${name}.png`
    const data = await runNarrow(query, shot)
    if (data === null) continue
    check('viewport is 360', data.viewport.w === 360 && data.viewport.h === 760, data.viewport)
    if (data.global !== null && data.global !== undefined) {
      const g = data.global
      check('global page fits 360', g.rect.x >= 0 && g.rect.x + g.rect.w <= 360 && g.rect.w <= 360, g.rect)
      check('global page no horizontal scroll', g.hScroll === false && g.bodyHScroll === false, { hScroll: g.hScroll, bodyHScroll: g.bodyHScroll })
      check('global page no overlap at 360', g.overlaps.length === 0, g.overlaps)
      check('global page no errors at 360', g.errors.length === 0 && data.pageErrors.length === 0, { errors: g.errors, pageErrors: data.pageErrors })
    } else {
      layout('narrow', data, 336)
      check('panel spans within 360', data.panel.rect.x >= 0 && data.panel.rect.x + data.panel.rect.w <= 360, data.panel.rect)
    }
  }
}

// ---------------------------------------------------------------- summary

console.log('')
console.log(`screenshots: ${shots.length} in ${shotsDir}`)
if (failures.length > 0) {
  console.log(`FAILED: ${failures.length} assertion(s), ${passed} passed`)
  for (const failure of failures) console.log(`  ✗ ${failure}`)
  process.exit(1)
}
console.log(`OK: ${passed} assertions passed`)
