import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_EXEMPT_TOOLS, DEFAULT_CONFIG, normalizeConfig, initialState,
  normalizeToolName, isRootExec, isRootAgent,
  reduceOnPreStep, reduceOnToolPost, decidePrompt, recordPrompt,
  decideDeny, recordDeny, isExempt,
} from '../lib/core.js'
import {
  DEFAULT_REMINDER_TEMPLATE, DEFAULT_DENY_TEMPLATE, renderTemplate,
  buildReminder, buildDenyReason, REMINDER_SUMMARY,
} from '../lib/text.js'
import { createUserMessage, deepFreeze, passThroughToolDefinition } from '../lib/host-runtime.js'

const rootAgent = () => ({ session: { header: { origin: 'root' } } })
const subAgent = () => ({ session: { header: { origin: 'subagent' } } })
const execOf = (name, extra = {}) => ({ name, callId: 'call-' + Math.random(), parent: undefined, agent: rootAgent(), ...extra })
const accept = { kind: 'accept' }

test('DEFAULT_CONFIG 与 DEFAULT_EXEMPT_TOOLS 默认值', () => {
  assert.equal(DEFAULT_CONFIG.enabled, true)
  assert.equal(DEFAULT_CONFIG.mode, 'remind')
  assert.deepEqual(DEFAULT_CONFIG.thresholds, { workCalls: 8, steps: 8, cooldownSteps: 4 })
  assert.equal(DEFAULT_CONFIG.maxPromptsPerTurn, 2)
  assert.equal(DEFAULT_CONFIG.maxDeniesPerTurn, 3)
  assert.equal(DEFAULT_CONFIG.reminderText, null)
  assert.equal(DEFAULT_CONFIG.denyReasonTemplate, null)
  assert.deepEqual(DEFAULT_EXEMPT_TOOLS, [
    'subagent', 'subagent_fork', 'list_agents', 'wait_agent', 'send_message',
    'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update',
    'skill', 'ask_user_question',
    'timeline_tree', 'timeline_tasks', 'timeline_pull', 'timeline_read', 'timeline_reply',
    'compress',
  ])
})

test('normalizeConfig 默认与非法值回退', () => {
  const c = normalizeConfig(undefined)
  assert.equal(c.enabled, true)
  assert.equal(c.mode, 'remind')
  assert.deepEqual(c.thresholds, { workCalls: 8, steps: 8, cooldownSteps: 4 })
  assert.equal(c.maxPromptsPerTurn, 2)
  assert.equal(c.maxDeniesPerTurn, 3)
  assert.deepEqual(c.exemptTools, DEFAULT_EXEMPT_TOOLS)
  assert.equal(c.reminderText, null)
  assert.equal(c.denyReasonTemplate, null)
  const bad = normalizeConfig({ enabled: 'yes', mode: 'invalid', thresholds: { workCalls: 0, steps: -1, cooldownSteps: -2 }, maxPromptsPerTurn: 99, maxDeniesPerTurn: -1, exemptTools: 'x', reminderText: '', denyReasonTemplate: '   ' })
  assert.equal(bad.enabled, true)
  assert.equal(bad.mode, 'remind')
  assert.deepEqual(bad.thresholds, { workCalls: 8, steps: 8, cooldownSteps: 4 })
  assert.equal(bad.maxPromptsPerTurn, 2)
  assert.equal(bad.maxDeniesPerTurn, 3)
  assert.deepEqual(bad.exemptTools, DEFAULT_EXEMPT_TOOLS)
  assert.equal(bad.reminderText, null)
  assert.equal(bad.denyReasonTemplate, null)
})

