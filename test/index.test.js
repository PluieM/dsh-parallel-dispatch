import test from 'node:test'
import assert from 'node:assert/strict'
import { createPlugin, gateActive, syncGateActive, SOURCE_KIND } from '../lib/index.js'
import { TIMELINE_SYNC_SUMMARY } from '../lib/text.js'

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
  assert.ok(!text.includes('AGENTS.md'), '默认提醒不应引用特定工作区文件')
  assert.ok(!text.includes('第八节'), '默认提醒不应引用特定章节')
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
  assert.match(denied.reason, /若当前任务不适合并行派发/)
  assert.match(denied.reason, /项目规则另有规定/)
  assert.match(denied.reason, /subagent/)
  assert.ok(!denied.reason.includes('AGENTS.md'), '内置拒绝理由不应引用特定工作区文件')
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


/* ===================== Timeline 写回同步（requireTimelineSync） ===================== */

const settledNotice = (id, sender = 'child-session-1') => ({
  role: 'user', id, source: { kind: 'subagent-settled', form: 'notice', summary: '子代理已结束', senderSessionId: sender, stopReason: 'completed' },
})
/** 构造一条成功的 timeline_tasks 根代理调用结果（post 用）。 */
const timelineTasksOk = (s) => s.post(postPayload(exec('timeline_tasks', { parent: {} }), { isError: false }))

test('requireTimelineSync：enabled 且 gate 才注册 pre-execute（与主门禁独立）', () => {
  assert.equal(syncGateActive({ enabled: true, requireTimelineSync: 'gate' }), true)
  assert.equal(syncGateActive({ enabled: false, requireTimelineSync: 'gate' }), false)
  assert.equal(syncGateActive({ enabled: true, requireTimelineSync: 'remind' }), false)
  assert.equal(syncGateActive({ enabled: true, requireTimelineSync: 'off' }), false)
  // 主模式 remind/off 时，仅同步 gate 也会注册 pre-execute
  assert.equal(setup({ mode: 'remind', requireTimelineSync: 'gate' }).listeners.has('tools/pre-execute'), true)
  assert.equal(setup({ mode: 'off', requireTimelineSync: 'gate' }).listeners.has('tools/pre-execute'), true)
  // 主门禁 gate 但同步为 remind：注册来自主门禁
  assert.equal(setup({ mode: 'gate', requireTimelineSync: 'remind' }).listeners.has('tools/pre-execute'), true)
  // 两者都非 gate：不注册
  assert.equal(setup({ mode: 'remind', requireTimelineSync: 'remind' }).listeners.has('tools/pre-execute'), false)
  assert.equal(setup({ mode: 'gate', maxDeniesPerTurn: 0, requireTimelineSync: 'gate', enabled: false }).listeners.has('tools/pre-execute'), false)
})

test('默认 remind：成功用过 timeline_tasks 后收到 subagent-settled 通知，下一步注入同步提醒且只提醒一次', async () => {
  const s = setup({})
  await s.preStep(prePayload(1, [notice()]))
  // 尚未用过 timeline_tasks：不提醒
  let r = await s.preStep(prePayload(1, [notice(), settledNotice('st-1')]))
  assert.equal(r.messages.length, 0, '未用过 timeline 不提醒')
  await timelineTasksOk(s)
  r = await s.preStep(prePayload(1, [settledNotice('st-2')]))
  assert.equal(r.messages.length, 1)
  const msg = r.messages[0]
  assert.equal(msg.role, 'user')
  assert.equal(msg.source.kind, SOURCE_KIND)
  assert.equal(msg.source.form, 'notice')
  assert.equal(msg.source.summary, TIMELINE_SYNC_SUMMARY)
  assert.match(msg.content[0].text, /子代理完成提醒：本轮有 1 个子代理已结束，其结果尚未写回 Timeline。/)
  assert.match(msg.content[0].text, /timeline_tasks/)
  // 同一批已提醒一次：下一步不再提醒
  r = await s.preStep(prePayload(1, [notice()]))
  assert.equal(r.messages.length, 0)
})

