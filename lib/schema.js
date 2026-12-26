/**
 * Host 配置 schema：供 DSH 插件页配置表单投影、校验与热更新使用。
 *
 * 字段使用宽松的 Schema.any() 并给出默认值；历史配置中的非法值由 core.js 的
 * normalizeConfig 逐项回退默认，不因 schema 拒绝而令插件无法激活。
 * enabled 保持普通字段（关闭后需重载插件才卸载监听器），不进入配置表单；
 * 其余字段均声明 volatile：通过插件页保存后由 Loader 原地更新引用，无需重启。
 */
import Schema from '@deepseek-ai/schemastery'
import { DEFAULT_CONFIG } from './core.js'

/** 生成带默认值的宽松字段 schema。 */
function field(defaultValue) {
  return Schema.any().default(defaultValue)
}

/** 插件配置 schema：除 enabled 外的可调字段均为 volatile。 */
export const Config = Schema.object({
  enabled: field(DEFAULT_CONFIG.enabled).description('功能总开关：在配置文件中修改；关闭后需重载插件才会卸载监听器'),
  mode: field(DEFAULT_CONFIG.mode).description('运行模式：remind 只提醒 / gate 提醒并拦截 / off 只观测不提示').volatile(),
  thresholds: Schema.object({
    workCalls: field(DEFAULT_CONFIG.thresholds.workCalls).description('触发阈值的非派发工具调用次数（正整数，默认 8）'),
    steps: field(DEFAULT_CONFIG.thresholds.steps).description('触发阈值的模型步数（正整数，默认 8）'),
    cooldownSteps: field(DEFAULT_CONFIG.thresholds.cooldownSteps).description('两次提醒间的最小步数间隔（非负整数，默认 4）'),
  }).default({ ...DEFAULT_CONFIG.thresholds }).loose().description('提醒与门禁的触发阈值').volatile(),
  maxPromptsPerTurn: field(DEFAULT_CONFIG.maxPromptsPerTurn).description('每轮最多提醒次数（1..10，默认 2）').volatile(),
  maxDeniesPerTurn: field(DEFAULT_CONFIG.maxDeniesPerTurn).description('每轮最多拦截次数（0..10，默认 3）').volatile(),
  exemptTools: field([...DEFAULT_CONFIG.exemptTools]).description('豁免工具名列表：不计数、不拦截').volatile(),
  reminderText: field(DEFAULT_CONFIG.reminderText).description('自定义提醒模板；null 或空表示使用内置模板').volatile(),
  denyReasonTemplate: field(DEFAULT_CONFIG.denyReasonTemplate).description('自定义拒绝理由模板；null 或空表示使用内置模板').volatile(),
  requireTimelineSync: field(DEFAULT_CONFIG.requireTimelineSync).description('子代理完成后写回 Timeline：off 关闭 / remind 仅提醒（默认）/ gate 写回前拒绝新的 subagent 与 subagent_fork 派发').volatile(),
})

export default Config