test('normalizeConfig 合法覆盖与边界', () => {
  const c = normalizeConfig({ enabled: false, mode: 'gate', thresholds: { workCalls: 1, steps: 2, cooldownSteps: 0 }, maxPromptsPerTurn: 10, maxDeniesPerTurn: 0, exemptTools: ['subagent', ''], reminderText: 'hi {{workCalls}}', denyReasonTemplate: 'no {{tool}}' })
  assert.equal(c.enabled, false)
  assert.equal(c.mode, 'gate')
  assert.deepEqual(c.thresholds, { workCalls: 1, steps: 2, cooldownSteps: 0 })
  assert.equal(c.maxPromptsPerTurn, 10)
  assert.equal(c.maxDeniesPerTurn, 0)
  assert.deepEqual(c.exemptTools, ['subagent', ''])
  assert.equal(c.reminderText, 'hi {{workCalls}}')
  assert.equal(c.denyReasonTemplate, 'no {{tool}}')
  assert.equal(normalizeConfig({ mode: 'off' }).mode, 'off')
  assert.equal(normalizeConfig({ maxPromptsPerTurn: 1 }).maxPromptsPerTurn, 1)
  assert.equal(normalizeConfig({ maxDeniesPerTurn: 10 }).maxDeniesPerTurn, 10)
  assert.equal(normalizeConfig({ thresholds: { workCalls: 2.5 } }).thresholds.workCalls, 8)
})

test('initialState 形状', () => {
  const s = initialState()
  assert.deepEqual({ ...s, deniedCallIds: [...s.deniedCallIds] }, {
    turn: null, steps: 0, workCalls: 0, nestedCalls: 0, dispatched: false,
    promptsThisTurn: 0, deniedCount: 0, lastPromptStep: -Infinity, lastUserKey: undefined,
    deniedCallIds: [],
  })
  assert.ok(s.deniedCallIds instanceof Set)
})

test('normalizeToolName 去命名空间前缀并处理非字符串', () => {
  assert.equal(normalizeToolName('dsh.tools.subagent'), 'subagent')
  assert.equal(normalizeToolName('subagent'), 'subagent')
  assert.equal(normalizeToolName('a.b.ops_bash'), 'ops_bash')
  assert.equal(normalizeToolName('trailing.'), '')
  assert.equal(normalizeToolName(42), '')
  assert.equal(normalizeToolName(null), '')
})

test('isRootAgent / isRootExec 仅根代理为真', () => {
  assert.equal(isRootAgent(rootAgent()), true)
  assert.equal(isRootAgent(subAgent()), false)
  assert.equal(isRootAgent({}), false)
  assert.equal(isRootAgent(undefined), false)
  assert.equal(isRootExec(execOf('ops_bash')), true)
  assert.equal(isRootExec({ agent: subAgent() }), false)
  assert.equal(isRootExec({}), false)
  assert.equal(isRootExec(null), false)
})

test('isExempt 按归一化名判断', () => {
  const cfg = normalizeConfig({})
  assert.equal(isExempt('subagent', cfg), true)
  assert.equal(isExempt('ns.subagent', cfg), true)
  assert.equal(isExempt('ops_bash', cfg), false)
  assert.equal(isExempt('timeline_tasks', cfg), true, 'timeline 规划工具默认豁免')
  assert.equal(isExempt('compress', cfg), true, '上下文压缩工具默认豁免')
  const custom = normalizeConfig({ exemptTools: ['ops_bash'] })
  assert.equal(isExempt('ops_bash', custom), true)
  assert.equal(isExempt('subagent', custom), false)
})

const cfgDefault = () => normalizeConfig({})
test('reduceOnPreStep 首次进入 steps+1 并记录 lastUserKey/turn', () => {
  const s = reduceOnPreStep(initialState(), cfgDefault(), { turn: 1, messages: [{ id: 'm1', source: { kind: 'user' } }] }, { kind: 'enter' })
  assert.equal(s.steps, 1)
  assert.equal(s.turn, 1)
  assert.equal(s.lastUserKey, 'm1')
  const same = reduceOnPreStep(s, cfgDefault(), { turn: 1, messages: [{ id: 'm1', source: { kind: 'user' } }] }, { kind: 'enter' })
  assert.equal(same.steps, 2)
  assert.equal(same.turn, 1)
  assert.equal(same.lastUserKey, 'm1')
})

test('reduceOnPreStep 禁用、非 enter、aborted 均原样返回', () => {
  const s = initialState()
  assert.equal(reduceOnPreStep(s, normalizeConfig({ enabled: false }), { turn: 1 }, { kind: 'enter' }), s)
  assert.equal(reduceOnPreStep(s, cfgDefault(), { turn: 1 }, { kind: 'skip' }), s)
  assert.equal(reduceOnPreStep(s, cfgDefault(), { turn: 1, signal: { aborted: true } }, { kind: 'enter' }), s)
})