test('多条通知累加 pending；同一批只提醒一次，不占主提醒配额（主提醒仍可注入）', async () => {
  const s = setup({ thresholds: { workCalls: 1, steps: 1, cooldownSteps: 0 }, maxPromptsPerTurn: 1 })
  await timelineTasksOk(s)
  await s.post(postPayload(exec('ops_bash')))
  // 同一批两条 settled -> pending=2；同时主提醒条件满足：两条通知同时注入
  let r = await s.preStep(prePayload(1, [settledNotice('a', 'c-a'), settledNotice('b', 'c-b')]))
  const syncMsgs = r.messages.filter((m) => m.source?.summary === TIMELINE_SYNC_SUMMARY)
  const mainMsgs = r.messages.filter((m) => m.source?.kind === SOURCE_KIND && m.source.summary !== TIMELINE_SYNC_SUMMARY)
  assert.equal(syncMsgs.length, 1, '同步提醒一条')
  assert.equal(mainMsgs.length, 1, '主提醒一条（未被同步提醒占用配额）')
  assert.match(syncMsgs[0].content[0].text, /有 2 个子代理已结束/)
  assert.equal(syncMsgs[0].source.form, 'notice')
  // 下一批再来一条 settled：pending=3, consumed=1 -> 再提醒一次（显示 3）
  r = await s.preStep(prePayload(1, [settledNotice('c', 'c-c')]))
  const again = r.messages.filter((m) => m.source?.summary === TIMELINE_SYNC_SUMMARY)
  assert.equal(again.length, 1)
  assert.match(again[0].content[0].text, /有 3 个子代理已结束/)
  // 主提醒配额为 1，早已用尽：后续不再出现主提醒，但同步提醒仍独立
  r = await s.preStep(prePayload(1, [settledNotice('d', 'c-d')]))
  assert.equal(r.messages.filter((m) => m.source?.summary !== TIMELINE_SYNC_SUMMARY).length, 0)
  assert.equal(r.messages.filter((m) => m.source?.summary === TIMELINE_SYNC_SUMMARY).length, 1)
})

test('成功调用 timeline_tasks 后清除 pending 与已消费计数：不再提醒，后续新结算重新提醒', async () => {
  const s = setup({})
  await timelineTasksOk(s)
  let r = await s.preStep(prePayload(1, [settledNotice('s1')]))
  assert.equal(r.messages.length, 1)
  await timelineTasksOk(s)
  r = await s.preStep(prePayload(1, [notice()]))
  assert.equal(r.messages.length, 0, '写回后不再提醒')
  // 新的结算通知到来：再次提醒
  r = await s.preStep(prePayload(1, [settledNotice('s2')]))
  assert.equal(r.messages.length, 1)
  assert.match(r.messages[0].content[0].text, /有 1 个子代理已结束/)
})

test('失败的 timeline_tasks 不清除 pending（isError:true 仍提醒）', async () => {
  const s = setup({})
  await timelineTasksOk(s)
  let r = await s.preStep(prePayload(1, [settledNotice('s1')]))
  assert.equal(r.messages.length, 1)
  // 先加第二次 pending 后再失败调用：不清除
  r = await s.preStep(prePayload(1, [settledNotice('s2'), notice()]))
  await s.post(postPayload(exec('timeline_tasks', { parent: {} }), { isError: true }))
  // consumed=2, pending=2 -> 不再提醒（同批已提醒完）
  r = await s.preStep(prePayload(1, [notice()]))
  assert.equal(r.messages.length, 0)
  // 新一批结算使 pending=3, consumed=2 -> 提醒（说明失败调用未清零）
  r = await s.preStep(prePayload(1, [settledNotice('s3')]))
  assert.equal(r.messages.length, 1)
  assert.match(r.messages[0].content[0].text, /有 3 个子代理已结束/)
})

test('requireTimelineSync: off 不注入同步提醒；主提醒仍正常工作', async () => {
  const s = setup({ requireTimelineSync: 'off', thresholds: { workCalls: 1, steps: 1, cooldownSteps: 0 } })
  await timelineTasksOk(s)
  await s.post(postPayload(exec('ops_bash')))
  const r = await s.preStep(prePayload(1, [settledNotice('s1')]))
  assert.equal(r.messages.filter((m) => m.source?.summary === TIMELINE_SYNC_SUMMARY).length, 0)
  assert.equal(r.messages.length, 1, '主提醒仍注入')
})

test('子代理会话不注入同步提醒（即使消息含 settled）', async () => {
  const s = setup({})
  await timelineTasksOk(s)
  const pay = { agent: child, turn: 2, messages: [settledNotice('s1')], signal: { aborted: false } }
  const r = await s.preStep(pay)
  assert.equal(r.messages.length, 0)
})

