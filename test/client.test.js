/**
 * lib/client.js 浏览器端配置界面的单元测试与最小渲染冒烟。
 *
 * 客户端 bundle 是惰性 CJS：先搭 globalThis.window.__ModuleLoader__.load 捕获注册，
 * 再动态 import 触发；factory 内只允许 require('react')，由测试注入的最小 hooks
 * 运行时驱动真实组件执行。不导入任何 @deepseek-ai 包。
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { DEFAULT_CONFIG, normalizeConfig } from '../lib/core.js'

let captured = null
const hadWindow = Object.hasOwn(globalThis, 'window')
const previousWindow = globalThis.window
globalThis.window = {
  __ModuleLoader__: {
    load: (entry) => { captured = entry },
  },
}

await import('../lib/client.js')

// 与其他测试文件同进程运行时，结束后恢复原来的 window，避免污染后续用例
after(() => {
  if (hadWindow) globalThis.window = previousWindow
  else delete globalThis.window
})

const ReactShim = {
  createElement: (type, props, ...children) => ({
    type,
    props: children.length > 0 ? { ...(props ?? {}), children } : { ...(props ?? {}) },
  }),
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
  useRef: (initial) => ({ current: initial }),
  useMemo: (factory) => factory(),
}

const bundle = captured.factory((name) => {
  if (name === 'react') return ReactShim
  throw new Error(`unexpected require: ${name}`)
})
const { normalizeDraft, cloneDraft, sameDraft, toConfig, validateDraft, splitLines, formUsable, DEFAULTS } = bundle.__internals

test('bundle 以包名注册，导出 inject 与 apply', () => {
  assert.equal(captured.id, 'dsh-parallel-dispatch')
  assert.equal(typeof captured.factory, 'function')
  assert.deepEqual(bundle.inject, ['slots', 'locale'])
  assert.equal(typeof bundle.apply, 'function')
  assert.equal(bundle.Config, undefined)
})

/** 最小 ctx 替身：记录注册动作；configForms 可省略或提供。 */
function makeCtx(options = {}) {
  const calls = { locale: [], slots: [], namespaces: [], configFormsGets: 0 }
  const registrations = () => calls.slots.filter((entry) => typeof entry === 'object')
  const ctx = {
    effect: (factory, label) => { calls.effects.push(label); return factory() },
    locale: {
      register: (ns, dict) => { calls.locale.push({ ns, dict }); return () => {} },
      bind: (ns) => (key) => key,
    },
    slots: {
      inject: (name, factory) => { calls.slots.push(name); factory() },
      register: (options, component) => { calls.slots.push({ options, component }); return () => {} },
    },
  }
  calls.effects = []
  if (options.configForms === true) {
    ctx.configForms = {
      get: () => { calls.namespaces.push('get'); ctx.configForms.getCalls = (ctx.configForms.getCalls || 0) + 1; return {} },
    }
  }
  return { ctx, calls, registrations }
}

test('apply 注册 locale 与唯一的 plugins.row.config 槽位，绝不注册 settings.section', () => {
  const { ctx, calls, registrations } = makeCtx()
  bundle.apply(ctx)
  assert.equal(calls.locale.length, 1)
  assert.equal(calls.locale[0].ns, 'dsh-parallel-dispatch')
  assert.ok(calls.locale[0].dict.zh && calls.locale[0].dict.en)
  assert.deepEqual(calls.slots.filter((entry) => entry === 'plugins.row.config'), ['plugins.row.config'])
  const regs = registrations()
  assert.equal(regs.length, 1, '应只注册一个槽位')
  const reg = regs[0]
  assert.equal(reg.options.name, 'plugins.row.config')
  assert.equal(reg.options.key, 'dsh-parallel-dispatch#dsh-parallel-dispatch')
  assert.equal(reg.options.locale, 'dsh-parallel-dispatch')
  assert.equal(reg.options.order, 10)
  assert.equal(typeof reg.component, 'function')
  assert.ok(!calls.slots.includes('settings.section'))
  assert.ok(!regs.some((entry) => entry.options.name === 'settings.section'))
  assert.ok(calls.effects.some((label) => String(label).includes('styles')))
  assert.ok(calls.effects.some((label) => String(label).includes('locale')))
})

test('即使 ctx 提供 configForms 也不访问、不注册 settings.section', () => {
  const { ctx, calls, registrations } = makeCtx({ configForms: true })
  bundle.apply(ctx)
  assert.equal(ctx.configForms.getCalls, undefined, '不得调用 configForms.get')
  assert.deepEqual(calls.namespaces, [])
  assert.equal(registrations().length, 1)
  assert.ok(!calls.slots.includes('settings.section'))
})

test('apply 在缺少 React / slots / locale 服务时安全退出', () => {
  assert.doesNotThrow(() => bundle.apply({ effect: (f) => f(), locale: undefined, slots: undefined }))
  assert.doesNotThrow(() => bundle.apply({}))
  assert.doesNotThrow(() => bundle.apply(undefined))
  const broken = captured.factory(() => { throw new Error('react missing') })
  let localeCalls = 0
  let slotCalls = 0
  assert.doesNotThrow(() => broken.apply({
    effect: (factory) => factory(),
    locale: { register: () => { localeCalls += 1; return () => {} } },
    slots: { inject: () => { slotCalls += 1 }, register: () => () => {} },
  }))
  assert.equal(localeCalls, 0)
  assert.equal(slotCalls, 0)
})

test('UI_zh 与 UI_en 键集合一致且所有文案非空', () => {
  const zh = bundle.UI_zh
  const en = bundle.UI_en
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  for (const key of Object.keys(zh)) {
    assert.equal(typeof zh[key], 'string', `zh.${key} 应为字符串`)
    assert.equal(typeof en[key], 'string', `en.${key} 应为字符串`)
    assert.ok(zh[key].trim().length > 0, `zh.${key} 不能为空`)
    assert.ok(en[key].trim().length > 0, `en.${key} 不能为空`)
  }
  for (const key of ['summary', 'loading', 'unavailable', 'readOnly', 'save', 'revert', 'saving', 'saved', 'dirty', 'noChange', 'invalidDraft', 'saveFailed', 'saveRejected', 'errPositiveInt', 'errNonNegativeInt', 'errMode', 'errRangeOneToTen', 'errRangeZeroToTen', 'errExemptTools', 'secMode', 'secThresholds', 'secExempt', 'secText', 'enabledNote', 'modeHint', 'modeDetailRemind', 'modeDetailGate', 'modeDetailOff']) {
    assert.ok(Object.hasOwn(zh, key), `缺少关键文案 ${key}`)
  }
})

test('enabledNote 区分 enabled 字段与插件行开关，不提供 enabled 编辑控件', () => {
  for (const dict of [bundle.UI_zh, bundle.UI_en]) {
    assert.match(dict.enabledNote, /enabled 字段|enabled field in the configuration file/)
    assert.match(dict.enabledNote, /配置文件|configuration file/)
    assert.match(dict.enabledNote, /行开关|row switch/)
    assert.match(dict.enabledNote, /不在本表单|Neither is edited in this form/)
  }
})

test('modeHint 说明切到 gate 需重载或重拨行开关，切出 gate 立即生效', () => {
  assert.match(bundle.UI_zh.modeHint, /gate/)
  assert.match(bundle.UI_zh.modeHint, /重载插件或重拨插件行开关/)
  assert.match(bundle.UI_zh.modeHint, /切出 gate 对已注册钩子立即生效/)
  assert.match(bundle.UI_en.modeHint, /gate/)
  assert.match(bundle.UI_en.modeHint, /reloading the plugin or toggling the plugin row switch/)
  assert.match(bundle.UI_en.modeHint, /switching out of gate stops denials immediately/)
})

test('自定义文案提示写明默认模板与占位符', () => {
  assert.match(bundle.UI_zh.reminderTextHint, /内置 5 行通用模板/)
  assert.ok(bundle.UI_zh.reminderTextHint.includes('不引用特定项目的 AGENTS.md'))
  for (const k of ['{{workCalls}}', '{{steps}}', '{{remaining}}']) assert.ok(bundle.UI_zh.reminderTextHint.includes(k))
  assert.match(bundle.UI_en.reminderTextHint, /built-in 5-line generic template/)
  for (const k of ['{{workCalls}}', '{{steps}}', '{{remaining}}']) assert.ok(bundle.UI_en.reminderTextHint.includes(k))
  assert.match(bundle.UI_zh.denyReasonTemplateHint, /内置三段式通用拒绝理由/) 
  for (const k of ['{{workCalls}}', '{{steps}}', '{{tool}}']) assert.ok(bundle.UI_zh.denyReasonTemplateHint.includes(k))
  assert.match(bundle.UI_en.denyReasonTemplateHint, /built-in three-paragraph generic deny reason template/)
  assert.match(bundle.UI_en.denyReasonTemplateHint, /generic/)
  assert.match(bundle.UI_zh.denyReasonTemplateHint, /通用/)
  for (const k of ['{{workCalls}}', '{{steps}}', '{{tool}}']) assert.ok(bundle.UI_en.denyReasonTemplateHint.includes(k))
})

