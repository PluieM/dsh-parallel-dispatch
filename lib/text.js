/**
 * dsh-parallel-dispatch 提醒文案、门禁拒绝理由模板与占位符替换（内置简体中文）。
 */

/**
 * 提醒正文内置模板：
 * - 固定 5 行、每行不超过 120 字；
 * - {{workCalls}}、{{steps}} 取状态真实计数；{{remaining}} 为本次之后本轮还能注入的提醒次数（不含本次）；
 * - 只给出通用并行派发建议：提示评估可并行的子任务、派发前拆清子任务与验收标准（可记入 timeline 或 team_task）、同条消息并发派发、返回后逐项验收再合并；
 * - 思考强度默认沿用已配置的子代理默认值（未配置则继承父级）；确需调整时用 subagent 在同一次调用中同时传 provider、model、reasoning_effort，内置 subagent_fork 无这三个字段；
 * - 不引用特定工作区规则（如某个 AGENTS.md 版本的章节、数值判据或例外清单）；是否派发及例外以当前项目规则为准，用户可用 reminderText 覆盖。
 */
export const DEFAULT_REMINDER_TEMPLATE = [
  '并行派发提醒：本轮已统计 {{workCalls}} 次非豁免工具调用（步数 {{steps}}），尚未派发任何子代理。',
  '若当前任务包含互不依赖、可分开推进的子任务（如改动多个独立文件、多路独立取证），可考虑拆分为并行子任务后派发。',
  '派发前先拆清子任务与验收标准（可记入 timeline 或 team_task），再用 subagent / subagent_fork 在同一条消息内并发派发，返回后逐项验收再合并。',
  '思考强度默认沿用已配置的子代理默认值（未配置则继承父级）；确需调整时用 subagent 同一次调用传入 provider、model、reasoning_effort（内置 subagent_fork 无这三个字段）。',
  '是否派发及例外以当前项目规则为准；未派发时请说明原因。本轮还可提醒 {{remaining}} 次。',
].join('\n')

/**
 * 门禁拒绝理由内置三段式模板：
 * 第一段引用真实计数；第二段给出可立即执行的评估与派发建议；第三段说明不适用时须说明原因（以当前项目规则为准），并声明本次调用未执行。
 * 不引用特定工作区规则或某个 AGENTS.md 版本的条款/例外清单，用户可用 denyReasonTemplate 覆盖。
 */
export const DEFAULT_DENY_TEMPLATE = [
  '本轮已执行 {{workCalls}} 次非派发工具调用（步数 {{steps}}），尚未派发任何子代理。',
  '下一步请评估是否可用 subagent / subagent_fork 并行派发互不依赖的子任务（同一条消息内并发发起多个）；团队模式可用时先用 team_task_create 记录任务。',
  '若当前任务不适合并行派发（如高度耦合、需连续上下文、信息不足，或项目规则另有规定），请在回复中说明原因。本次调用（{{tool}}）未执行。',
].join('\n')

/** 提醒 notice 的 source.summary（≤120 字）。 */
export const REMINDER_SUMMARY = '并行派发提醒：本轮尚未派发子代理；若任务可拆分为互不依赖的子任务，请考虑并行派发。'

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
/**
 * 子代理完成后写回 Timeline 的提醒正文内置模板：
 * - 固定 3 行（每行不超过 120 字）；
 * - {{pending}} 为已结算但尚未写回 Timeline 的子代理数量；
 * - 仅在本次会话成功调用过 timeline_tasks 时触发。
 */
export const DEFAULT_TIMELINE_SYNC_PROMPT_TEMPLATE = [
  '子代理完成提醒：本轮有 {{pending}} 个子代理已结束，其结果尚未写回 Timeline。',
  '请先验收子代理结果，再用 timeline_tasks 把对应任务的 done/status、note 与剩余工作写回。',
  '写回后本提醒自动解除；requireTimelineSync=gate 时，写回前新的 subagent / subagent_fork 派发会被拒绝。',
].join('\n')

/**
 * 子代理完成后写回 Timeline 的拒绝理由内置模板（两段式）：
 * 第一段说明有待写回结果与本次被拒调用；第二段给出可立即执行的写回动作。
 */
export const DEFAULT_TIMELINE_SYNC_DENY_TEMPLATE = [
  '子代理完成提醒：有 {{pending}} 个子代理已结束但结果尚未写回 Timeline，本次调用（{{tool}}）被拒绝。',
  '请先验收子代理结果，成功调用 timeline_tasks 把对应任务的状态与结论写回后，再发起新的派发。',
].join('\n')

/** 子代理完成提醒 notice 的 source.summary（≤120 字）。 */
export const TIMELINE_SYNC_SUMMARY = '子代理完成提醒：请先验收结果，再用 timeline_tasks 写回对应任务的状态与结论。'

/** 渲染子代理完成后写回 Timeline 的提醒正文（无自定义模板配置项时使用内置模板）。 */
export function buildTimelineSyncPrompt(vars = {}) {
  return renderTemplate(DEFAULT_TIMELINE_SYNC_PROMPT_TEMPLATE, vars)
}

/** 渲染子代理完成后写回 Timeline 的拒绝理由。 */
export function buildTimelineSyncDenyReason(vars = {}) {
  return renderTemplate(DEFAULT_TIMELINE_SYNC_DENY_TEMPLATE, vars)
}

