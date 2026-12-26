import test from 'node:test'
import assert from 'node:assert/strict'
import { createPlugin, gateActive, SOURCE_KIND } from '../lib/index.js'

/** 构造记录监听器的最小 ctx 替身（waterfall：每个 listener 接收 (payload, next)）。 */
function makeCtx() {
  const listeners = new Map()
  const infos = []
  const warns = []
  const ctx = {
    on(event, fn) {
      const list = listeners.get(event) ?? []
      list.push(fn)
      listeners.set(event, list)
      return () => {}
    },
    logger: { info: (...a) => infos.push(a.join(' ')), warn: (...a) => warns.push(a.join(' ')), error() {} },
  }
  return { ctx, listeners, infos, warns }
}

/** 顺序执行 waterfall：args 为监听器参数，末尾追加 next()。 */
async function runWaterfall(list, args, base) {
  let index = 0
  const next = async () => index < list.length ? list[index++](...args, next) : base
  return next()
}

function setup(config = {}, downstream = { kind: 'enter', messages: [] }, deps = {}) {
  const { ctx, listeners, infos, warns } = makeCtx()
  createPlugin(deps).apply(ctx, config)
  const preStep = (payload, base = downstream) => runWaterfall(listeners.get('agent/pre-step') ?? [], [payload], base)
  const post = (execOrPayload, result, base = { kind: 'accept' }) => {
    if (execOrPayload && typeof execOrPayload === 'object' && 'exec' in execOrPayload && result === undefined) {
      const { exec: execArg, result: resultArg = {}, kind } = execOrPayload
      return runWaterfall(listeners.get('tools/post-execute') ?? [], [execArg, resultArg], kind ? { kind } : base)
    }
    return runWaterfall(listeners.get('tools/post-execute') ?? [], [execOrPayload, result ?? {}], base)
  }
  const pre = (exec, base = { kind: 'allow' }) => runWaterfall(listeners.get('tools/pre-execute') ?? [], [exec], base)
  return { ctx, listeners, infos, warns, preStep, post, pre }
}

function makeAgent(origin = 'root') {
  const session = { header: { origin } }
  return { session }
}
const root = makeAgent('root')
const child = makeAgent('subagent')
const userMsg = (id = 'u1') => ({ role: 'user', id, source: { kind: 'user' }, content: [{ type: 'text', text: 'do it' }] })
const notice = (id = 'n1') => ({ role: 'assistant', id, content: [{ type: 'text', text: 'hi' }] })
const prePayload = (turn, messages = [notice()], extra = {}) => ({ agent: root, turn, messages, signal: { aborted: false }, ...extra })
const exec = (name, extra = {}) => ({ name, callId: 'c-' + name + Math.random().toString(36).slice(2, 7), agent: root, parent: undefined, signal: { aborted: false }, ...extra })
const postPayload = (execArg, result = {}, extra = {}) => ({ exec: execArg, result, ...extra })

test('remind 模式不注册 tools/pre-execute，gate 且上限>0 才注册', () => {
  const a = setup({ mode: 'remind', maxDeniesPerTurn: 3 })
  assert.equal(a.listeners.has('tools/pre-execute'), false)
  const b = setup({ mode: 'off' })
  assert.equal(b.listeners.has('tools/pre-execute'), false)
  const c = setup({ mode: 'gate', enabled: false })
  assert.equal(c.listeners.has('tools/pre-execute'), false)
  const d = setup({ mode: 'gate', maxDeniesPerTurn: 0 })
  assert.equal(d.listeners.has('tools/pre-execute'), false)
  const e = setup({ mode: 'gate', maxDeniesPerTurn: 2 })
  assert.equal(e.listeners.has('tools/pre-execute'), true)
  assert.equal(gateActive({ enabled: true, mode: 'gate', maxDeniesPerTurn: 1 }), true)
})