test('reduceOnPreStep 新用户消息重置本轮统计与冷却', () => {
  const dirty = { ...initialState(), turn: 1, lastUserKey: 'm1', steps: 10, workCalls: 9, nestedCalls: 3, dispatched: false, promptsThisTurn: 2, deniedCount: 1, lastPromptStep: 8 }
  const s = reduceOnPreStep(dirty, cfgDefault(), { turn: 1, messages: [{ id: 'm2', source: { kind: 'user' } }] }, { kind: 'enter' })
  assert.equal(s.steps, 1)
  assert.equal(s.workCalls, 0)
  assert.equal(s.nestedCalls, 0)
  assert.equal(s.dispatched, false)
  assert.equal(s.promptsThisTurn, 0)
  assert.equal(s.deniedCount, 0)
  assert.equal(s.lastPromptStep, -Infinity)
  assert.equal(s.lastUserKey, 'm2')
  assert.equal(s.turn, 1)
  assert.equal(s.deniedCallIds.size, 0)
  assert.equal(dirty.workCalls, 9, '不修改入参')
})

test('reduceOnPreStep payload.turn 变化重置并更新 turn', () => {
  const dirty = { ...initialState(), turn: 1, lastUserKey: 'm1', steps: 9, workCalls: 8, promptsThisTurn: 1, deniedCount: 2, lastPromptStep: 5 }
  const s = reduceOnPreStep(dirty, cfgDefault(), { turn: 2, messages: [] }, { kind: 'enter' })
  assert.equal(s.turn, 2)
  assert.equal(s.steps, 1)
  assert.equal(s.workCalls, 0)
  assert.equal(s.promptsThisTurn, 0)
  assert.equal(s.deniedCount, 0)
  assert.equal(s.lastPromptStep, -Infinity)
  const first = reduceOnPreStep(initialState(), cfgDefault(), { turn: 5, messages: [] }, { kind: 'enter' })
  assert.equal(first.turn, 5)
  assert.equal(first.steps, 1)
})

test('reduceOnPreStep userKey 回退到第一个 text 块文本', () => {
  const s = reduceOnPreStep(initialState(), cfgDefault(), { turn: 1, messages: [{ source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] }] }, { kind: 'enter' })
  assert.equal(s.lastUserKey, 'hello')
  const noUser = reduceOnPreStep(s, cfgDefault(), { turn: 1, messages: [{ source: { kind: 'system' } }] }, { kind: 'enter' })
  assert.equal(noUser.steps, 2)
  assert.equal(noUser.lastUserKey, 'hello')
})

test('reduceOnToolPost 叶子工具计数与嵌套诊断计数', () => {
  const cfg = cfgDefault()
  let s = reduceOnToolPost(initialState(), cfg, execOf('ops_bash', { callId: 'c1' }), { isError: false }, accept)
  assert.equal(s.workCalls, 1)
  assert.equal(s.nestedCalls, 0)
  s = reduceOnToolPost(s, cfg, execOf('ops_edit_file', { callId: 'c2', parent: {} }), { isError: false }, accept)
  assert.equal(s.workCalls, 2)
  assert.equal(s.nestedCalls, 1)
  s = reduceOnToolPost(s, cfg, execOf('ops_bash', { callId: 'c3' }), { isError: true }, accept)
  assert.equal(s.workCalls, 3, '已接受后执行失败的普通调用照常计数')
})