test('locale 文件 meta.title 与 meta.description 与图标均存在且为简洁真实描述', () => {
  const zh = JSON.parse(readFileSync(new URL('../locale/zh.json', import.meta.url), 'utf8'))
  const en = JSON.parse(readFileSync(new URL('../locale/en.json', import.meta.url), 'utf8'))
  for (const [name, meta] of [['zh', zh.meta], ['en', en.meta]]) {
    assert.ok(meta, `${name}.meta 应存在`)
    assert.equal(typeof meta.title, 'string')
    assert.equal(typeof meta.description, 'string')
    assert.ok(meta.title.trim().length > 0, `${name}.meta.title 不能为空`)
    assert.ok(meta.description.trim().length > 0, `${name}.meta.description 不能为空`)
    assert.ok(meta.description.length < 400, `${name}.meta.description 应简洁`)
  }
  const svg = readFileSync(new URL('../icon.svg', import.meta.url), 'utf8')
  assert.match(svg, /<svg[^>]*viewBox="0 0 64 64"/)
  assert.match(svg, /width="64"/)
  assert.match(svg, /height="64"/)
  const svgWithoutXmlns = svg.replace(/xmlns="http:\/\/www\.w3\.org\/2000\/svg"/g, '')
  assert.ok(!/https?:\/\//.test(svgWithoutXmlns), '除 SVG 命名空间外不得引用外部地址')
  assert.ok(!/<image|<use|xlink:href|href=/.test(svg), '图标不得含外部引用')
})

test('DEFAULTS 与宿主 lib/core.js 的 DEFAULT_CONFIG 可编辑字段逐项一致（不含 enabled）', () => {
  assert.equal(DEFAULTS.enabled, undefined)
  assert.deepEqual(Object.keys(DEFAULTS).sort(), ['denyReasonTemplate', 'exemptTools', 'maxDeniesPerTurn', 'maxPromptsPerTurn', 'mode', 'reminderText', 'requireTimelineSync', 'thresholds'].sort())
  assert.equal(DEFAULTS.requireTimelineSync, 'remind')
  for (const key of Object.keys(DEFAULTS)) {
    assert.deepEqual(DEFAULTS[key], DEFAULT_CONFIG[key], `DEFAULTS.${key} 应与宿主一致`)
  }
  assert.equal(DEFAULTS.reminderText, null)
  assert.equal(DEFAULTS.denyReasonTemplate, null)
  assert.equal(DEFAULTS.exemptTools.length, 17)
  for (const name of ['timeline_tree', 'timeline_tasks', 'timeline_pull', 'timeline_read', 'timeline_reply', 'compress']) {
    assert.ok(DEFAULTS.exemptTools.includes(name), `DEFAULTS.exemptTools 应含 ${name}`)
  }
})

test('normalizeDraft 默认值与空输入：数值为字符串草稿、列表为多行文本', () => {
  for (const raw of [undefined, null, {}, 'x', []]) {
    const draft = normalizeDraft(raw)
    assert.equal(draft.mode, 'remind')
    assert.deepEqual(draft.thresholds, { workCalls: '8', steps: '8', cooldownSteps: '4' })
    assert.equal(draft.maxPromptsPerTurn, '2')
    assert.equal(draft.maxDeniesPerTurn, '3')
    assert.equal(draft.exemptTools, DEFAULTS.exemptTools.join('\n'))
    assert.equal(draft.reminderText, '')
    assert.equal(draft.denyReasonTemplate, '')
    assert.equal(draft.enabled, undefined)
  }
})

test('normalizeDraft 非法模式与非法数值逐项回退默认，合法值转字符串', () => {
  for (const bad of ['bogus', '', 42, null, 'constructor', '__proto__', true]) {
    assert.equal(normalizeDraft({ mode: bad }).mode, 'remind', `mode=${String(bad)}`)
  }
  assert.equal(normalizeDraft({ mode: 'gate' }).mode, 'gate')
  assert.equal(normalizeDraft({ mode: 'off' }).mode, 'off')
  assert.equal(normalizeDraft({ mode: ' remind ' }).mode, 'remind')
  const draft = normalizeDraft({
    thresholds: { workCalls: 0, steps: -1, cooldownSteps: 1.5 },
    maxPromptsPerTurn: 11,
    maxDeniesPerTurn: 0,
  })
  assert.deepEqual(draft.thresholds, { workCalls: '8', steps: '8', cooldownSteps: '4' })
  assert.equal(draft.maxPromptsPerTurn, '2')
  assert.equal(draft.maxDeniesPerTurn, '0')
  const valid = normalizeDraft({
    thresholds: { workCalls: 3, steps: 12, cooldownSteps: 0 },
    maxPromptsPerTurn: 10,
    maxDeniesPerTurn: 10,
  })
  assert.deepEqual(valid.thresholds, { workCalls: '3', steps: '12', cooldownSteps: '0' })
  assert.equal(valid.maxPromptsPerTurn, '10')
  assert.equal(valid.maxDeniesPerTurn, '10')
  // 数字字符串在宿主快照中不属于合法 number，回退默认；布尔与字符串数值同理
  const wrongType = normalizeDraft({ thresholds: { workCalls: '5', steps: true, cooldownSteps: NaN }, maxPromptsPerTurn: '4' })
  assert.deepEqual(wrongType.thresholds, { workCalls: '8', steps: '8', cooldownSteps: '4' })
  assert.equal(wrongType.maxPromptsPerTurn, '2')
})

test('normalizeDraft 处理 exemptTools 列表与自定义文案', () => {
  const d1 = normalizeDraft({ exemptTools: [' subagent ', '', 'team_task_create', 7] })
  assert.equal(d1.exemptTools, 'subagent\nteam_task_create')
  assert.equal(normalizeDraft({ exemptTools: [] }).exemptTools, DEFAULTS.exemptTools.join('\n'))
  assert.equal(normalizeDraft({ exemptTools: 'subagent' }).exemptTools, DEFAULTS.exemptTools.join('\n'))
  assert.equal(normalizeDraft({ exemptTools: ['  ', 7] }).exemptTools, DEFAULTS.exemptTools.join('\n'))
  assert.equal(normalizeDraft({ reminderText: ' 保留原文缩进 ' }).reminderText, ' 保留原文缩进 ')
  assert.equal(normalizeDraft({ reminderText: '   ' }).reminderText, '')
  assert.equal(normalizeDraft({ reminderText: null }).reminderText, '')
  assert.equal(normalizeDraft({ denyReasonTemplate: '自定义\n第二行' }).denyReasonTemplate, '自定义\n第二行')
  assert.equal(normalizeDraft({ denyReasonTemplate: ' \t ' }).denyReasonTemplate, '')
  assert.equal(normalizeDraft({ denyReasonTemplate: 7 }).denyReasonTemplate, '')
})

test('toConfig 输出仅可编辑字段，数值为数字、列表为数组、空白文本为 null', () => {
  const draft = normalizeDraft({
    mode: 'gate',
    thresholds: { workCalls: 3, steps: 9, cooldownSteps: 0 },
    maxPromptsPerTurn: 10,
    maxDeniesPerTurn: 0,
    exemptTools: ['subagent', '  custom_tool  ', '', 'team_task_create'],
    reminderText: '  保留前后空格  ',
    denyReasonTemplate: '第一段 {{tool}}',
    enabled: false,
    extra: 'ignored',
  })
  const config = toConfig(draft)
  assert.deepEqual(Object.keys(config).sort(), ['denyReasonTemplate', 'exemptTools', 'maxDeniesPerTurn', 'maxPromptsPerTurn', 'mode', 'reminderText', 'requireTimelineSync', 'thresholds'].sort())
  assert.equal(config.requireTimelineSync, 'remind')
  assert.equal(config.enabled, undefined)
  assert.equal(config.extra, undefined)
  assert.equal(config.mode, 'gate')
  assert.deepEqual(config.thresholds, { workCalls: 3, steps: 9, cooldownSteps: 0 })
  assert.equal(config.maxPromptsPerTurn, 10)
  assert.equal(config.maxDeniesPerTurn, 0)
  assert.deepEqual(config.exemptTools, ['subagent', 'custom_tool', 'team_task_create'])
  assert.equal(config.reminderText, '  保留前后空格  ')
  assert.equal(config.denyReasonTemplate, '第一段 {{tool}}')
  assert.equal(toConfig(normalizeDraft({ reminderText: '   ', denyReasonTemplate: '  ' })).reminderText, null)
  assert.equal(toConfig(normalizeDraft({ reminderText: '   ', denyReasonTemplate: '  ' })).denyReasonTemplate, null)
})

test('toConfig 与 normalizeDraft 往返稳定，并与宿主 normalizeConfig 同口径', () => {
  const drafts = [
    normalizeDraft(undefined),
    normalizeDraft({ mode: 'gate', thresholds: { workCalls: 1, steps: 2, cooldownSteps: 0 }, maxPromptsPerTurn: 1, maxDeniesPerTurn: 10, reminderText: 'a\nb', denyReasonTemplate: '{{tool}}' }),
    normalizeDraft({ mode: 'off', exemptTools: ['a', 'b'] }),
  ]
  for (const draft of drafts) {
    const config = toConfig(draft)
    assert.deepEqual(toConfig(normalizeDraft(config)), config)
    assert.deepEqual(normalizeDraft(toConfig(draft)), draft)
    const host = normalizeConfig(config)
    delete host.enabled
    assert.deepEqual(host, config, 'toConfig 的输出应与宿主 normalizeConfig（去 enabled）一致')
  }
})

test('validateDraft 合法默认草稿无错误；mode 与文本可编辑值校验', () => {
  assert.deepEqual(validateDraft(normalizeDraft({})), {})
  assert.equal(validateDraft({ ...normalizeDraft({}), mode: 'bogus' }).mode, 'errMode')
  assert.equal(validateDraft({ ...normalizeDraft({}), mode: '' }).mode, 'errMode')
  const withText = { ...normalizeDraft({}), reminderText: '任意', denyReasonTemplate: '' }
  assert.deepEqual(validateDraft(withText), {})
})

test('validateDraft 阈值边界：workCalls/steps>=1，cooldownSteps/maxDeniesPerTurn>=0', () => {
  const ok = normalizeDraft({})
  const cases = [
    ['thresholds.workCalls', '1', '0', ['-1', '1.5', 'abc', '', '   ', '1e3', '0x10', '01', '+2', '9007199254740992', 0, -1, 1.5, true, null, undefined]],
    ['thresholds.steps', '1', '0', ['-1', '2.0', 'x', '', '  ', 0, -1, NaN, false]],
    ['thresholds.cooldownSteps', '0', '-1', ['1.2', 'x', '', 0.5, -1, null]],
    ['maxDeniesPerTurn', '0', '11', ['-1', '1.5', 'x', '', 11, -1, NaN]],
    ['maxPromptsPerTurn', '1', '0', ['-1', '1.5', 'x', '', 0, 11, NaN, null]],
  ]
  function put(draft, key, value) {
    const next = cloneDraft(draft)
    if (key.startsWith('thresholds.')) next.thresholds[key.slice('thresholds.'.length)] = value
    else next[key] = value
    return next
  }
  for (const [key, goodEdge, badEdge, bads] of cases) {
    assert.equal(validateDraft(put(ok, key, goodEdge))[key], undefined, `${key}=${goodEdge} 应合法`)
    assert.ok(validateDraft(put(ok, key, badEdge))[key], `${key}=${badEdge} 应报错`)
    for (const bad of bads) {
      assert.ok(validateDraft(put(ok, key, bad))[key], `${key}=${String(bad)} 应报错`)
    }
  }
  // 上界：maxPromptsPerTurn/maxDeniesPerTurn 允许 10，拒绝 11；下界允许 0/1
  assert.equal(validateDraft(put(ok, 'maxPromptsPerTurn', '10')).maxPromptsPerTurn, undefined)
  assert.equal(validateDraft(put(ok, 'maxPromptsPerTurn', 10)).maxPromptsPerTurn, undefined)
  assert.equal(validateDraft(put(ok, 'maxPromptsPerTurn', '11')).maxPromptsPerTurn, 'errRangeOneToTen')
  assert.equal(validateDraft(put(ok, 'maxDeniesPerTurn', '10')).maxDeniesPerTurn, undefined)
  assert.equal(validateDraft(put(ok, 'maxDeniesPerTurn', 10)).maxDeniesPerTurn, undefined)
  assert.equal(validateDraft(put(ok, 'maxDeniesPerTurn', '11')).maxDeniesPerTurn, 'errRangeZeroToTen')
  // 错误值为 zh/en 中均存在的文案键
  const errKeys = new Set()
  for (const [key, , , bads] of cases) {
    for (const bad of bads) errKeys.add(validateDraft(put(ok, key, bad))[key])
  }
  assert.deepEqual([...errKeys].sort(), ['errNonNegativeInt', 'errPositiveInt', 'errRangeOneToTen', 'errRangeZeroToTen'])
  for (const key of [...errKeys, 'errMode', 'errExemptTools']) {
    assert.ok(Object.hasOwn(bundle.UI_zh, key), `zh 应含文案键 ${key}`)
    assert.ok(Object.hasOwn(bundle.UI_en, key), `en 应含文案键 ${key}`)
  }
})

test('validateDraft 校验非整数/负数/空白、exemptTools 至少一行与多错误并存', () => {
  const draft = normalizeDraft({})
  draft.thresholds.workCalls = ' 0 '
  draft.thresholds.steps = ''
  draft.thresholds.cooldownSteps = '-2'
  draft.maxPromptsPerTurn = '1.0'
  draft.maxDeniesPerTurn = '  '
  draft.exemptTools = ' \n\t\n'
  draft.mode = 'invalid'
  assert.deepEqual(validateDraft(draft), {
    mode: 'errMode',
    'thresholds.workCalls': 'errPositiveInt',
    'thresholds.steps': 'errPositiveInt',
    'thresholds.cooldownSteps': 'errNonNegativeInt',
    maxPromptsPerTurn: 'errRangeOneToTen',
    maxDeniesPerTurn: 'errRangeZeroToTen',
    exemptTools: 'errExemptTools',
  })
  assert.equal(validateDraft({ ...normalizeDraft({}), exemptTools: '\n  \n' }).exemptTools, 'errExemptTools')
  assert.equal(validateDraft({ ...normalizeDraft({}), exemptTools: 'custom_tool' }).exemptTools, undefined)
})

test('cloneDraft 深拷贝，sameDraft 稳定比较', () => {
  const draft = normalizeDraft({ mode: 'gate', thresholds: { workCalls: 3 }, reminderText: 'r' })
  const copy = cloneDraft(draft)
  assert.deepEqual(copy, draft)
  assert.notEqual(copy, draft)
  assert.notEqual(copy.thresholds, draft.thresholds)
  copy.thresholds.workCalls = '99'
  copy.mode = 'off'
  copy.reminderText = 'changed'
  assert.equal(draft.thresholds.workCalls, '3')
  assert.equal(draft.mode, 'gate')
  assert.equal(draft.reminderText, 'r')
  assert.equal(sameDraft(draft, cloneDraft(draft)), true)
  assert.equal(sameDraft(draft, { ...cloneDraft(draft), mode: 'off' }), false)
  assert.equal(sameDraft({ b: 1, a: [{ y: 1, x: 2 }] }, { a: [{ x: 2, y: 1 }], b: 1 }), true)
  assert.equal(sameDraft({ a: [1, 2] }, { a: [2, 1] }), false)
})

test('formUsable 与 splitLines 工具函数', () => {
  assert.equal(formUsable(null), false)
  assert.equal(formUsable({ state: null, mutate: () => {} }), false)
  assert.equal(formUsable({ state: {}, mutate: null }), false)
  assert.equal(formUsable({ state: {}, mutate: () => {} }), true)
  assert.deepEqual(splitLines(undefined), [])
  assert.deepEqual(splitLines('\n  \n'), [])
  assert.deepEqual(splitLines('  a  b  \n\n\t c \r\n'), ['a  b', 'c'])
})

/** 最小 hooks 运行时：支持 useState / useRef / useMemo / useEffect，并把函数组件递归展开。 */
function createRuntime() {
  const stores = new Map()
  let hooks = []
  let cursor = 0
  const pending = []
  const React = {
    createElement: (type, props, ...children) => ({
      type,
      props: children.length > 0 ? { ...(props ?? {}), children } : { ...(props ?? {}) },
    }),
    useState(initial) {
      const store = hooks
      const index = cursor++
      if (!(index in store)) store[index] = typeof initial === 'function' ? initial() : initial
      const set = (next) => { store[index] = typeof next === 'function' ? next(store[index]) : next }
      return [store[index], set]
    },
    useRef(initial) {
      const store = hooks
      const index = cursor++
      if (!(index in store)) store[index] = { current: initial }
      return store[index]
    },
    useMemo(factory) {
      const store = hooks
      const index = cursor++
      if (!(index in store)) store[index] = factory()
      return store[index]
    },
    useEffect(fn, deps) {
      const store = hooks
      const index = cursor++
      const previous = store[index]
      const changed = !previous || !deps || deps.some((dep, at) => dep !== previous.deps[at])
      if (changed) pending.push(fn)
      store[index] = { deps: deps ?? null }
    },
  }
  function flush() {
    const queued = pending.splice(0, pending.length)
    for (const fn of queued) fn()
    return queued.length
  }
  function render(node) { return renderWith('default', node) }
  function renderWith(key, node) {
    if (!stores.has(key)) stores.set(key, [])
    hooks = stores.get(key)
    cursor = 0
    return walk(node)
  }
  function walk(node) {
    if (node === null || node === undefined || typeof node === 'boolean') return null
    if (typeof node === 'string' || typeof node === 'number') return node
    if (Array.isArray(node)) return node.map(walk)
    if (typeof node.type === 'function') return walk(node.type(node.props))
    const children = node.props?.children ?? []
    return { type: node.type, props: node.props, children: children.map(walk) }
  }
  return { React, render, renderWith, flush }
}

function collectTypes(node, into = []) {
  if (!node || typeof node !== 'object') return into
  if (Array.isArray(node)) { node.forEach((child) => collectTypes(child, into)); return into }
  if (node.type) into.push(node.type)
  if (node.children) node.children.forEach((child) => collectTypes(child, into))
  return into
}

function collectText(node, into = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return into
  if (typeof node === 'string' || typeof node === 'number') { into.push(String(node)); return into }
  if (Array.isArray(node)) { node.forEach((child) => collectText(child, into)); return into }
  const props = node.props ?? {}
  for (const key of ['value', 'placeholder']) {
    if (typeof props[key] === 'string' && props[key] !== '') into.push(props[key])
  }
  if (node.children) node.children.forEach((child) => collectText(child, into))
  return into
}

function findNodes(node, predicate, into = []) {
  if (!node || typeof node !== 'object') return into
  if (Array.isArray(node)) { node.forEach((child) => findNodes(child, predicate, into)); return into }
  if (predicate(node)) into.push(node)
  if (node.children) node.children.forEach((child) => findNodes(child, predicate, into))
  return into
}

/** 用指定 React 运行时重新加载 bundle，并经真实 apply 取回注册组件。 */
function loadBundle(React) {
  const b = captured.factory((name) => {
    if (name === 'react') return React
    throw new Error(`unexpected require: ${name}`)
  })
  let row = null
  b.apply({
    effect: (factory) => { factory(); return () => {} },
    locale: { register: () => () => {}, bind: () => (k) => k },
    slots: {
      inject: (_name, factory) => { factory() },
      register: (options, component) => {
        if (options.name === 'plugins.row.config') row = component
        return () => {}
      },
    },
  })
  return { bundle: b, registered: row }
}

function readyForm(overrides = {}) {
  return {
    state: {
      status: 'ready',
      value: {
        enabled: true,
        mode: 'remind',
        thresholds: { workCalls: 8, steps: 8, cooldownSteps: 4 },
        maxPromptsPerTurn: 2,
        maxDeniesPerTurn: 3,
        exemptTools: [...DEFAULTS.exemptTools],
        reminderText: null,
        denyReasonTemplate: null,
      },
      revision: 3,
      writable: true,
      ...overrides,
    },
    mutate: async () => true,
  }
}

function realT(dict) { return (key) => dict[key] }

/** 连续渲染直至 effect 稳定（首趟挂载 + 执行 effect 后再渲染）。 */
function settle(rt, Component, props) {
  let output = rt.render(rt.React.createElement(Component, props))
  for (let round = 0; round < 6; round += 1) {
    const ran = rt.flush()
    output = rt.render(rt.React.createElement(Component, props))
    if (ran === 0) break
  }
  return output
}

/** 用同一份 React 运行时加载 bundle，并以真实字典挂载 RuleForm 页面。 */
function mountPage(form, options = {}) {
  const rt = createRuntime()
  const loaded = loadBundle(rt.React)
  const dict = options.dict || loaded.bundle.UI_zh
  const props = { t: realT(dict), view: 'page', form }
  const render = () => settle(rt, loaded.registered, props)
  return { rt, loaded, props, render, first: render() }
}

function mountLive(form) {
  const rt = createRuntime()
  const loaded = loadBundle(rt.React)
  const props = { t: realT(loaded.bundle.UI_zh), view: 'page', form }
  const render = () => settle(rt, loaded.registered, props)
  return { rt, loaded, props, render, first: render() }
}

function resolveId(output, id) {
  const suffix = id.startsWith('dpd-') ? id.slice(4) : id
  const matches = findNodes(output, (node) => typeof node.props?.id === 'string' && (node.props.id === id || node.props.id.endsWith('-' + suffix)))
  assert.equal(matches.length, 1, `应存在唯一 id 为 ${id} 的节点，实际 ${matches.length}`)
  return matches[0].props.id
}

function byId(output, id) {
  const actual = resolveId(output, id)
  const node = findNodes(output, (item) => item.props && item.props.id === actual)[0]
  assert.ok(node, `应存在 id=${id} 的节点`)
  return node
}

function findButtons(output, type) {
  return findNodes(output, (node) => node.type === 'button' && node.props.type === type)
}

/** 触发提交并等待内部 Promise 链结算（mutate -> then 两层微任务）。 */
async function submit(output) {
  const form = findNodes(output, (node) => node.type === 'form')[0]
  assert.ok(form, '应渲染 form')
  form.props.onSubmit({ preventDefault() {} })
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
}

test('RuleForm summary 视图只渲染一句话（中英文）', () => {
  for (const dict of [bundle.UI_zh, bundle.UI_en]) {
    const rt = createRuntime()
    const { registered } = loadBundle(rt.React)
    const output = rt.render(rt.React.createElement(registered, { t: realT(dict), view: 'summary' }))
    assert.equal(collectText(output).join(' '), dict.summary)
    assert.ok(!collectTypes(output).includes('form'))
    assert.ok(!collectTypes(output).includes('input'))
  }
})

test('RuleForm 缺 form / state / mutate 时显示可用性提示', () => {
  const bad = [
    undefined,
    { state: { status: 'ready', value: {}, revision: 1, writable: true }, mutate: null },
    { state: null, mutate: async () => true },
    { mutate: async () => true },
  ]
  for (const form of bad) {
    const rt = createRuntime()
    const { registered } = loadBundle(rt.React)
    const output = rt.render(rt.React.createElement(registered, { t: realT(bundle.UI_zh), view: 'page', form }))
    assert.equal(collectText(output).join(' '), bundle.UI_zh.unavailable)
  }
})

test('status 为 loading / unavailable 时给出提示且不渲染表单', () => {
  const loading = mountPage(readyForm({ status: 'loading', value: undefined, revision: undefined }))
  assert.equal(collectText(loading.first).join(' '), bundle.UI_zh.loading)
  assert.equal(findNodes(loading.first, (node) => node.type === 'form').length, 0)
  const unavailable = mountPage(readyForm({ status: 'unavailable', value: undefined }))
  assert.equal(collectText(unavailable.first).join(' '), bundle.UI_zh.unavailable)
  assert.equal(findNodes(unavailable.first, (node) => node.type === 'form').length, 0)
})

test('status 为 ready 但首帧尚未初始化草稿时显示 loading', () => {
  const rt = createRuntime()
  const { registered } = loadBundle(rt.React)
  const first = rt.render(rt.React.createElement(registered, { t: realT(bundle.UI_zh), view: 'page', form: readyForm() }))
  assert.equal(collectText(first).join(' '), bundle.UI_zh.loading)
  assert.equal(findNodes(first, (node) => node.type === 'form').length, 0)
})

test('RuleFormPage ready 时渲染五个分组与全部字段，不出现 enabled 编辑控件', () => {
  const { first: output, loaded } = mountPage(readyForm())
  const text = collectText(output).join(' ')
  for (const title of ['运行模式', '子代理完成后写回 Timeline', '阈值与每轮上限', '豁免工具', '自定义文案']) {
    assert.ok(text.includes(title), `应渲染分组「${title}」`)
  }
  assert.equal(collectTypes(output).filter((type) => type === 'section').length, 5)
  const controls = findNodes(output, (node) => node.type === 'input' || node.type === 'select' || node.type === 'textarea')
  const ids = controls.map((node) => node.props.id)
  for (const suffix of [
    'mode', 'requireTimelineSync', 'thresholds-workCalls', 'thresholds-steps', 'thresholds-cooldownSteps',
    'maxPromptsPerTurn', 'maxDeniesPerTurn', 'exemptTools', 'reminderText', 'denyReasonTemplate',
  ]) {
    assert.ok(ids.some((actual) => actual.endsWith('-' + suffix)), `应渲染字段 ${suffix}`)
  }
  assert.equal(new Set(ids).size, ids.length, '同一实例内各控件 id 应互不重复')
  assert.ok(ids.every((id) => /^dpd-inst\d+-/.test(id)), '控件 id 应带本实例前缀')
  // 不出现 enabled 开关
  assert.ok(!controls.some((node) => node.type === 'input' && node.props.type === 'checkbox'))
  assert.ok(!controls.some((node) => /enabled/i.test(String(node.props.id || node.props.name || ''))))
  // 5 个数值文本输入（3 阈值 + 2 上限），统一 type=text + inputMode=numeric
  const numbers = findNodes(output, (node) => node.type === 'input' && node.props.inputMode === 'numeric')
  assert.equal(numbers.length, 5)
  assert.ok(numbers.every((node) => node.props.type === 'text'))
  // 2 个 select：运行模式、写回同步模式
  const selects = findNodes(output, (node) => node.type === 'select')
  assert.equal(selects.length, 2)
  // 3 个多行 textarea：豁免工具、提醒正文、拒绝理由
  const areas = findNodes(output, (node) => node.type === 'textarea')
  assert.equal(areas.length, 3)
  // 初始无修改：保存与还原禁用，状态文案为「没有修改」
  const buttons = findNodes(output, (node) => node.type === 'button')
  assert.equal(buttons.length, 2)
  assert.equal(buttons[0].props.type, 'submit')
  assert.equal(buttons[0].props.disabled, true)
  assert.equal(buttons[1].props.type, 'button')
  assert.equal(buttons[1].props.disabled, true)
  assert.ok(text.includes(loaded.bundle.UI_zh.noChange))
  // 无字段错误与错误角色
  assert.equal(findNodes(output, (node) => node.props && node.props['aria-invalid'] === 'true').length, 0)
  assert.equal(findNodes(output, (node) => String(node.props?.className || '').includes('dpd-field-error')).length, 0)
  assert.equal(findNodes(output, (node) => node.props && node.props.role === 'alert').length, 0)
  // 消息节点常驻，无消息时不带 role
  const messageNode = findNodes(output, (node) => String(node.props?.className || '').includes('dpd-message'))[0]
  assert.ok(messageNode, '消息节点应常驻挂载')
  assert.equal(messageNode.props.role, undefined)
  assert.equal(messageNode.props['aria-live'], 'polite')
  assert.equal(collectText(messageNode).join(''), '')
  assert.equal(findNodes(output, (node) => node.props && node.props.role === 'status').length, 1)
  // 不出现 loading/unavailable/readOnly 提示
  assert.ok(!text.includes(loaded.bundle.UI_zh.loading))
  assert.ok(!text.includes(loaded.bundle.UI_zh.unavailable))
  assert.ok(!text.includes(loaded.bundle.UI_zh.readOnly))
})

test('初始值与占位提示按字段渲染，enabled 仅在备注中显示说明', () => {
  const { first: output } = mountPage(readyForm())
  const text = collectText(output).join(' ')
  const mode = findNodes(output, (node) => node.type === 'select')[0]
  assert.equal(mode.props.value, 'remind')
  const options = findNodes(mode, (c) => c.type === 'option').map((c) => c.props.value)
  assert.deepEqual(options, ['remind', 'gate', 'off'])
  const sync = findNodes(output, (node) => node.type === 'select')[1]
  assert.equal(sync.props.value, 'remind')
  assert.deepEqual(findNodes(sync, (c) => c.type === 'option').map((c) => c.props.value), ['off', 'remind', 'gate'])
  assert.ok(text.includes(bundle.UI_zh.timelineSyncDetailRemind))
  assert.equal(byId(output, 'dpd-thresholds-workCalls').props.value, '8')
  assert.equal(byId(output, 'dpd-thresholds-steps').props.value, '8')
  assert.equal(byId(output, 'dpd-thresholds-cooldownSteps').props.value, '4')
  assert.equal(byId(output, 'dpd-maxPromptsPerTurn').props.value, '2')
  assert.equal(byId(output, 'dpd-maxDeniesPerTurn').props.value, '3')
  assert.equal(byId(output, 'dpd-exemptTools').props.value, DEFAULTS.exemptTools.join('\n'))
  assert.equal(byId(output, 'dpd-reminderText').props.value, '')
  assert.equal(byId(output, 'dpd-reminderText').props.placeholder, bundle.UI_zh.reminderTextPlaceholder)
  assert.equal(byId(output, 'dpd-denyReasonTemplate').props.value, '')
  assert.equal(byId(output, 'dpd-denyReasonTemplate').props.placeholder, bundle.UI_zh.denyReasonTemplatePlaceholder)
  assert.ok(text.includes(bundle.UI_zh.modeDetailRemind))
  assert.ok(text.includes(bundle.UI_zh.enabledNote))
})

test('writable=false 时显示只读提示并禁用全部控件', () => {
  const { first: output } = mountPage(readyForm({ writable: false }))
  const text = collectText(output).join(' ')
  assert.ok(text.includes(bundle.UI_zh.readOnly))
  const controls = findNodes(output, (node) => ['input', 'select', 'textarea', 'button'].includes(node.type))
  assert.equal(controls.length, 12, '应渲染全部控件：2 个 select + 5 个数值输入 + 3 个多行文本 + 2 个按钮')
  assert.ok(controls.every((node) => node.props.disabled === true), '只读时全部控件都须 disabled')
})

test('英文真实字典可渲染全部分组与说明', () => {
  const { first: output } = mountPage(readyForm(), { dict: bundle.UI_en })
  const text = collectText(output).join(' ')
  for (const title of ['Run mode', 'Write back to Timeline after subagents finish', 'Thresholds and per-turn caps', 'Exempt tools', 'Custom text']) {
    assert.ok(text.includes(title), `应渲染英文分组「${title}」`)
  }
  assert.equal(collectTypes(output).filter((type) => type === 'section').length, 5)
  assert.ok(text.includes(bundle.UI_en.noChange))
  assert.ok(text.includes(bundle.UI_en.enabledNote))
  assert.ok(text.includes(bundle.UI_en.modeDetailRemind))
  assert.ok(text.includes(bundle.UI_en.timelineSyncDetailRemind))
})

test('切换 mode 后详情与选中值随选择更新', () => {
  const { first, render } = mountLive(readyForm())
  assert.ok(collectText(first).join(' ').includes(bundle.UI_zh.modeDetailRemind))
  byId(first, 'dpd-mode').props.onChange({ target: { value: 'gate' } })
  let output = render()
  assert.equal(byId(output, 'dpd-mode').props.value, 'gate')
  assert.ok(collectText(output).join(' ').includes(bundle.UI_zh.modeDetailGate))
  assert.ok(!collectText(output).join(' ').includes(bundle.UI_zh.modeDetailRemind))
  byId(output, 'dpd-mode').props.onChange({ target: { value: 'off' } })
  output = render()
  assert.ok(collectText(output).join(' ').includes(bundle.UI_zh.modeDetailOff))
})

test('非法数值显示行内错误、aria 属性并禁用保存', () => {
  const { first, render } = mountLive(readyForm())
  byId(first, 'dpd-thresholds-workCalls').props.onChange({ target: { value: '0' } })
  let output = render()
  const input = byId(output, 'dpd-thresholds-workCalls')
  assert.equal(input.props['aria-invalid'], 'true')
  const inputId = input.props.id
  assert.ok(inputId.includes('thresholds-workCalls'))
  assert.match(input.props['aria-describedby'], /thresholds-workCalls-error/)
  assert.match(input.props['aria-describedby'], /thresholds-workCalls-hint/)
  assert.equal(input.props['aria-describedby'], `${inputId}-hint ${inputId}-error`, 'aria-describedby 应指向本实例的说明与错误节点')
  assert.equal(collectText(byId(output, 'dpd-thresholds-workCalls-error')).join(''), bundle.UI_zh.errPositiveInt)
  assert.equal(findButtons(output, 'submit')[0].props.disabled, true, '非法草稿必须禁用保存')
  assert.ok(collectText(output).join(' ').includes(bundle.UI_zh.invalidDraft), '状态文案提示草稿非法')
  assert.equal(findNodes(output, (node) => node.props && node.props.role === 'alert').length, 0, '字段错误不应使用 alert 角色')
  // 改回合法值：错误消失且保存恢复可用
  byId(output, 'dpd-thresholds-workCalls').props.onChange({ target: { value: ' 12 ' } })
  output = render()
  assert.equal(byId(output, 'dpd-thresholds-workCalls').props['aria-invalid'], undefined)
  assert.equal(findNodes(output, (node) => String(node.props?.className || '').includes('dpd-field-error')).length, 0)
  assert.equal(findButtons(output, 'submit')[0].props.disabled, false)
})

test('maxPromptsPerTurn 范围 1..10、maxDeniesPerTurn 与 cooldownSteps 允许 0 但拒绝越界', () => {
  const { first, render } = mountLive(readyForm())
  byId(first, 'dpd-maxPromptsPerTurn').props.onChange({ target: { value: '11' } })
  let output = render()
  assert.equal(collectText(byId(output, 'dpd-maxPromptsPerTurn-error')).join(''), bundle.UI_zh.errRangeOneToTen)
  assert.equal(findButtons(output, 'submit')[0].props.disabled, true)
  byId(output, 'dpd-maxPromptsPerTurn').props.onChange({ target: { value: '0' } })
  output = render()
  assert.equal(collectText(byId(output, 'dpd-maxPromptsPerTurn-error')).join(''), bundle.UI_zh.errRangeOneToTen)
  byId(output, 'dpd-maxPromptsPerTurn').props.onChange({ target: { value: '10' } })
  output = render()
  assert.equal(findNodes(output, (node) => String(node.props?.className || '').includes('dpd-field-error')).length, 0)
  assert.equal(findButtons(output, 'submit')[0].props.disabled, false, '10 是合法上限')
  byId(output, 'dpd-maxDeniesPerTurn').props.onChange({ target: { value: '0' } })
  output = render()
  assert.equal(findButtons(output, 'submit')[0].props.disabled, false, 'maxDeniesPerTurn=0 合法')
  byId(output, 'dpd-maxDeniesPerTurn').props.onChange({ target: { value: '11' } })
  output = render()
  assert.equal(collectText(byId(output, 'dpd-maxDeniesPerTurn-error')).join(''), bundle.UI_zh.errRangeZeroToTen)
  byId(output, 'dpd-maxDeniesPerTurn').props.onChange({ target: { value: '10' } })
  output = render()
  byId(output, 'dpd-thresholds-cooldownSteps').props.onChange({ target: { value: '0' } })
  output = render()
  assert.equal(findButtons(output, 'submit')[0].props.disabled, false, 'cooldownSteps=0 合法')
  byId(output, 'dpd-thresholds-cooldownSteps').props.onChange({ target: { value: '-1' } })
  output = render()
  assert.equal(collectText(byId(output, 'dpd-thresholds-cooldownSteps-error')).join(''), bundle.UI_zh.errNonNegativeInt)
})

test('exemptTools 清空为空白行时报错，逐行脚本编辑会累积到草稿', () => {
  const { first, render } = mountLive(readyForm())
  byId(first, 'dpd-exemptTools').props.onChange({ target: { value: 'subagent\n\ncustom_tool\n  team_task_create  ' } })
  let output = render()
  assert.equal(byId(output, 'dpd-exemptTools').props.value, 'subagent\n\ncustom_tool\n  team_task_create  ')
  byId(output, 'dpd-exemptTools').props.onChange({ target: { value: ' \n\t\n' } })
  output = render()
  assert.equal(collectText(byId(output, 'dpd-exemptTools-error')).join(''), bundle.UI_zh.errExemptTools)
  assert.equal(findButtons(output, 'submit')[0].props.disabled, true, '豁免工具全空时禁用保存')
})

test('编辑模式、阈值、上限、豁免工具与自定义文案后累积为 dirty，可还原并清除消息', () => {
  const { first, render } = mountLive(readyForm())
  byId(first, 'dpd-mode').props.onChange({ target: { value: 'gate' } })
  let output = render()
  byId(output, 'dpd-thresholds-workCalls').props.onChange({ target: { value: '5' } })
  output = render()
  byId(output, 'dpd-thresholds-steps').props.onChange({ target: { value: '6' } })
  output = render()
  byId(output, 'dpd-thresholds-cooldownSteps').props.onChange({ target: { value: '2' } })
  output = render()
  byId(output, 'dpd-maxPromptsPerTurn').props.onChange({ target: { value: '4' } })
  output = render()
  byId(output, 'dpd-maxDeniesPerTurn').props.onChange({ target: { value: '5' } })
  output = render()
  byId(output, 'dpd-exemptTools').props.onChange({ target: { value: 'subagent\ncustom_tool' } })
  output = render()
  byId(output, 'dpd-reminderText').props.onChange({ target: { value: '自定义提醒 {{workCalls}}' } })
  output = render()
  byId(output, 'dpd-denyReasonTemplate').props.onChange({ target: { value: '拒绝 {{tool}}' } })
  output = render()
  assert.equal(byId(output, 'dpd-mode').props.value, 'gate')
  assert.equal(byId(output, 'dpd-thresholds-workCalls').props.value, '5')
  assert.equal(byId(output, 'dpd-thresholds-steps').props.value, '6')
  assert.equal(byId(output, 'dpd-thresholds-cooldownSteps').props.value, '2')
  assert.equal(byId(output, 'dpd-maxPromptsPerTurn').props.value, '4')
  assert.equal(byId(output, 'dpd-maxDeniesPerTurn').props.value, '5')
  assert.equal(byId(output, 'dpd-exemptTools').props.value, 'subagent\ncustom_tool')
  assert.equal(byId(output, 'dpd-reminderText').props.value, '自定义提醒 {{workCalls}}')
  assert.equal(byId(output, 'dpd-denyReasonTemplate').props.value, '拒绝 {{tool}}')
  assert.ok(collectText(output).join(' ').includes(bundle.UI_zh.dirty))
  assert.equal(findButtons(output, 'submit')[0].props.disabled, false)
  assert.equal(findButtons(output, 'button')[0].props.disabled, false)
  findButtons(output, 'button')[0].props.onClick()
  output = render()
  assert.equal(byId(output, 'dpd-mode').props.value, 'remind')
  assert.equal(byId(output, 'dpd-thresholds-workCalls').props.value, '8')
  assert.equal(byId(output, 'dpd-reminderText').props.value, '')
  assert.ok(collectText(output).join(' ').includes(bundle.UI_zh.noChange))
  assert.equal(findButtons(output, 'submit')[0].props.disabled, true)
})

test('保存提交 ops 与基线 revision，载荷只含可编辑字段且成功后更新基线并显示已保存', async () => {
  const sent = []
  const form = readyForm()
  // 模拟宿主：接受写入后把新快照推回，revision 递增、value 为规整后的配置
  form.mutate = async (ops, revision) => {
    sent.push({ ops, revision })
    form.state = { ...form.state, revision: revision + 1, value: ops[0].value }
    return true
  }
  const { first, render, loaded } = mountLive(form)
  let output = first
  byId(output, 'dpd-mode').props.onChange({ target: { value: 'gate' } })
  output = render()
  byId(output, 'dpd-thresholds-workCalls').props.onChange({ target: { value: ' 30 ' } })
  output = render()
  byId(output, 'dpd-thresholds-steps').props.onChange({ target: { value: '9' } })
  output = render()
  byId(output, 'dpd-thresholds-cooldownSteps').props.onChange({ target: { value: '0' } })
  output = render()
  byId(output, 'dpd-maxPromptsPerTurn').props.onChange({ target: { value: '10' } })
  output = render()
  byId(output, 'dpd-maxDeniesPerTurn').props.onChange({ target: { value: '0' } })
  output = render()
  byId(output, 'dpd-exemptTools').props.onChange({ target: { value: ' subagent \n\n team_task_create \n' } })
  output = render()
  byId(output, 'dpd-reminderText').props.onChange({ target: { value: '  自定义规则  ' } })
  output = render()
  byId(output, 'dpd-denyReasonTemplate').props.onChange({ target: { value: '拒绝 {{tool}}' } })
  output = render()
  await submit(output)
  output = render()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].revision, 3, '首次保存使用快照 revision')
  assert.deepEqual(sent[0].ops, [{
    op: 'set',
    path: [],
    value: {
      mode: 'gate',
      thresholds: { workCalls: 30, steps: 9, cooldownSteps: 0 },
      maxPromptsPerTurn: 10,
      maxDeniesPerTurn: 0,
      exemptTools: ['subagent', 'team_task_create'],
      reminderText: '  自定义规则  ',
      denyReasonTemplate: '拒绝 {{tool}}',
      requireTimelineSync: 'remind',
    },
  }])
  assert.equal(sent[0].ops[0].value.enabled, undefined)
  assert.equal(byId(output, 'dpd-thresholds-workCalls').props.value, '30', '保存后草稿规范化为数字字符串')
  assert.equal(byId(output, 'dpd-mode').props.value, 'gate')
  assert.equal(byId(output, 'dpd-exemptTools').props.value, 'subagent\nteam_task_create')
  assert.ok(collectText(output).join(' ').includes(loaded.bundle.UI_zh.saved))
  const message = findNodes(output, (node) => String(node.props?.className || '').includes('dpd-message-ok'))[0]
  assert.ok(message, '成功消息应带成功样式')
  assert.equal(message.props.role, 'status')
  assert.equal(message.props['aria-live'], 'polite')
  assert.equal(collectText(message).join(''), loaded.bundle.UI_zh.saved)
  assert.equal(findNodes(output, (node) => node.props && node.props.role === 'status' && collectText(node).join('') !== '').length, 1, '只应有一个非空 live region')
  assert.equal(findButtons(output, 'submit')[0].props.disabled, true, '保存后不再 dirty')
})