test('累计 8 次非豁免调用后，下一步 pre-step 注入 user-role notice，source 与冻结正确', async () => {
  const seen = []
  const s = setup({}, undefined, { createUserMessage: (input) => { const m = Object.freeze({ ...input, role: 'user', id: 'fixed-id' }); seen.push(m); return m } })
  let r = await s.preStep(prePayload(1, [notice()]))
  for (let i = 0; i < 7; i++) await s.post(postPayload(exec('ops_bash')))
  r = await s.preStep(prePayload(1, [notice()]))
  assert.equal(r.messages.length, 0)
  await s.post(postPayload(exec('ops_bash')))
  r = await s.preStep(prePayload(1, [notice()]))
  assert.equal(r.kind, 'enter')
  assert.equal(r.messages.length, 1)
  const msg = r.messages[0]
  assert.equal(msg.role, 'user')
  assert.equal(msg.source.kind, SOURCE_KIND)
  assert.equal(msg.source.form, 'notice')
  assert.ok(msg.source.summary.length <= 120)
  assert.equal(msg.content[0].type, 'text')
  assert.match(msg.content[0].text, /8/)
})

test('默认内置 notice 正文为 5 行、每行 ≤120 字，并保留下游 decision 其余字段', async () => {
  const s = setup()
  const base = { kind: 'enter', messages: [{ role: 'assistant', id: 'keep' }], extra: 'kept' }
  await s.preStep(prePayload(1, [notice()]), base)
  for (let i = 0; i < 8; i++) await s.post(postPayload(exec('ops_bash')))
  const r = await s.preStep(prePayload(1, [notice()]), base)
  assert.equal(r.extra, 'kept')
  assert.equal(r.messages.length, 2)
  assert.equal(r.messages[0].id, 'keep')
  const text = r.messages[1].content[0].text
  const lines = text.split('\n')
  assert.equal(lines.length, 5, `lines=${lines.length}`)
  for (const line of lines) assert.ok(line.length <= 120, `line len ${line.length}: ${line}`)
})

test('子代理会话永不注入、永不计数、永不拒绝', async () => {
  const s = setup({ mode: 'gate', maxPromptsPerTurn: 2 })
  const childAgent = child
  const pay = { agent: childAgent, turn: 1, messages: [], signal: { aborted: false } }
  for (let i = 0; i < 12; i++) await s.post({ exec: { name: 'ops_bash', callId: 'x' + i, agent: childAgent, parent: {}, signal: { aborted: false } }, result: {}, kind: 'accept' })
  const r = await s.preStep(pay)
  assert.equal(r.messages.length, 0)
  const d = await s.pre({ name: 'ops_bash', callId: 'y', agent: childAgent, parent: {}, signal: { aborted: false } })
  assert.equal(d.kind, 'allow')
})

test('顶层 run_code 容器不计数且 gate 永不拒绝；PTC 嵌套非豁免调用在阈值后拒绝', async () => {
  const s = setup({ mode: 'gate' })
  for (let i = 0; i < 10; i++) await s.post(postPayload(exec('run_code')))
  const top = await s.pre({ name: 'run_code', callId: 'top1', agent: root, parent: undefined, signal: { aborted: false } })
  assert.equal(top.kind, 'allow')
  for (let i = 0; i < 8; i++) await s.post(postPayload(exec('ops_bash', { parent: { id: 1 } })))
  const denied = await s.pre({ name: 'tools.ops_bash', callId: 'nested1', agent: root, parent: { id: 1 }, signal: { aborted: false } })
  assert.equal(denied.kind, 'deny')
  assert.match(denied.reason, /8 次/)
  assert.match(denied.reason, /本次调用（tools\.ops_bash）未执行/)
  assert.match(denied.reason, /派发所需信息尚未取得/)
  assert.match(denied.reason, /subagent/)
})

test('被拒绝调用在 post-execute 命中 deniedCallIds 后不增加 workCalls 且移出集合', async () => {
  const s = setup({ mode: 'gate', thresholds: { cooldownSteps: 0 }, maxPromptsPerTurn: 5 })
  for (let i = 0; i < 8; i++) await s.post(postPayload(exec('ops_bash', { parent: {} })))
  const denied = await s.pre({ name: 'ops_bash', callId: 'deny-call-1', agent: root, parent: {}, signal: { aborted: false } })
  assert.equal(denied.kind, 'deny')
  // 宿主的 tools/post-execute 仍会走到，默认 accept 且 isError=true
  await s.post(postPayload(exec('ops_bash', { callId: 'deny-call-1', parent: {} }), { isError: true }))
  // 计数仍为 8：pre-step 提醒正文第一行应精确显示「本轮已统计 8 次」而非 9
  const r = await s.preStep(prePayload(1, [notice()]))
  assert.equal(r.messages.length, 1)
  assert.match(r.messages[0].content[0].text, /本轮已统计 8 次非豁免工具调用/)
  // 同一 callId 第二次 post 不被跳过（已移出）——避免陈旧 id 永久抑制计数；随后提醒正文计数变为 9
  await s.post(postPayload(exec('ops_bash', { callId: 'deny-call-1', parent: {} }), { isError: true }))
  const r2 = await s.preStep(prePayload(1, [notice()]))
  assert.match(r2.messages[0].content[0].text, /本轮已统计 9 次非豁免工具调用/)
})