test('reduceOnToolPost 豁免工具、容器 run_code 与非 accept 不计数', () => {
  const cfg = cfgDefault()
  let s = initialState()
  for (const name of ['list_agents', 'wait_agent', 'send_message', 'team_task_create', 'skill', 'ask_user_question', 'timeline_tree', 'timeline_tasks', 'timeline_pull', 'timeline_read', 'timeline_reply', 'compress']) {
    s = reduceOnToolPost(s, cfg, execOf(name), { isError: false }, accept)
  }
  assert.equal(s.workCalls, 0)
  s = reduceOnToolPost(s, cfg, execOf('run_code', { parent: undefined }), { isError: false }, accept)
  assert.equal(s.workCalls, 0)
  s = reduceOnToolPost(s, cfg, execOf('run_code', { parent: {} }), { isError: false }, accept)
  assert.equal(s.workCalls, 1, '嵌套 run_code 作为叶子调用计数')
  const before = s
  assert.equal(reduceOnToolPost(s, cfg, execOf('ops_bash'), { isError: false }, { kind: 'block' }), before)
  assert.equal(reduceOnToolPost(s, cfg, execOf('ops_bash'), { isError: false }, { kind: 'accept' }).workCalls, 2)
})

test('reduceOnToolPost 子代理会话、缺 session、aborted、禁用不计数', () => {
  const cfg = cfgDefault()
  const s = initialState()
  assert.equal(reduceOnToolPost(s, cfg, execOf('ops_bash', { agent: subAgent() }), { isError: false }, accept), s)
  assert.equal(reduceOnToolPost(s, cfg, { name: 'ops_bash', callId: 'x' }, { isError: false }, accept), s)
  assert.equal(reduceOnToolPost(s, cfg, execOf('ops_bash', { signal: { aborted: true } }), { isError: false }, accept), s)
  assert.equal(reduceOnToolPost(s, normalizeConfig({ enabled: false }), execOf('ops_bash'), { isError: false }, accept), s)
})

test('reduceOnToolPost subagent / subagent_fork 成功才置 dispatched（含嵌套）', () => {
  const cfg = cfgDefault()
  const failed = reduceOnToolPost(initialState(), cfg, execOf('subagent'), { isError: true }, accept)
  assert.equal(failed.dispatched, false)
  assert.equal(failed.workCalls, 0)
  const ok = reduceOnToolPost(failed, cfg, execOf('ns.subagent', { parent: {} }), { isError: false }, accept)
  assert.equal(ok.dispatched, true)
  assert.equal(ok.workCalls, 0, '派发工具不计数')
  assert.equal(ok.nestedCalls, 1)
  const fork = reduceOnToolPost(initialState(), cfg, execOf('subagent_fork'), undefined, accept)
  assert.equal(fork.dispatched, true)
  const team = reduceOnToolPost(initialState(), cfg, execOf('team_task_create'), { isError: false }, accept)
  assert.equal(team.dispatched, false)
  assert.equal(team.workCalls, 0)
})

test('reduceOnToolPost 拒绝的 callId 跳过计数并移出 deniedCallIds', () => {
  const cfg = normalizeConfig({ mode: 'gate' })
  let s = { ...initialState(), deniedCallIds: new Set(['bad-1', 'bad-2']) }
  const skipped = reduceOnToolPost(s, cfg, execOf('ops_bash', { callId: 'bad-1' }), { isError: true }, accept)
  assert.equal(skipped.workCalls, 0)
  assert.equal(skipped.deniedCallIds.has('bad-1'), false)
  assert.equal(skipped.deniedCallIds.has('bad-2'), true)
  assert.equal(s.deniedCallIds.has('bad-1'), true, '不修改旧 state')
  const after = reduceOnToolPost(skipped, cfg, execOf('ops_bash', { callId: 'bad-2' }), { isError: true }, accept)
  assert.equal(after.workCalls, 0)
  assert.equal(after.deniedCallIds.size, 0)
  const normal = reduceOnToolPost(after, cfg, execOf('ops_bash', { callId: 'good' }), { isError: false }, accept)
  assert.equal(normal.workCalls, 1)
})

test('reduceOnToolPost 在非 accept 决策下也移出 deniedCallIds，但不计数', () => {
  const cfg = normalizeConfig({ mode: 'gate' })
  const s = { ...initialState(), deniedCallIds: new Set(['blk-1', 'keep']) }
  const out = reduceOnToolPost(s, cfg, execOf('ops_bash', { callId: 'blk-1' }), { isError: true }, { kind: 'block' })
  assert.equal(out.workCalls, 0)
  assert.equal(out.deniedCallIds.has('blk-1'), false)
  assert.equal(out.deniedCallIds.has('keep'), true)
  // 普通调用在非 accept 决策下不计数但也不影响状态
  const plain = reduceOnToolPost(out, cfg, execOf('ops_bash', { callId: 'blk-2' }), { isError: false }, { kind: 'block' })
  assert.equal(plain.workCalls, 0)
  assert.equal(plain.deniedCallIds.has('blk-2'), false)
})