test('空白自定义文案保存为 null（内置模板）', async () => {
  const sent = []
  const form = readyForm()
  form.mutate = async (ops, revision) => { sent.push({ ops, revision }); return true }
  const { first, render } = mountLive(form)
  byId(first, 'dpd-reminderText').props.onChange({ target: { value: ' \n  ' } })
  let output = render()
  await submit(output)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].ops[0].value.reminderText, null)
  assert.equal(sent[0].ops[0].value.denyReasonTemplate, null)
})

test('dirty 期间宿主 revision 前进时仍用本地基线 revision 保存', async () => {
  const sent = []
  const form = readyForm()
  form.mutate = async (_ops, revision) => { sent.push(revision); return true }
  const { first, render, props } = mountLive(form)
  byId(first, 'dpd-maxPromptsPerTurn').props.onChange({ target: { value: '4' } })
  let output = render()
  // 宿主快照被其他修改推到 revision=7；dirty 期间采纳 effect 应提前返回并保留草稿
  props.form = { ...form, state: { ...form.state, revision: 7, value: { ...form.state.value, mode: 'gate' } } }
  output = render()
  assert.equal(byId(output, 'dpd-maxPromptsPerTurn').props.value, '4', 'dirty 时保留本地草稿')
  assert.equal(byId(output, 'dpd-mode').props.value, 'remind', '不采纳宿主新值覆盖本地')
  await submit(output)
  assert.deepEqual(sent, [3], '保存应使用本地基线对应的 revision=3')
})

