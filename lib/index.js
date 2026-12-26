/**
 * dsh-parallel-dispatch Host 入口：把 core.js 的纯状态机接到宿主事件。
 * 观测（agent/pre-step + tools/post-execute）常开；提醒默认开；门禁仅在
 * apply 时 enabled && mode==='gate' && maxDeniesPerTurn>0 才注册 tools/pre-execute。
 * 配置由 schema.js 声明并供插件页表单投影；除 enabled 外字段可热更新。
 */
import {
  normalizeConfig, initialState, reduceOnPreStep, reduceOnToolPost,
  decidePrompt, recordPrompt, decideDeny, recordDeny,
  decideTimelineSyncPrompt, recordTimelineSyncPrompt, decideTimelineSyncDeny, recordTimelineSyncDeny,
  isRootAgent, isRootExec,
} from './core.js'
import { createUserMessage } from './host-runtime.js'
import { Config } from './schema.js'

export const name = 'dsh-parallel-dispatch'
export const inject = []
export const SOURCE_KIND = 'parallel-dispatch'
export { Config }

/** 门禁钩子是否应在 apply 时注册（以及已注册 handler 内是否放行）。 */
export function gateActive(cfg) {
  return cfg.enabled === true && cfg.mode === 'gate' && cfg.maxDeniesPerTurn > 0
}

/** Timeline 写回同步门禁是否应在 apply 时注册（以及已注册 handler 内是否放行）。 */
export function syncGateActive(cfg) {
  return cfg.enabled === true && cfg.requireTimelineSync === 'gate'
}

/**
 * 插件工厂：依赖可注入以便单测。
 * @param {{createUserMessage?: typeof createUserMessage}} [deps]
 */
