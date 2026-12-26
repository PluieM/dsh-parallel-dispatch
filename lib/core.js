/**
 * dsh-parallel-dispatch 纯状态机与配置归一化：无 I/O、不依赖宿主。
 * 计数只针对根代理（session.header.origin !== 'subagent'）；会话状态由宿主以 WeakMap<agent.session, State> 保存。
 */
import { buildReminder, buildDenyReason, buildTimelineSyncPrompt, buildTimelineSyncDenyReason, REMINDER_SUMMARY, TIMELINE_SYNC_SUMMARY } from './text.js'

/** 默认豁免工具（不计数、不拦截）：派发与协作工具、timeline 规划工具、compress 上下文压缩工具。 */
export const DEFAULT_EXEMPT_TOOLS = [
  'subagent', 'subagent_fork', 'list_agents', 'wait_agent', 'send_message',
  'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update',
  'skill', 'ask_user_question',
  'timeline_tree', 'timeline_tasks', 'timeline_pull', 'timeline_read', 'timeline_reply',
  'compress',
]

/** 默认配置。 */
export const DEFAULT_CONFIG = {
  enabled: true,
  mode: 'remind',
  thresholds: { workCalls: 8, steps: 8, cooldownSteps: 4 },
  maxPromptsPerTurn: 2,
  maxDeniesPerTurn: 3,
  exemptTools: [...DEFAULT_EXEMPT_TOOLS],
  reminderText: null,
  denyReasonTemplate: null,
  requireTimelineSync: 'remind',
}

const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write')

/** 是否为由 cosmokit 生成的 volatile 配置引用。 */
function isVolatileRef(value) {
  return value !== null && typeof value === 'object' && typeof value.get === 'function' && VOLATILE_WRITE in value
}

/**
 * 递归解包 volatile 配置引用并返回普通值：Loader 原地热更新时，插件收到的配置字段
 * 是稳定的引用对象，规整前须读取其当前快照；普通对象与数组逐层复制，避免共享可变引用。
 * @param {unknown} raw 原始配置字段或配置根对象。
 * @returns {unknown} 解包后的普通值。
 */
export function unwrapConfig(raw) {
  const seen = new Set()
  let value = raw
  while (isVolatileRef(value)) {
    if (seen.has(value)) return undefined
    seen.add(value)
    value = value.get()
  }
  if (Array.isArray(value)) return value.map(unwrapConfig)
  if (value !== null && typeof value === 'object') {
    const out = {}
    for (const [key, child] of Object.entries(value)) {
      // 用 defineProperty 赋值，避免 "__proto__" 等键名触发原型 setter。
      Object.defineProperty(out, key, { value: unwrapConfig(child), enumerable: true, writable: true, configurable: true })
    }
    return out
  }
  return value
}
/** 是否为整数。 */
function isInt(v) {
  return typeof v === 'number' && Number.isInteger(v)
}

/** 阈值归一化：workCalls/steps 须为 ≥1 整数，cooldownSteps 须为 ≥0 整数，否则按项回退默认。 */
function normalizeThresholds(raw) {
  const t = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  return {
    workCalls: isInt(t.workCalls) && t.workCalls >= 1 ? t.workCalls : DEFAULT_CONFIG.thresholds.workCalls,
    steps: isInt(t.steps) && t.steps >= 1 ? t.steps : DEFAULT_CONFIG.thresholds.steps,
    cooldownSteps: isInt(t.cooldownSteps) && t.cooldownSteps >= 0 ? t.cooldownSteps : DEFAULT_CONFIG.thresholds.cooldownSteps,
  }
}

/** exemptTools 归一化：须为非空字符串数组，否则回退默认；返回副本。 */
function normalizeExempt(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return [...DEFAULT_EXEMPT_TOOLS]
  if (!raw.every((item) => typeof item === 'string')) return [...DEFAULT_EXEMPT_TOOLS]
  return [...raw]
}

/** 文案类配置：非字符串或去空白后为空时回退 null（表示用内置模板）。 */
function normalizeText(raw) {
  return typeof raw === 'string' && raw.trim() !== '' ? raw : null
}

/** requireTimelineSync 归一化：仅接受 'off'/'remind'/'gate'，其余回退默认。 */
function normalizeSyncMode(raw) {
  return raw === 'off' || raw === 'remind' || raw === 'gate' ? raw : DEFAULT_CONFIG.requireTimelineSync
}