test('gate：待写回期间拒绝根代理新的 subagent / subagent_fork，理由含待写回数量与工具名', async () => {
  const s = setup({ mode: 'remind', requireTimelineSync: 'gate' })
  await timelineTasksOk(s)
  // 尚无 pending：放行
  let d = await s.pre({ name: 'subagent', callId: 'g0', agent: root, parent: undefined, signal: { aborted: false } })
  assert.equal(d.kind, 'allow')
  // 结算通知到达
  await s.preStep(prePayload(2, [settledNotice('s1', 'c1'), settledNotice('s2', 'c2')]))
  d = await s.pre({ name: 'subagent', callId: 'g1', agent: root, parent: undefined, signal: { aborted: false } })
  assert.equal(d.kind, 'deny')
  assert.match(d.reason, /有 2 个子代理已结束但结果尚未写回 Timeline，本次调用（subagent）被拒绝/)
  assert.match(d.reason, /timeline_tasks/)
  // 带命名空间的 subagent_fork 也被拒
  const d2 = await s.pre({ name: 'tools.subagent_fork', callId: 'g2', agent: root, parent: { id: 1 }, signal: { aborted: false } })
  assert.equal(d2.kind, 'deny')
  assert.match(d2.reason, /subagent_fork/)
  // 普通工具、验收所需工具、timeline_tasks 均放行
  for (const [i, name] of ['ops_bash', 'ops_read', 'read', 'write', 'edit', 'timeline_tasks', 'timeline_pull'].entries()) {
    const ok = await s.pre({ name, callId: 'ok' + i, agent: root, parent: { id: 2 }, signal: { aborted: false } })
    assert.equal(ok.kind, 'allow', `${name} 不应被同步门禁拦截`)
  }
  // 子代理会话自己的 subagent 调用不拦
  const childSub = await s.pre({ name: 'subagent', callId: 'c1', agent: child, parent: { id: 3 }, signal: { aborted: false } })
  assert.equal(childSub.kind, 'allow')
  // 成功写回后放行
  await timelineTasksOk(s)
  d = await s.pre({ name: 'subagent', callId: 'g3', agent: root, parent: undefined, signal: { aborted: false } })
  assert.equal(d.kind, 'allow')
})

test('gate：失败的 timeline_tasks 不放行；被拒的 subagent 仍走到 post-execute 时不影响计数', async () => {
  const s = setup({ mode: 'remind', requireTimelineSync: 'gate' })
  await timelineTasksOk(s)
  await s.preStep(prePayload(2, [settledNotice('s1')]))
  const d = await s.pre({ name: 'subagent', callId: 'deny-1', agent: root, parent: undefined, signal: { aborted: false } })
  assert.equal(d.kind, 'deny')
  // 宿主在 deny 后仍会走到 post-execute（默认 accept, isError:true）：该被拒调用不置 dispatched、不清 pending
  await s.post(postPayload(exec('subagent', { callId: 'deny-1' }), { isError: true }))
  const again = await s.pre({ name: 'subagent', callId: 'deny-2', agent: root, parent: undefined, signal: { aborted: false } })
  assert.equal(again.kind, 'deny', '被拒后仍未写回，再次派发仍被拒')
  await s.post(postPayload(exec('timeline_tasks', { parent: {} }), { isError: true }))
  const afterFail = await s.pre({ name: 'subagent', callId: 'deny-3', agent: root, parent: undefined, signal: { aborted: false } })
  assert.equal(afterFail.kind, 'deny', '失败的 timeline_tasks 不放行')
  await timelineTasksOk(s)
  const ok = await s.pre({ name: 'subagent', callId: 'ok-1', agent: root, parent: undefined, signal: { aborted: false } })
  assert.equal(ok.kind, 'allow')
})

test('gate 热更新：已注册 handler 实时读取配置，切出 gate 立即放行', async () => {
  const cfg = { enabled: true, mode: 'remind', requireTimelineSync: 'gate' }
  const s = setup({ get: () => cfg })
  await timelineTasksOk(s)
  await s.preStep(prePayload(1, [settledNotice('s1')]))
  let d = await s.pre({ name: 'subagent', callId: 'h1', agent: root, parent: undefined, signal: { aborted: false } })
  assert.equal(d.kind, 'deny')
  cfg.requireTimelineSync = 'remind'
  d = await s.pre({ name: 'subagent', callId: 'h2', agent: root, parent: undefined, signal: { aborted: false } })
  assert.equal(d.kind, 'allow', '切到 remind 立即放行')
  cfg.requireTimelineSync = 'gate'
  cfg.enabled = false
  d = await s.pre({ name: 'subagent', callId: 'h3', agent: root, parent: undefined, signal: { aborted: false } })
  assert.equal(d.kind, 'allow')
})

test('主门禁 gate 与同步门禁可叠加：两者判定独立，同步门禁只拒派发类工具', async () => {
  const s = setup({ mode: 'gate', maxDeniesPerTurn: 10, requireTimelineSync: 'gate' })
  await timelineTasksOk(s)
  await s.preStep(prePayload(1, [settledNotice('s1')]))
  // 先让主门禁达到阈值：8 次普通调用
  for (let i = 0; i < 8; i++) await s.post(postPayload(exec('ops_bash', { parent: {} })))
  // 普通工具被主门禁拒绝（理由为主门禁模板）
  const mainDeny = await s.pre({ name: 'ops_bash', callId: 'm1', agent: root, parent: { id: 1 }, signal: { aborted: false } })
  assert.equal(mainDeny.kind, 'deny')
  assert.match(mainDeny.reason, /未执行/)
  // subagent 为主门禁豁免，但被同步门禁拒绝（理由为同步门禁模板）
  const syncDeny = await s.pre({ name: 'subagent', callId: 'm2', agent: root, parent: undefined, signal: { aborted: false } })
  assert.equal(syncDeny.kind, 'deny')
  assert.match(syncDeny.reason, /尚未写回 Timeline/)
})