test('成功派发后本轮不再提醒、不再门禁；失败的 subagent 与 team_task_create 不置 dispatched', async () => {
  const s = setup({ mode: 'gate' })
  await s.preStep(prePayload(1, [notice()]))
  for (let i = 0; i < 8; i++) await s.post(postPayload(exec('ops_bash')))
  // team_task_create 豁免且不置 dispatched
  await s.post(postPayload(exec('team_task_create')))
  let r = await s.preStep(prePayload(1, [notice()]))
  assert.equal(r.messages.length, 1, 'team_task_create 不应视作已派发')
  // 失败的 subagent 不置 dispatched
  await s.post(postPayload(exec('subagent', { parent: {} }), { isError: true }))
  const d1 = await s.pre({ name: 'ops_bash', callId: 'g1', agent: root, parent: {}, signal: { aborted: false } })
  assert.equal(d1.kind, 'deny')
  // 成功的嵌套 subagent 置 dispatched
  await s.post(postPayload(exec('tools.subagent', { parent: {} }), { isError: false }))
  const d2 = await s.pre({ name: 'ops_bash', callId: 'g2', agent: root, parent: {}, signal: { aborted: false } })
  assert.equal(d2.kind, 'allow')
  // 下一 pre-step 不再提醒（已提醒次数已达 1，但 dispatched 阻断）
  r = await s.preStep(prePayload(1, [notice()]))
  assert.equal(r.messages.length, 0)
})

test('gate 每 turn 拒绝次数达到 maxDeniesPerTurn 后放行（上限降级）', async () => {
  const s = setup({ mode: 'gate', maxDeniesPerTurn: 2 })
  for (let i = 0; i < 8; i++) await s.post(postPayload(exec('ops_bash', { parent: {} })))
  for (let i = 0; i < 2; i++) {
    const d = await s.pre({ name: 'ops_bash', callId: 'd' + i, agent: root, parent: {}, signal: { aborted: false } })
    assert.equal(d.kind, 'deny')
  }
  const third = await s.pre({ name: 'ops_bash', callId: 'd3', agent: root, parent: {}, signal: { aborted: false } })
  assert.equal(third.kind, 'allow')
})

test('Native 预设下无 run_code 容器：顶层非豁免调用同样被拒，豁免调用放行', async () => {
  const s = setup({ mode: 'gate' })
  for (let i = 0; i < 8; i++) await s.post(postPayload(exec('ops_bash')))
  const topOps = await s.pre({ name: 'ops_bash', callId: 'n1', agent: root, parent: undefined, signal: { aborted: false } })
  assert.equal(topOps.kind, 'deny')
  const topSub = await s.pre({ name: 'subagent', callId: 'n2', agent: root, parent: undefined, signal: { aborted: false } })
  assert.equal(topSub.kind, 'allow')
})

test('热更新：已注册 handler 读到 enabled=false / mode=remind / maxDeniesPerTurn=0 时放行', async () => {
  const cfg = { enabled: true, mode: 'gate', maxDeniesPerTurn: 3 }
  const reactive = { get: () => cfg }
  const s = setup(reactive)
  for (let i = 0; i < 8; i++) await s.post(postPayload(exec('ops_bash', { parent: {} })))
  cfg.enabled = false
  let d = await s.pre({ name: 'ops_bash', callId: 'h1', agent: root, parent: {}, signal: { aborted: false } })
  assert.equal(d.kind, 'allow')
  cfg.enabled = true; cfg.mode = 'remind'
  d = await s.pre({ name: 'ops_bash', callId: 'h2', agent: root, parent: {}, signal: { aborted: false } })
  assert.equal(d.kind, 'allow')
  cfg.mode = 'gate'; cfg.maxDeniesPerTurn = 0
  d = await s.pre({ name: 'ops_bash', callId: 'h3', agent: root, parent: {}, signal: { aborted: false } })
  assert.equal(d.kind, 'allow')
})