test('保存被拒绝（accepted=false）显示 saveFailed 且保持草稿与 dirty', async () => {
  const form = readyForm()
  let calls = 0
  form.mutate = async () => { calls += 1; return false }
  const { first, render, loaded } = mountLive(form)
  byId(first, 'dpd-mode').props.onChange({ target: { value: 'gate' } })
  let output = render()
  await submit(output)
  output = render()
  const msg = findNodes(output, (node) => node.props && node.props.role === 'alert')[0]
  assert.ok(msg, '拒绝应以 alert 提示')
  assert.equal(collectText(msg).join(' '), loaded.bundle.UI_zh.saveFailed)
  assert.equal(msg.props['aria-live'], 'assertive')
  assert.equal(byId(output, 'dpd-mode').props.value, 'gate', '草稿保留')
  assert.equal(findButtons(output, 'submit')[0].props.disabled, false, 'busy 已解除且仍 dirty 可再次保存')
  // 还原后清除错误消息并回到基线
  findButtons(output, 'button')[0].props.onClick()
  output = render()
  assert.equal(byId(output, 'dpd-mode').props.value, 'remind')
  assert.equal(findNodes(output, (node) => node.props && node.props.role === 'alert').length, 0)
  assert.equal(findNodes(output, (node) => String(node.props?.className || '').includes('dpd-message')).length, 1, '消息节点应常驻')
  assert.equal(findNodes(output, (node) => node.props && node.props['aria-live'] && collectText(node).join('') !== '').length, 1)
  assert.equal(calls, 1)
})