/**
 * 归一化配置：raw 为对象或 undefined/null；非法值逐项回退默认，不修改入参。
 * @param {unknown} raw
 */
export function normalizeConfig(raw) {
  const plain = unwrapConfig(raw)
  const r = plain && typeof plain === 'object' && !Array.isArray(plain) ? plain : {}
  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : DEFAULT_CONFIG.enabled,
    mode: r.mode === 'remind' || r.mode === 'gate' || r.mode === 'off' ? r.mode : DEFAULT_CONFIG.mode,
    thresholds: normalizeThresholds(r.thresholds),
    maxPromptsPerTurn: isInt(r.maxPromptsPerTurn) && r.maxPromptsPerTurn >= 1 && r.maxPromptsPerTurn <= 10
      ? r.maxPromptsPerTurn
      : DEFAULT_CONFIG.maxPromptsPerTurn,
    maxDeniesPerTurn: isInt(r.maxDeniesPerTurn) && r.maxDeniesPerTurn >= 0 && r.maxDeniesPerTurn <= 10
      ? r.maxDeniesPerTurn
      : DEFAULT_CONFIG.maxDeniesPerTurn,
    exemptTools: normalizeExempt(r.exemptTools),
    reminderText: normalizeText(r.reminderText),
    denyReasonTemplate: normalizeText(r.denyReasonTemplate),
    requireTimelineSync: normalizeSyncMode(r.requireTimelineSync),
  }
}

/** 新会话/新轮的初始状态；deniedCallIds 用于剔除被本插件拒绝、仍会进入 post-execute 的调用。 */
export function initialState() {
  return {
    turn: null,
    steps: 0,
    workCalls: 0,
    nestedCalls: 0,
    dispatched: false,
    promptsThisTurn: 0,
    deniedCount: 0,
    lastPromptStep: -Infinity,
    deniedCallIds: new Set(),
    lastUserKey: undefined,
    // 子代理完成（subagent-settled）但尚未用 timeline_tasks 写回的计数；timelineUses 记录本会话成功调用 timeline_tasks 的次数（用于判断是否启用了 Timeline）。
    pendingTimeline: 0,
    timelineUses: 0,
    timelineSyncPrompted: 0,
    timelineSyncDenyAt: -1,
    timelineSyncDeniedCount: 0,
    timelineSyncConsumed: 0,
  }
}

/** 归一化工具名：去命名空间前缀，取最后一个 '.' 之后的裸名；非字符串转空串。 */
export function normalizeToolName(name) {
  if (typeof name !== 'string') return ''
  const index = name.lastIndexOf('.')
  return index >= 0 ? name.slice(index + 1) : name
}

/** 是否根代理会话：session 存在且 header.origin !== 'subagent'。 */
export function isRootAgent(agent) {
  const session = agent?.session
  return Boolean(session) && session.header?.origin !== 'subagent'
}

/** 是否根代理的调用执行：exec.agent?.session 存在且 origin !== 'subagent'。 */
export function isRootExec(exec) {
  return Boolean(exec?.agent?.session) && exec.agent.session.header?.origin !== 'subagent'
}

/** 工具名（归一化后）是否命中豁免名单；名单项与调用名做同一归一化。 */
export function isExempt(name, cfg) {
  const bare = normalizeToolName(name)
  const list = Array.isArray(cfg?.exemptTools) ? cfg.exemptTools : DEFAULT_EXEMPT_TOOLS
  return list.some((item) => typeof item === 'string' && normalizeToolName(item) === bare)
}

/** 真实用户消息的轮次键：优先消息 id，其次第一个 text 块文本，最后空串。 */
function userKeyOf(message) {
  if (message?.id !== undefined && message?.id !== null) return message.id
  const blocks = Array.isArray(message?.content) ? message.content : []
  const textBlock = blocks.find((block) => block?.type === 'text')
  return textBlock?.text ?? ''
}

/** 重置本轮统计与冷却；无新用户消息时保留原 lastUserKey。 */
function resetTurnStats(state, turn, userKey) {
  return {
    ...initialState(),
    turn,
    lastUserKey: userKey !== undefined ? userKey : state.lastUserKey,
    // 跨轮保留：Timeline 是否启用过，以及尚未写回的已结算子代理数量。
    timelineUses: state.timelineUses ?? 0,
    pendingTimeline: state.pendingTimeline ?? 0,
    timelineSyncConsumed: state.timelineSyncConsumed ?? 0,
  }
}