test('reduceOnToolPost 自定义 exemptTools 生效', () => {
  const cfg = normalizeConfig({ exemptTools: ['ops_bash'] })
  let s = reduceOnToolPost(initialState(), cfg, execOf('ops_bash'), { isError: false }, accept)
  assert.equal(s.workCalls, 0)
  s = reduceOnToolPost(s, cfg, execOf('ops_read'), { isError: false }, accept)
  assert.equal(s.workCalls, 1)
})

test('decidePrompt 触发条件：阈值、冷却、上限、未派发、enabled/mode', () => {
  const cfg = cfgDefault()
  const base = { ...initialState(), steps: 8, workCalls: 8 }
  const hit = decidePrompt(base, cfg)
  assert.equal(hit.prompt, true)
  assert.equal(hit.remaining, 1)
  assert.match(hit.text, /8/)
  assert.match(hit.text, /还可提醒 1 次/)
  assert.equal(hit.summary, REMINDER_SUMMARY)
  assert.ok(hit.summary.length <= 120)
  assert.equal(decidePrompt({ ...base, dispatched: true }, cfg).prompt, false)
  assert.equal(decidePrompt({ ...base, workCalls: 7, steps: 7 }, cfg).prompt, false)
  assert.equal(decidePrompt({ ...base, workCalls: 0, steps: 8 }, cfg).prompt, true, 'steps 独立兜底')
  assert.equal(decidePrompt(base, normalizeConfig({ mode: 'off' })).prompt, false)
  assert.equal(decidePrompt({ ...base }, normalizeConfig({ enabled: false })).prompt, false)
  assert.equal(decidePrompt({ ...base }, normalizeConfig({ mode: 'gate' })).prompt, true, 'gate 模式仍提醒')
})

test('提醒冷却与每轮上限（含 recordPrompt）', () => {
  const cfg = cfgDefault()
  let s = { ...initialState(), steps: 8, workCalls: 8 }
  s = recordPrompt(s)
  assert.equal(s.promptsThisTurn, 1)
  assert.equal(s.lastPromptStep, 8)
  assert.equal(decidePrompt({ ...s, steps: 11 }, cfg).prompt, false, '冷却 4 步内不提醒')
  const second = decidePrompt({ ...s, steps: 12 }, cfg)
  assert.equal(second.prompt, true)
  assert.equal(second.remaining, 0)
  assert.match(second.text, /还可提醒 0 次/)
  s = recordPrompt({ ...s, steps: 12 })
  assert.equal(s.promptsThisTurn, 2)
  assert.equal(decidePrompt({ ...s, steps: 20 }, cfg).prompt, false, '达到 maxPromptsPerTurn=2 上限')
})

test('自定义 reminderText 与占位符替换', () => {
  const cfg = normalizeConfig({ reminderText: 'W={{workCalls}} S={{steps}} R={{remaining}}' })
  const hit = decidePrompt({ ...initialState(), steps: 8, workCalls: 9 }, cfg)
  assert.equal(hit.text, 'W=9 S=8 R=1')
  assert.equal(renderTemplate('a={{x}} b={{y}}', { x: 1 }), 'a=1 b=')
  assert.equal(renderTemplate('no vars'), 'no vars')
  assert.equal(renderTemplate(123, {}), '')
})