test('off 模式不注入提醒；enabled=false 不计数不注入', async () => {
  const off = setup({ mode: 'off' })
  await off.preStep(prePayload(1, [notice()]))
  for (let i = 0; i < 12; i++) await off.post(postPayload(exec('ops_bash')))
  let r = await off.preStep(prePayload(1, [notice()]))
  assert.equal(r.messages.length, 0)
  const disabled = setup({ enabled: false })
  await disabled.preStep(prePayload(1, [notice()]))
  for (let i = 0; i < 12; i++) await disabled.post(postPayload(exec('ops_bash')))
  r = await disabled.preStep(prePayload(1, [notice()]))
  assert.equal(r.messages.length, 0)
})

test('turn 变化与新用户消息重置统计；同一条用户消息重复出现不重复重置', async () => {
  const s = setup()
  await s.preStep(prePayload(1, [userMsg('u1')]))
  for (let i = 0; i < 8; i++) await s.post(postPayload(exec('ops_bash')))
  let r = await s.preStep(prePayload(1, [userMsg('u1')]))
  assert.equal(r.messages.length, 1)
  // 同一消息继续出现：不重置，workCalls 仍 8 但冷却未到（steps 2, lastPromptStep 2）
  r = await s.preStep(prePayload(1, [userMsg('u1')]))
  assert.equal(r.messages.length, 0)
  // 新 turn：重置
  r = await s.preStep(prePayload(2, [userMsg('u2')]))
  assert.equal(r.messages.length, 0)
  // 新一轮计数器：再 7 次不触发
  for (let i = 0; i < 7; i++) await s.post(postPayload(exec('ops_bash')))
  r = await s.preStep(prePayload(2, [notice()]))
  assert.equal(r.messages.length, 0)
  await s.post(postPayload(exec('ops_bash')))
  r = await s.preStep(prePayload(2, [notice()]))
  assert.equal(r.messages.length, 1)
})

test('冷却与每 turn 提醒上限生效', async () => {
  const s = setup({ maxPromptsPerTurn: 2 })
  await s.preStep(prePayload(1, [notice()]))
  for (let i = 0; i < 8; i++) await s.post(postPayload(exec('ops_bash')))
  let r = await s.preStep(prePayload(1, [notice()]))
  assert.equal(r.messages.length, 1)
  // steps 现在 2；cooldown 4 步，再走 3 步仍不提醒
  for (let i = 0; i < 3; i++) { r = await s.preStep(prePayload(1, [notice()])); assert.equal(r.messages.length, 0) }
  // 第 4 步后提醒第二次
  r = await s.preStep(prePayload(1, [notice()]))
  assert.equal(r.messages.length, 1)
  // 第二次后即使再过冷却也不再提醒（上限 2）
  for (let i = 0; i < 6; i++) r = await s.preStep(prePayload(1, [notice()]))
  assert.equal(r.messages.length, 0)
})

test('子代理会话的 pre-step 不注入', async () => {
  const s = setup()
  const pay = { agent: child, turn: 1, messages: [], signal: { aborted: false } }
  for (let i = 0; i < 8; i++) await s.post({ exec: { name: 'ops_bash', callId: 'z' + i, agent: root, parent: {}, signal: { aborted: false } }, result: {}, kind: 'accept' })
  const r = await s.preStep({ ...pay, agent: child })
  assert.equal(r.messages.length, 0)
})

test('下游 pre-step 返回非 enter 或 signal 已取消时不注入也不计步', async () => {
  const s = setup()
  let r = await s.preStep(prePayload(1, [notice()]), { kind: 'skip', messages: [] })
  assert.equal(r.kind, 'skip')
  r = await s.preStep(prePayload(1, [notice()], { signal: { aborted: true } }))
  assert.equal(r.messages.length, 0)
})

test('记录日志不抛出且 post-execute 不改写 decision 引用', async () => {
  const s = setup()
  const base = { kind: 'accept', value: { ok: true } }
  const out = await s.post(postPayload(exec('ops_bash')), {}, base)
  assert.equal(out, base)
  assert.equal(s.warns.length, 0)
})