test('mutate 抛错时显示 saveRejected 与错误详情并解除 busy', async () => {
  const form = readyForm()
  form.mutate = async () => { throw new Error('磁盘只读') }
  const { first, render, loaded } = mountLive(form)
  byId(first, 'dpd-mode').props.onChange({ target: { value: 'gate' } })
  let output = render()
  await submit(output)
  output = render()
  const msg = findNodes(output, (node) => node.props && node.props.role === 'alert')[0]
  assert.ok(msg, '异常应以 alert 提示')
  assert.equal(collectText(msg).join(' '), loaded.bundle.UI_zh.saveRejected + '磁盘只读')
  assert.equal(byId(output, 'dpd-mode').props.value, 'gate', '失败后草稿保留')
  assert.equal(findButtons(output, 'submit')[0].props.disabled, false)
})

test('保存进行中 busy 禁用保存与还原，重复提交不再触发 mutate', async () => {
  let resolveMutate
  const form = readyForm()
  let calls = 0
  form.mutate = () => { calls += 1; return new Promise((resolve) => { resolveMutate = resolve }) }
  const { first, render, loaded } = mountLive(form)
  byId(first, 'dpd-mode').props.onChange({ target: { value: 'gate' } })
  let output = render()
  await submit(output)
  output = render()
  assert.equal(calls, 1)
  assert.equal(findButtons(output, 'submit')[0].props.disabled, true)
  assert.equal(findButtons(output, 'button')[0].props.disabled, true)
  assert.ok(collectText(output).join(' ').includes(loaded.bundle.UI_zh.saving))
  // 保存中再次提交不应重复调用
  await submit(output)
  assert.equal(calls, 1)
  resolveMutate(true)
  await new Promise((resolve) => setImmediate(resolve))
  output = render()
  assert.ok(collectText(output).join(' ').includes(loaded.bundle.UI_zh.saved))
})