/**
 * 处理 agent/pre-step：enter 且未取消时总是 steps+1；
 * 检测到 turn 变化或新的真实用户消息时重置本轮统计与冷却（首次 state.turn===null 不视作 turn 变化）。
 */
export function reduceOnPreStep(state, cfg, payload, decision) {
  if (!cfg?.enabled || decision?.kind !== 'enter' || payload?.signal?.aborted) return state
  const messages = Array.isArray(payload?.messages) ? payload.messages : []
  const userMessage = messages.find((m) => m?.source?.kind === 'user')
  const userKey = userMessage !== undefined ? userKeyOf(userMessage) : undefined
  const turnChanged = state.turn !== null && payload?.turn !== undefined && payload.turn !== state.turn
  const userChanged = userKey !== undefined && userKey !== state.lastUserKey
  const nextTurn = payload?.turn !== undefined ? payload.turn : state.turn
  const next = turnChanged || userChanged
    ? resetTurnStats(state, nextTurn, userChanged ? userKey : undefined)
    : { ...state, turn: nextTurn, lastUserKey: userKey !== undefined ? userKey : state.lastUserKey }
  // 统计本轮新到达的子代理结算通知：source.kind === 'subagent-settled'，每条代表一个子代理已结束。
  const settled = messages.reduce((count, m) => count + (m?.source?.kind === 'subagent-settled' ? 1 : 0), 0)
  return { ...next, steps: next.steps + 1, pendingTimeline: (next.pendingTimeline ?? 0) + settled }
}

/**
 * 处理 tools/post-execute（未取消、根代理；计数仅接受决策）：
 * - 命中 deniedCallIds 的调用先移出集合、跳过计数（门禁拒绝仍会走到 post-execute，最终决策可为 accept 或 block）；
 * - 嵌套调用（parent !== undefined）额外累计 nestedCalls 供诊断；
 * - subagent / subagent_fork 仅成功（result.isError !== true）置 dispatched=true；
 * - 顶层 run_code 容器忽略；其余非豁免叶子调用累计 workCalls（接受后失败的普通调用照常计数）。
 */
export function reduceOnToolPost(state, cfg, exec, result, decision) {
  if (!cfg?.enabled || exec?.signal?.aborted || !isRootExec(exec)) return state
  // 本插件拒绝的 callId 无论 post-execute 最终决策是 accept 还是 block，都要在进入时移出，避免陈旧 id 残留。
  if (exec.callId !== undefined && state.deniedCallIds?.has(exec.callId)) {
    const deniedCallIds = new Set(state.deniedCallIds)
    deniedCallIds.delete(exec.callId)
    return { ...state, deniedCallIds }
  }
  if (decision?.kind !== 'accept') return state
  const name = normalizeToolName(exec.name)
  const next = { ...state }
  if (exec.parent !== undefined) next.nestedCalls = state.nestedCalls + 1
  // 根代理成功调用 timeline_tasks：记录 Timeline 已启用，并视为已把已结算子代理的结果写回（清除待写回计数）。
  if (name === 'timeline_tasks' && result?.isError !== true) {
    next.timelineUses = (state.timelineUses ?? 0) + 1
    // 写回成功即视为已处理完当前所有结算通知：清除待写回计数与已提醒计数。
    next.pendingTimeline = 0
    next.timelineSyncConsumed = 0
    return next
  }
  if (name === 'subagent' || name === 'subagent_fork') {
    if (result?.isError !== true) next.dispatched = true
    return next
  }
  if (name === 'run_code' && exec.parent === undefined) return next
  if (!isExempt(name, cfg)) next.workCalls = state.workCalls + 1
  return next
}

/** 是否应当注入本轮提醒：返回 { prompt:false } 或 { prompt:true, text, summary, remaining }。 */
export function decidePrompt(state, cfg) {
  if (!cfg?.enabled || cfg.mode === 'off' || state.dispatched) return { prompt: false }
  if (state.promptsThisTurn >= cfg.maxPromptsPerTurn) return { prompt: false }
  if (state.steps - state.lastPromptStep < cfg.thresholds.cooldownSteps) return { prompt: false }
  if (state.workCalls < cfg.thresholds.workCalls && state.steps < cfg.thresholds.steps) return { prompt: false }
  const remaining = cfg.maxPromptsPerTurn - (state.promptsThisTurn + 1)
  const text = buildReminder(cfg, { workCalls: state.workCalls, steps: state.steps, remaining })
  return { prompt: true, text, summary: REMINDER_SUMMARY, remaining }
}