export function createPlugin(deps = {}) {
  const makeUserMessage = deps.createUserMessage ?? createUserMessage

  /** @param {any} ctx @param {unknown} rawConfig */
  function apply(ctx, rawConfig) {
    const readRaw = () => (rawConfig && typeof rawConfig.get === 'function' ? rawConfig.get() : rawConfig)
    const read = () => normalizeConfig(readRaw())
    let cfg = read()
    // 按 agent.session 存状态；WeakMap 随会话垃圾回收，不产生会话事件。
    const states = new WeakMap()
    const stateOf = (agent) => {
      const session = agent?.session
      if (!session) return null
      let state = states.get(session)
      if (!state) { state = initialState(); states.set(session, state) }
      return state
    }
    const save = (agent, state) => { if (agent?.session) states.set(agent.session, state) }

    ctx.on?.('agent/pre-step', async (payload, next) => {
      const decision = await next()
      try {
        const agent = payload?.agent
        if (!isRootAgent(agent)) return decision
        if (!decision || decision.kind !== 'enter') return decision
        if (payload?.signal?.aborted) return decision
        cfg = read()
        let state = reduceOnPreStep(stateOf(agent), cfg, payload, decision)
        // 先构造消息，全部成功后再记账，避免构造异常时消耗提醒配额或推进冷却。
        const notices = []
        let nextState = state
        const syncResult = decideTimelineSyncPrompt(nextState, cfg)
        if (syncResult.prompt) {
          notices.push(makeUserMessage({
            content: [{ type: 'text', text: syncResult.text }],
            source: { kind: SOURCE_KIND, form: 'notice', summary: syncResult.summary },
          }))
          nextState = recordTimelineSyncPrompt(nextState)
        }
        const result = decidePrompt(nextState, cfg)
        if (result.prompt) {
          notices.push(makeUserMessage({
            content: [{ type: 'text', text: result.text }],
            source: { kind: SOURCE_KIND, form: 'notice', summary: result.summary },
          }))
          nextState = recordPrompt(nextState)
        }
        if (notices.length === 0) {
          save(agent, nextState)
          return decision
        }
        if (syncResult.prompt) ctx.logger?.info?.(`[parallel-dispatch] timeline sync reminder injected (pending=${syncResult.pending}, timelineUses=${nextState.timelineUses})`)
        if (result.prompt) ctx.logger?.info?.(`[parallel-dispatch] reminder #${nextState.promptsThisTurn} injected (workCalls=${nextState.workCalls}, steps=${nextState.steps})`)
        save(agent, nextState)
        const existing = Array.isArray(decision.messages) ? decision.messages : []
        return { ...decision, messages: [...existing, ...notices] }
      } catch (error) {
        ctx.logger?.warn?.(`[parallel-dispatch] pre-step skipped: ${error?.message ?? error}`)
        return decision
      }
    })

    ctx.on?.('tools/post-execute', async (exec, result, next) => {
      const decision = await next()
      try {
        if (!isRootExec(exec)) return decision
        cfg = read()
        if (!cfg.enabled) return decision
        // 非 accept 也传给 reduceOnToolPost：它只清理 deniedCallIds，不计数。
        const agent = exec.agent
        const prev = stateOf(agent)
        const nextState = reduceOnToolPost(prev, cfg, exec, result, decision)
        if (nextState !== prev) save(agent, nextState)
      } catch (error) {
        ctx.logger?.warn?.(`[parallel-dispatch] post-execute observe failed: ${error?.message ?? error}`)
      }
      return decision
    })

    // 仅主门禁或 Timeline 写回同步门禁需要时注册 pre-execute，避免 remind/off 模式进入该 waterfall。
    if (gateActive(cfg) || syncGateActive(cfg)) {
      ctx.on?.('tools/pre-execute', async (exec, next) => {
        try {
          cfg = read()
          const mainGate = gateActive(cfg)
          const syncGate = syncGateActive(cfg)
          if (!mainGate && !syncGate) return next()
          if (!exec?.agent?.session) return next()
          const state = stateOf(exec.agent)
          if (mainGate) {
            const verdict = decideDeny(state, cfg, exec)
            if (verdict.deny) {
              // 先记账并立即返回 deny；日志异常不得把已拒绝的调用改成放行。
              save(exec.agent, recordDeny(state, exec))
              try {
                ctx.logger?.info?.(`[parallel-dispatch] denied ${exec.name} (workCalls=${state.workCalls}, denied=${state.deniedCount + 1})`)
              } catch { /* 日志失败不影响拒绝结果 */ }
              return { kind: 'deny', reason: verdict.reason }
            }
          }
          if (syncGate) {
            const syncVerdict = decideTimelineSyncDeny(state, cfg, exec)
            if (syncVerdict.deny) {
              save(exec.agent, recordTimelineSyncDeny(state))
              try {
                ctx.logger?.info?.(`[parallel-dispatch] timeline-sync denied ${exec.name} (pendingTimeline=${state.pendingTimeline})`)
              } catch { /* 日志失败不影响拒绝结果 */ }
              return { kind: 'deny', reason: syncVerdict.reason }
            }
          }
          return next()
        } catch (error) {
          // 门禁自身异常时放行，不因策略插件故障阻断工具调用
          ctx.logger?.warn?.(`[parallel-dispatch] pre-execute gate error, allowing: ${error?.message ?? error}`)
          return next()
        }
      })
    }
  }

  return { apply }
}

const plugin = createPlugin()

/** 宿主插件入口：转发到模块级单例，并告知 settings 不自动生成重复表单。 */
export function apply(ctx, config) {
  const result = plugin.apply(ctx, config)
  if (typeof ctx?.inject === 'function') {
    ctx.inject(['settings'], (settingsCtx) => {
      const settings = settingsCtx.get?.('settings')
      if (settings && typeof settings.configure === 'function') {
        settingsCtx.effect(() => settings.configure({ auto: false }, ctx.fiber), 'dsh-parallel-dispatch: settings presentation')
      }
    })
  }
  return result
}

export default { name, inject, apply, Config }