test('保存 resolve 后宿主下一 tick 才推新快照：立即渲染不回退旧值，收到新快照后再对齐', async () => {
  const sent = []
  const form = readyForm()
  let pendingSave = null
  form.mutate = (ops, revision) => {
    sent.push({ ops, revision })
    return new Promise((resolve) => { pendingSave = { resolve, ops, revision } })
  }
  const { first, render, loaded } = mountLive(form)
  byId(first, 'dpd-mode').props.onChange({ target: { value: 'gate' } })
  let output = render()
  findNodes(output, (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(sent.length, 1)
  assert.equal(sent[0].revision, 3)
  // mutate 已成功 resolve，但宿主 form.state 尚未推进，仍是旧 revision=3 与旧值
  pendingSave.resolve(true)
  await Promise.resolve()
  await Promise.resolve()
  output = render()
  assert.equal(byId(output, 'dpd-mode').props.value, 'gate', 'resolve 后不得用旧快照回退草稿')
  assert.ok(collectText(output).join(' ').includes(loaded.bundle.UI_zh.saved), '已提示保存成功')
  assert.equal(byId(output, 'dpd-maxPromptsPerTurn').props.disabled, false, '保存成功后不再 dirty，可继续编辑')
  // 下一 tick 宿主推来新快照：revision 前进到 4，值对齐为已提交值
  form.state = { ...form.state, revision: 4, value: pendingSave.ops[0].value }
  output = render()
  assert.equal(byId(output, 'dpd-mode').props.value, 'gate')
  assert.ok(collectText(output).join(' ').includes(loaded.bundle.UI_zh.saved))
  // 再编辑并保存应使用新快照 revision=4
  byId(output, 'dpd-maxPromptsPerTurn').props.onChange({ target: { value: '4' } })
  output = render()
  findNodes(output, (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(sent.length, 2)
  assert.equal(sent[1].revision, 4, '收到新快照后应以新 revision 提交')
  pendingSave.resolve(true)
  await Promise.resolve()
  await Promise.resolve()
  output = render()
  assert.equal(byId(output, 'dpd-maxPromptsPerTurn').props.value, '4')
})

test('非 dirty 时采纳宿主新快照，保存后第二次编辑以新 revision 再提交', async () => {
  const sent = []
  const form = readyForm()
  form.mutate = async (ops, revision) => {
    sent.push(revision)
    form.state = { ...form.state, revision: revision + 1, value: ops[0].value }
    return true
  }
  const { first, render } = mountLive(form)
  let output = first
  // 未做任何编辑时宿主推来新快照：应采纳其值作为新基线
  form.state = { ...form.state, revision: 7, value: { ...form.state.value, mode: 'gate' } }
  output = render()
  assert.equal(byId(output, 'dpd-mode').props.value, 'gate')
  byId(output, 'dpd-mode').props.onChange({ target: { value: 'off' } })
  output = render()
  await submit(output)
  output = render()
  assert.equal(sent.length, 1)
  assert.equal(sent[0], 7)
  // 接受后 rev 变为 8；再次编辑应拿新 revision=8
  byId(output, 'dpd-maxPromptsPerTurn').props.onChange({ target: { value: '5' } })
  output = render()
  await submit(output)
  output = render()
  assert.deepEqual(sent, [7, 8], '第二次保存跟随复位后的新快照 revision')
  assert.ok(collectText(output).join(' ').includes(bundle.UI_zh.saved))
})

test('同一 tick 连续两次 onSubmit 只触发一次 mutate，保存中还原被忽略', async () => {
  let calls = 0
  let release = null
  const form = readyForm()
  form.mutate = () => {
    calls += 1
    return new Promise((resolve) => { release = resolve })
  }
  const { first, render, loaded } = mountLive(form)
  byId(first, 'dpd-mode').props.onChange({ target: { value: 'gate' } })
  const output = render()
  const formNode = findNodes(output, (node) => node.type === 'form')[0]
  // 不重新 render，直接在同一份输出上连续提交两次
  formNode.props.onSubmit({ preventDefault() {} })
  formNode.props.onSubmit({ preventDefault() {} })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls, 1, '同步锁应只放行一次提交')
  assert.ok(typeof release === 'function')
  let mid = render()
  assert.equal(findButtons(mid, 'submit')[0].props.disabled, true)
  // 保存进行中调用还原应被忽略，草稿保持不变
  findButtons(mid, 'button')[0].props.onClick()
  mid = render()
  assert.equal(byId(mid, 'dpd-mode').props.value, 'gate', '保存中还原应被忽略')
  release(true)
  await new Promise((resolve) => setImmediate(resolve))
  const final = render()
  assert.equal(calls, 1)
  assert.ok(collectText(final).join(' ').includes(loaded.bundle.UI_zh.saved), '最终应为已保存状态')
  assert.equal(findNodes(final, (node) => node.props?.role === 'alert').length, 0)
  assert.ok(findNodes(final, (node) => String(node.props?.className || '').includes('dpd-message-ok'))[0], '成功消息节点应恢复为成功样式')
})

test('提交时非法草稿被 guard 拦截，不调用 mutate', async () => {
  let calls = 0
  const form = readyForm()
  form.mutate = async () => { calls += 1; return true }
  const { first, render } = mountLive(form)
  byId(first, 'dpd-thresholds-steps').props.onChange({ target: { value: '-2' } })
  let output = render()
  // 即使绕过 disabled 直接触发表单 submit，也应由内部 guard 拦截
  await submit(output)
  assert.equal(calls, 0)
  assert.equal(findButtons(output, 'submit')[0].props.disabled, true)
})

test('双实例同时挂载时控件 id 全局唯一，aria-describedby 只指向本实例', () => {
  const rt = createRuntime()
  const loaded = loadBundle(rt.React)
  const formA = readyForm()
  const formB = readyForm({ revision: 9 })
  const propsA = { t: realT(loaded.bundle.UI_zh), view: 'page', form: formA }
  const propsB = { t: realT(loaded.bundle.UI_en), view: 'page', form: formB }
  const renderPair = () => [
    rt.renderWith('a', rt.React.createElement(loaded.registered, propsA)),
    rt.renderWith('b', rt.React.createElement(loaded.registered, propsB)),
  ]
  let pair = renderPair()
  for (let round = 0; round < 6; round += 1) {
    const ran = rt.flush()
    pair = renderPair()
    if (ran === 0) break
  }
  const collectIds = (out) => findNodes(out, (node) => typeof node.props?.id === 'string').map((node) => node.props.id)
  for (const [label, out] of [['A', pair[0]], ['B', pair[1]]]) {
    const ids = collectIds(out)
    assert.ok(ids.length >= 12, `${label} 实例应渲染完整控件`)
    assert.equal(new Set(ids).size, ids.length, `${label} 实例内 id 应唯一`)
    const ownIds = new Set(ids)
    for (const node of findNodes(out, (n) => n.props && typeof n.props['aria-describedby'] === 'string')) {
      for (const ref of node.props['aria-describedby'].split(' ')) {
        assert.ok(ownIds.has(ref), `${label} 实例 aria-describedby 引用 ${ref} 应落在本实例内`)
        assert.equal(findNodes(out, (n) => n.props && n.props.id === ref).length, 1)
      }
    }
  }
  const all = [...collectIds(pair[0]), ...collectIds(pair[1])]
  assert.equal(new Set(all).size, all.length, '两个实例的控件 id 不得重复')
  assert.notEqual(byId(pair[0], 'dpd-mode').props.id, byId(pair[1], 'dpd-mode').props.id)
})

test('CSS 主题化：dpd- 前缀、无外部资源、使用 --dsw- 令牌并含深色覆盖', () => {
  const css = bundle.__internals.CSS
  assert.ok(typeof css === 'string' && css.length > 500)
  assert.ok(!/@import/i.test(css), '不得使用 @import')
  assert.ok(!/url\(/i.test(css), '不得引用外部资源 url()')
  assert.ok(!/https?:\/\//.test(css), '不得包含远程地址')
  for (const raw of css.split('\n')) {
    const line = raw.trim()
    if (line === '' || line.startsWith('/*')) continue
    const selectorPart = line.slice(0, line.indexOf('{'))
    for (const match of selectorPart.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
      assert.ok(match[1].startsWith('dpd-'), `类名 ${match[1]} 应使用 dpd- 前缀`)
    }
  }
  assert.match(css, /body\[data-ds-dark-theme\] \.dpd-input/)
  assert.match(css, /body\[data-ds-dark-theme\] \.dpd-textarea/)
  assert.ok(css.includes('--dsw-specific-input-major'))
  assert.ok(css.includes('--dsw-focus-ring-color') && css.includes('--dsw-focus-ring-width'))
  assert.ok(css.includes('::placeholder'))
  for (const match of css.matchAll(/var\((--[a-z0-9-]+)/g)) {
    assert.ok(match[1].startsWith('--dsw-'), `自定义属性 ${match[1]} 应使用 --dsw- 令牌`)
  }
  assert.equal((css.match(/\{/g) || []).length, (css.match(/\}/g) || []).length, '花括号应成对')
})

test('缺少 react 时 bundle factory 仍可加载但 apply 不注册任何东西', () => {
  const broken = captured.factory(() => { throw new Error('react missing') })
  let localeCalls = 0
  let slotCalls = 0
  assert.doesNotThrow(() => broken.apply({
    effect: (factory) => factory(),
    locale: { register: () => { localeCalls += 1; return () => {} } },
    slots: { inject: () => { slotCalls += 1 }, register: () => () => {} },
  }))
  assert.equal(localeCalls, 0)
  assert.equal(slotCalls, 0)
})
