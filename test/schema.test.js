/**
 * Host 配置 schema 与入口测试：默认值对拍、volatile 边界、热更新解包与入口导出。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Config } from '../lib/schema.js'
import { DEFAULT_CONFIG, normalizeConfig, unwrapConfig } from '../lib/core.js'
import * as entry from '../lib/index.js'

const WRITE = Symbol.for('cosmokit.volatile.write')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('Config({}) 默认值经 normalizeConfig 与默认配置一致', () => {
  const parsed = Config({})
  assert.deepEqual(normalizeConfig(parsed), {
    ...DEFAULT_CONFIG,
    thresholds: { ...DEFAULT_CONFIG.thresholds },
    exemptTools: [...DEFAULT_CONFIG.exemptTools],
  })
})

test('enabled 为普通字段，其余字段为 volatile', () => {
  assert.equal(Config.dict.enabled.meta.volatile, undefined)
  const volatileKeys = Object.entries(Config.dict)
    .filter(([, node]) => node.meta.volatile === true)
    .map(([key]) => key)
  assert.deepEqual(volatileKeys.sort(), [
    'denyReasonTemplate', 'exemptTools', 'maxDeniesPerTurn', 'maxPromptsPerTurn',
    'mode', 'reminderText', 'requireTimelineSync', 'thresholds',
  ])
  const parsed = Config({})
  assert.equal(parsed.enabled, true)
  assert.equal(typeof parsed.mode.get, 'function')
  assert.equal(WRITE in parsed.mode, true)
  assert.equal(parsed.mode.get(), 'remind')
  assert.deepEqual(parsed.thresholds.get(), { workCalls: 8, steps: 8, cooldownSteps: 4 })
  assert.equal(typeof parsed.exemptTools.get, 'function')
})

test('schema 宽容非法值，由 normalizeConfig 逐项回退默认', () => {
  let parsed
  assert.doesNotThrow(() => {
    parsed = Config({
      enabled: 'yes', mode: 'invalid', thresholds: { workCalls: 0, steps: -1, cooldownSteps: -2 },
      maxPromptsPerTurn: 99, maxDeniesPerTurn: -1, exemptTools: 'x', reminderText: '', denyReasonTemplate: '   ',
    })
  })
  const cfg = normalizeConfig(parsed)
  assert.equal(cfg.enabled, true)
  assert.equal(cfg.mode, 'remind')
  assert.deepEqual(cfg.thresholds, { workCalls: 8, steps: 8, cooldownSteps: 4 })
  assert.equal(cfg.maxPromptsPerTurn, 2)
  assert.equal(cfg.maxDeniesPerTurn, 3)
  assert.deepEqual(cfg.exemptTools, DEFAULT_CONFIG.exemptTools)
  assert.equal(cfg.reminderText, null)
  assert.equal(cfg.denyReasonTemplate, null)
})

test('Loader 原地写入 volatile 引用后 normalizeConfig 读出新值且引用身份不变', () => {
  const live = Config({ mode: 'remind' })
  const modeRef = live.mode
  const thresholdsRef = live.thresholds
  const candidate = Config({
    mode: 'gate',
    thresholds: { workCalls: 2, steps: 3, cooldownSteps: 1 },
    maxPromptsPerTurn: 5, maxDeniesPerTurn: 1,
    exemptTools: ['subagent', 'ops_bash'],
    reminderText: '提醒 {{workCalls}}', denyReasonTemplate: '拒绝 {{tool}}',
  })
  modeRef[WRITE](candidate.mode.get())
  thresholdsRef[WRITE](candidate.thresholds.get())
  live.maxPromptsPerTurn[WRITE](candidate.maxPromptsPerTurn.get())
  live.maxDeniesPerTurn[WRITE](candidate.maxDeniesPerTurn.get())
  live.exemptTools[WRITE](candidate.exemptTools.get())
  live.reminderText[WRITE](candidate.reminderText.get())
  live.denyReasonTemplate[WRITE](candidate.denyReasonTemplate.get())
  assert.equal(live.mode, modeRef)
  assert.equal(live.thresholds, thresholdsRef)
  const cfg = normalizeConfig(live)
  assert.equal(cfg.mode, 'gate')
  assert.deepEqual(cfg.thresholds, { workCalls: 2, steps: 3, cooldownSteps: 1 })
  assert.equal(cfg.maxPromptsPerTurn, 5)
  assert.equal(cfg.maxDeniesPerTurn, 1)
  assert.deepEqual(cfg.exemptTools, ['subagent', 'ops_bash'])
  assert.equal(cfg.reminderText, '提醒 {{workCalls}}')
  assert.equal(cfg.denyReasonTemplate, '拒绝 {{tool}}')
})

test('unwrapConfig 递归解包嵌套引用与数组，复制普通对象且不修改入参', () => {
  const ref = (value) => ({ get: () => value, [WRITE]() {} })
  const raw = { a: ref('x'), list: [ref(1), { b: ref({ c: ref(true) }) }], plain: { d: [1, 2] } }
  const out = unwrapConfig(raw)
  assert.deepEqual(out, { a: 'x', list: [1, { b: { c: true } }], plain: { d: [1, 2] } })
  assert.notEqual(out.plain, raw.plain)
  assert.notEqual(out.plain.d, raw.plain.d)
  assert.equal(out.list[1].b.get, undefined)
  const cyclic = { get: () => cyclic, [WRITE]() {} }
  assert.equal(unwrapConfig(cyclic), undefined)
  assert.equal(unwrapConfig(null), null)
  const protoKey = JSON.parse('{"__proto__": {"polluted": true}, "ok": 1}')
  const safe = unwrapConfig(protoKey)
  assert.equal(Object.getPrototypeOf(safe), Object.prototype)
  assert.equal({}.polluted, undefined)
  assert.deepEqual(Object.keys(safe).sort(), ['__proto__', 'ok'])
})

function makeEntryCtx() {
  const presentations = []
  const injections = []
  const listeners = []
  return {
    presentations, injections, listeners,
    ctx: {
      fiber: { uid: 1 },
      on(event, fn) { listeners.push(event); return () => {} },
      inject(names, cb) {
        injections.push(names)
        cb({
          effect(fn) { fn(); return () => {} },
          get(name) { return name === 'settings' ? { configure(policy, fiber) { presentations.push([policy, fiber]); return () => {} } } : undefined },
        })
      },
    },
  }
}

test('入口导出 Config 并关闭 settings 自动表单，不注册 settings.section', () => {
  assert.equal(entry.Config, Config)
  assert.equal(entry.default.Config, Config)
  assert.equal(entry.name, 'dsh-parallel-dispatch')
  assert.deepEqual(entry.inject, [])
  const fake = makeEntryCtx()
  entry.apply(fake.ctx, normalizeConfig({ mode: 'remind' }))
  assert.deepEqual(fake.injections, [['settings']])
  assert.deepEqual(fake.presentations, [[{ auto: false }, { uid: 1 }]])
})

test('入口 apply 在缺少 inject/settings 时安全降级', () => {
  const registered = []
  assert.doesNotThrow(() => entry.apply({ on: (e) => { registered.push(e); return () => {} } }, normalizeConfig({})))
  assert.ok(registered.includes('agent/pre-step'))
  assert.doesNotThrow(() => entry.apply({ on: () => () => {}, inject: () => {} }, {}))
})

test('清单声明 ./client 导出、locale/icon、web 客户端平台与 schemastery peer 依赖', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.exports['./client'], './lib/client.js')
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json')
  assert.equal(pkg.exports['./icon'], './icon.svg')
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.ok(Array.isArray(pkg.dsh.client.inject))
  assert.match(pkg.peerDependencies['@deepseek-ai/schemastery'], /^>=3\.18\.5 <4\.0\.0$/)
  assert.ok(pkg.files.includes('lib/'))
  assert.ok(pkg.files.includes('locale/*.json'))
  assert.ok(pkg.files.includes('icon.svg'))
})
