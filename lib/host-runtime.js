/**
 * 本地宿主运行时适配：
 * 不静态导入 @deepseek-ai/* 实体包，仅使用 DSH 公开扩展点约定构造工具定义与消息对象。
 */
import { randomUUID } from 'node:crypto'

/** 递归冻结对象图（遍历自身所有键，含 Symbol 键；已冻结节点跳过）。 */
export function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key])
  }
  return value
}

/**
 * 创建不可变的 user 角色消息（与宿主 createUserMessage 同等字段：id/role/content/source）。
 * notice 来源的 summary 须在 120 字内，超长截断并以「…」结尾。
 * @param {{content: object[], source?: object}} input
 */
export function createUserMessage(input) {
  const source = input?.source ?? {}
  let normalizedSource = source
  if (source.form === 'notice' && typeof source.summary === 'string' && source.summary.length > 120) {
    normalizedSource = { ...source, summary: `${source.summary.slice(0, 119)}…` }
  }
  return deepFreeze(structuredClone({
    ...input,
    role: 'user',
    id: randomUUID(),
    source: normalizedSource,
  }))
}

/** 原样返回工具定义（真实宿主上的默认 definer；测试可注入替身）。 */
export function passThroughToolDefinition(definition) { return definition }