test('内置提醒正文固定 5 行且每行 ≤120 字、含判据、计划、强度与下一步要素', () => {
  const lines = DEFAULT_REMINDER_TEMPLATE.split('\n')
  assert.equal(lines.length, 5, `行数 ${lines.length} 应为 5`)
  for (const line of lines) assert.ok(line.length <= 120, `行长 ${line.length} 应 ≤120: ${line}`)
  for (const kw of ['AGENTS.md', '命中任一即默认派发', '≥3', '≥2', '单路预计 ≥8 次工具调用', '可拆出 ≥2 个独立产物', 'subagent', 'subagent_fork', '拆清子任务与验收标准', 'timeline', 'team_task', '同一条消息内并发派发', '逐项验收再合并', '已配置的子代理默认值', '未配置则继承父级', '同一次调用', 'provider', 'model', 'reasoning_effort', '内置 subagent_fork 无这三个字段', '第八节清单', '答复首段', '{{workCalls}}', '{{steps}}', '{{remaining}}']) {
    assert.ok(DEFAULT_REMINDER_TEMPLATE.includes(kw), `缺少要素 ${kw}`)
  }
  assert.ok(!DEFAULT_REMINDER_TEMPLATE.includes('非派发工具调用'), '首行应使用「非豁免」口径')
  assert.ok(DEFAULT_REMINDER_TEMPLATE.includes('还可提醒 {{remaining}} 次'), '末行应写成还可提醒，避免 remaining 不含本次的歧义')
})

test('decideDeny 条件与内置三段式 deny 文案', () => {
  const cfg = normalizeConfig({ mode: 'gate' })
  const ready = { ...initialState(), steps: 9, workCalls: 8 }
  const d = decideDeny(ready, cfg, execOf('ops_bash'))
  assert.equal(d.deny, true)
  assert.match(d.reason, /本轮已执行 8 次非派发工具调用（步数 9）/)
  assert.match(d.reason, /next|下一步/)
  const denyLines = DEFAULT_DENY_TEMPLATE.split('\n')
  assert.equal(denyLines.length, 3)
  assert.ok(d.reason.includes('同一文件内高耦合的纯改动、必须连续上下文才能推进的调试、总工作量不足 2 次工具调用、派发所需信息尚未取得'))
  assert.ok(d.reason.endsWith('本次调用（ops_bash）未执行。'))
  assert.equal(decideDeny({ ...ready, dispatched: true }, cfg, execOf('ops_bash')).deny, false)
  assert.equal(decideDeny({ ...ready, workCalls: 7 }, cfg, execOf('ops_bash')).deny, false)
  assert.equal(decideDeny({ ...ready, deniedCount: 3 }, cfg, execOf('ops_bash')).deny, false, '达上限放行')
})

test('decideDeny 白名单、顶层 run_code、非 gate/禁用/上限 0、子代理会话与缺 session', () => {
  const cfg = normalizeConfig({ mode: 'gate' })
  const ready = { ...initialState(), steps: 9, workCalls: 8 }
  for (const name of ['subagent', 'subagent_fork', 'list_agents', 'wait_agent', 'send_message', 'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update', 'skill', 'ask_user_question', 'ns.subagent', 'timeline_tree', 'timeline_tasks', 'timeline_pull', 'timeline_read', 'timeline_reply', 'compress']) {
    assert.equal(decideDeny(ready, cfg, execOf(name)).deny, false, `${name} 应豁免`)
  }
  assert.equal(decideDeny(ready, cfg, execOf('run_code', { parent: undefined })).deny, false, '顶层 run_code 永不拒绝')
  assert.equal(decideDeny(ready, cfg, execOf('run_code', { parent: {} })).deny, true, '嵌套 run_code 受管')
  assert.equal(decideDeny(ready, cfg, execOf('ops_bash', { parent: {} })).deny, true, 'PTC 嵌套叶子调用受管')
  assert.equal(decideDeny(ready, cfg, execOf('ops_bash', { agent: subAgent() })).deny, false, '子代理会话不拒绝')
  assert.equal(decideDeny(ready, cfg, { name: 'ops_bash', callId: 'c', parent: undefined }).deny, false, '缺 agent.session 不拒绝')
  assert.equal(decideDeny(ready, normalizeConfig({ mode: 'remind' }), execOf('ops_bash')).deny, false)
  assert.equal(decideDeny(ready, normalizeConfig({ mode: 'gate', maxDeniesPerTurn: 0 }), execOf('ops_bash')).deny, false)
  assert.equal(decideDeny(ready, normalizeConfig({ mode: 'gate', enabled: false }), execOf('ops_bash')).deny, false)
})

