/**
 * dsh-parallel-dispatch 提醒文案、门禁拒绝理由模板与占位符替换（内置简体中文）。
 */

/**
 * 提醒正文内置模板：
 * - 固定 5 行、每行不超过 120 字；
 * - {{workCalls}}、{{steps}} 取状态真实计数；{{remaining}} 为本轮剩余提醒次数（已含本次）；
 * - 覆盖 AGENTS.md 第八节判据、扇出四步、subagent/subagent_fork 同条消息并发与 team_task_create。
 */
export const DEFAULT_REMINDER_TEMPLATE = [
  '并行派发提醒：本轮已执行 {{workCalls}} 次非派发工具调用（步数 {{steps}}），尚未派发任何子代理。',
  'AGENTS.md 第八节判据：≥3 个互不依赖文件/模块、≥2 路独立取证、≥8 次工具调用、≥2 个独立产物；命中即应扇出。',
  '四步：何时扇出（命中哪条判据）→一次派几条（按独立子任务数，同一条消息内并发）→怎么发（subagent / subagent_fork）→回来核对（逐项验收后合并）。',
  '下一步：用 subagent / subagent_fork 在同一条消息内并发派发互不依赖子任务；团队模式可用时先用 team_task_create 记录任务。',
  '不可派发的例外须来自 AGENTS.md 例外清单并在回复中说明；本轮剩余提醒 {{remaining}} 次。',
].join('\n')

/**
 * 门禁拒绝理由内置三段式模板：
 * 第一段引用真实计数；第二段给出可立即执行的派发整改；第三段列清 AGENTS.md 例外清单原文并声明本次调用未执行。
 */
export const DEFAULT_DENY_TEMPLATE = [
  '本轮已执行 {{workCalls}} 次非派发工具调用（步数 {{steps}}），尚未派发任何子代理。',
  '下一步请先用 subagent / subagent_fork 并行派发互不依赖的子任务（同一条消息内并发发起多个）；团队模式可用时先用 team_task_create 记录任务。',
  '仅当命中 AGENTS.md 例外清单（同一文件内高耦合的纯改动、必须连续上下文才能推进的调试、总工作量不足 2 次工具调用、派发所需信息尚未取得）时可不派发，并在回复中说明具体例外。本次调用（{{tool}}）未执行。',
].join('\n')

/** 提醒 notice 的 source.summary（≤120 字）。 */
export const REMINDER_SUMMARY = '并行派发提醒：命中 AGENTS.md 第八节判据时，在同一条消息内并发派发互不依赖的子任务。'

/**
 * 占位符替换：把模板中的 {{key}} 替换为 vars[key]（缺失视为空串）；
 * template 不是字符串时返回空串；vars 非对象按空对象处理。
 */
export function renderTemplate(template, vars = {}) {
  if (typeof template !== 'string') return ''
  const values = vars && typeof vars === 'object' ? vars : {}
  return template.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_m, key) => (values[key] === undefined || values[key] === null ? '' : String(values[key])))
}

/** 渲染提醒正文：cfg.reminderText 为空（null/空串/非字符串）时用内置模板。 */
export function buildReminder(cfg, vars = {}) {
  const template = cfg && typeof cfg.reminderText === 'string' && cfg.reminderText.trim() !== ''
    ? cfg.reminderText
    : DEFAULT_REMINDER_TEMPLATE
  return renderTemplate(template, vars)
}

/** 渲染门禁拒绝理由：cfg.denyReasonTemplate 为空时用内置三段式模板。 */
export function buildDenyReason(cfg, vars = {}) {
  const template = cfg && typeof cfg.denyReasonTemplate === 'string' && cfg.denyReasonTemplate.trim() !== ''
    ? cfg.denyReasonTemplate
    : DEFAULT_DENY_TEMPLATE
  return renderTemplate(template, vars)
}