/** 记录已注入一次提醒：promptsThisTurn+1，lastPromptStep 取当前步骤。 */
export function recordPrompt(state) {
  return { ...state, promptsThisTurn: state.promptsThisTurn + 1, lastPromptStep: state.steps }
}

/**
 * 门禁判定：返回 { deny:false } 或 { deny:true, reason }。
 * 仅 mode==='gate'、enabled、maxDeniesPerTurn>0 且本轮触发阈值、未派发、未达拒绝上限时，
 * 才拒绝根代理的非豁免调用；顶层 run_code 容器永不拒绝。
 */
export function decideDeny(state, cfg, exec) {
  if (!cfg?.enabled || cfg.mode !== 'gate' || !(cfg.maxDeniesPerTurn > 0)) return { deny: false }
  if (!isRootExec(exec)) return { deny: false }
  if (isExempt(exec.name, cfg)) return { deny: false }
  const name = normalizeToolName(exec.name)
  if (name === 'run_code' && exec.parent === undefined) return { deny: false }
  if (state.dispatched) return { deny: false }
  if (state.workCalls < cfg.thresholds.workCalls) return { deny: false }
  if (state.deniedCount >= cfg.maxDeniesPerTurn) return { deny: false }
  const reason = buildDenyReason(cfg, { workCalls: state.workCalls, steps: state.steps, tool: exec.name })
  return { deny: true, reason }
}

/** 记录拒绝：deniedCount+1；callId 为非空字符串时加入 deniedCallIds。 */
export function recordDeny(state, exec) {
  const deniedCallIds = new Set(state.deniedCallIds)
  if (typeof exec?.callId === 'string' && exec.callId !== '') deniedCallIds.add(exec.callId)
  return { ...state, deniedCount: state.deniedCount + 1, deniedCallIds }
}

/**
 * 子代理完成后的 Timeline 写回同步提醒判定：
 * - requireTimelineSync!=='off'、enabled、有未写回的已结算子代理（pending>0）、且本会话已成功用过 timeline_tasks（timelineUses>0）；
 * - 同一批待写回结果只提醒一次：尚未提醒过的数量 = pendingTimeline - timelineSyncConsumed。
 * 返回 { prompt:false } 或 { prompt:true, text, summary, pending }。
 */
export function decideTimelineSyncPrompt(state, cfg) {
  if (!cfg?.enabled || cfg.requireTimelineSync === 'off' || !cfg.requireTimelineSync) return { prompt: false }
  const pending = state.pendingTimeline ?? 0
  if (pending <= 0) return { prompt: false }
  if ((state.timelineUses ?? 0) <= 0) return { prompt: false }
  if ((state.timelineSyncConsumed ?? 0) >= pending) return { prompt: false }
  const text = buildTimelineSyncPrompt({ pending })
  return { prompt: true, text, summary: TIMELINE_SYNC_SUMMARY, pending }
}

/** 记录已注入一次 Timeline 写回同步提醒。 */
export function recordTimelineSyncPrompt(state) {
  return { ...state, timelineSyncConsumed: (state.timelineSyncConsumed ?? 0) + 1 }
}

/**
 * 子代理完成后写回 Timeline 的门禁判定：仅在 requireTimelineSync==='gate' 时生效；
 * 只拒绝根代理新的 subagent / subagent_fork 派发，普通工具与验收所需的读/测试工具不受影响；
 * 需存在未写回的结算通知（pendingTimeline>0）且本会话已成功用过 timeline_tasks（timelineUses>0）。
 * 返回 { deny:false } 或 { deny:true, reason }。
 */
export function decideTimelineSyncDeny(state, cfg, exec) {
  if (!cfg?.enabled || cfg.requireTimelineSync !== 'gate') return { deny: false }
  if (!isRootExec(exec)) return { deny: false }
  const name = normalizeToolName(exec.name)
  if (name !== 'subagent' && name !== 'subagent_fork') return { deny: false }
  const pending = state.pendingTimeline ?? 0
  if (pending <= 0) return { deny: false }
  if ((state.timelineUses ?? 0) <= 0) return { deny: false }
  return { deny: true, reason: buildTimelineSyncDenyReason({ pending, tool: exec.name }) }
}

/** 记录一次 Timeline 写回门禁拒绝（仅用于诊断计数）。 */
export function recordTimelineSyncDeny(state) {
  return { ...state, timelineSyncDeniedCount: (state.timelineSyncDeniedCount ?? 0) + 1 }
}