test('recordDeny 累加 deniedCount 并在 callId 非空时登记 deniedCallIds', () => {
  const s = recordDeny(initialState(), execOf('ops_bash', { callId: 'call-9' }))
  assert.equal(s.deniedCount, 1)
  assert.equal(s.deniedCallIds.has('call-9'), true)
  const noId = recordDeny(s, { name: 'ops_bash', parent: undefined })
  assert.equal(noId.deniedCount, 2)
  assert.equal(noId.deniedCallIds.size, 1)
  const emptyId = recordDeny(noId, { name: 'ops_bash', callId: '', parent: undefined })
  assert.equal(emptyId.deniedCallIds.size, 1)
})

test('门禁闭环：拒绝 3 次后放行，且被拒调用不增加 workCalls', () => {
  const cfg = normalizeConfig({ mode: 'gate', maxDeniesPerTurn: 3 })
  let s = { ...initialState(), steps: 1, workCalls: 8 }
  for (let i = 0; i < 3; i++) {
    const exec = execOf('ops_bash', { callId: `deny-${i}` })
    const verdict = decideDeny(s, cfg, exec)
    assert.equal(verdict.deny, true, `第 ${i + 1} 次应拒绝`)
    s = recordDeny(s, exec)
    s = reduceOnToolPost(s, cfg, exec, { isError: true }, accept)
    assert.equal(s.workCalls, 8, '被拒调用不进 workCalls')
    assert.equal(s.deniedCallIds.size, 0, 'post-execute 后移出 deniedCallIds')
  }
  assert.equal(s.deniedCount, 3)
  assert.equal(decideDeny(s, cfg, execOf('ops_bash', { callId: 'after-cap' })).deny, false)
  const allowed = reduceOnToolPost(s, cfg, execOf('ops_bash', { callId: 'after-cap' }), { isError: false }, accept)
  assert.equal(allowed.workCalls, 9)
})

test('自定义 denyReasonTemplate 与占位符替换', () => {
  const cfg = normalizeConfig({ mode: 'gate', denyReasonTemplate: 'W={{workCalls}} S={{steps}} T={{tool}}' })
  const d = decideDeny({ ...initialState(), steps: 5, workCalls: 8 }, cfg, execOf('ops_read'))
  assert.equal(d.deny, true)
  assert.equal(d.reason, 'W=8 S=5 T=ops_read')
  assert.match(buildDenyReason(cfg, { workCalls: 8, steps: 5, tool: 'ops_read' }), /ops_read/)
})

test('buildReminder 对空配置回退内置模板', () => {
  const text = buildReminder(null, { workCalls: 8, steps: 8, remaining: 1 })
  assert.ok(text.includes('8'))
  assert.ok(text.includes('还可提醒 1 次'))
})

test('host-runtime.createUserMessage 返回冻结消息且 summary 截断 ≤120 字', () => {
  const long = '长'.repeat(200)
  const msg = createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'parallel-dispatch', form: 'notice', summary: long } })
  assert.equal(msg.role, 'user')
  assert.ok(typeof msg.id === 'string' && msg.id.length > 0)
  assert.equal(msg.source.kind, 'parallel-dispatch')
  assert.equal(msg.source.form, 'notice')
  assert.ok(msg.source.summary.length <= 120, `summary 长 ${msg.source.summary.length}`)
  assert.ok(msg.source.summary.endsWith('…'))
  assert.equal(Object.isFrozen(msg), true)
  assert.equal(Object.isFrozen(msg.content), true)
  const short = createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'parallel-dispatch', form: 'notice', summary: '短摘要' } })
  assert.equal(short.source.summary, '短摘要')
})

test('host-runtime.deepFreeze 递归冻结与 passThroughToolDefinition 原样返回', () => {
  const obj = { a: { b: [1, 2] } }
  deepFreeze(obj)
  assert.equal(Object.isFrozen(obj), true)
  assert.equal(Object.isFrozen(obj.a), true)
  assert.equal(Object.isFrozen(obj.a.b), true)
  const def = { name: 'x' }
  assert.equal(passThroughToolDefinition(def), def)
})

