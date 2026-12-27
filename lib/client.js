/**
 * dsh-parallel-dispatch 浏览器端配置界面（手写 CJS bundle，不经构建）。
 *
 * 由宿主模块加载器经 window.__ModuleLoader__.load 注册惰性工厂；工厂体为纯
 * CJS，仅尝试 require("react")，不导入任何宿主客户端包或第三方依赖。真正的
 * 副作用（注册语言、挂载样式、注册槽位）全部推迟到宿主调用 apply(ctx) 时。
 * 仅在插件行配置页（plugins.row.config）注册，不注册 settings.section。
 */
(function (root) {
  if (!root || !root.__ModuleLoader__ || typeof root.__ModuleLoader__.load !== "function") return;

  root.__ModuleLoader__.load({
    id: "dsh-parallel-dispatch",
    factory: function (require) {
      var module = { exports: {} };
      var exports = module.exports;

      var React = null;
      try { React = require("react") || null; } catch (error) { React = null; }

      var NS = "dsh-parallel-dispatch";
      var ROW_ID = "dsh-parallel-dispatch";
      var SLOT_KEY = "dsh-parallel-dispatch#dsh-parallel-dispatch";

      // ---------------------------------------------------------------- 文案
      var UI_zh = {
        summary: "在根代理命中派发阈值时注入并行派发提醒；默认 remind 只提醒不拦截，gate 模式可按阈值拒绝未派发的调用。",
        loading: "加载中…",
        unavailable: "当前没有可编辑的配置。",
        readOnly: "当前配置不可写（只读）。",
        save: "保存",
        saving: "保存中…",
        saved: "已保存",
        revert: "还原",
        dirty: "有未保存的修改",
        noChange: "没有修改",
        invalidDraft: "草稿中存在非法字段，请先修正后再保存。",
        saveFailed: "保存失败：保存被拒或配置已更新，请还原后重试。",
        saveRejected: "保存被拒绝：",
        errMode: "请选择合法的运行模式（remind、gate 或 off）。",
        errSyncMode: "请选择合法的写回同步模式（off、remind 或 gate）。",
        errPositiveInt: "请输入正整数（不小于 1）。",
        errNonNegativeInt: "请输入非负整数（不小于 0）。",
        errRangeOneToTen: "请输入 1 到 10 之间的整数。",
        errRangeZeroToTen: "请输入 0 到 10 之间的整数。",
        errExemptTools: "至少保留一个豁免工具名（每行一个）。",
        secMode: "运行模式",
        mode: "模式",
        modeHint: "选择提醒与门禁行为；默认 remind 仅在阈值处注入提醒。切到 gate 后需重载插件或重拨插件行开关才会注册门禁钩子；切出 gate 对已注册钩子立即生效。",
        modeRemind: "remind — 默认，只提醒不拦截",
        modeGate: "gate — 提醒并按阈值拒绝未派发的调用",
        modeOff: "off — 关闭提醒与门禁",
        modeDetailRemind: "remind（默认）：统计根代理的非豁免工具调用与模型步数，达到阈值后注入并行派发提醒；每轮提醒次数与冷却步数受下方阈值配置约束；不会拒绝或拦截任何工具调用。",
        modeDetailGate: "gate：在提醒的基础上，根代理尚未派发子代理且非豁免工具调用达到 workCalls 阈值时，拒绝普通工具调用（顶层 run_code 容器与豁免工具除外），直到派发子代理、达到每轮拒绝上限或切出 gate。门禁钩子仅在插件加载/重载时 mode 为 gate 且 maxDeniesPerTurn > 0 才注册：切到 gate 后需重载插件或重拨插件行开关；切出 gate 立即停止拒绝。",
        modeDetailOff: "off：不注入提醒，也不注册或执行门禁拒绝；仍保留基础观测计数。",
        secTimelineSync: "子代理完成后写回 Timeline",
        requireTimelineSync: "写回同步模式（requireTimelineSync）",
        requireTimelineSyncHint: "检测到子代理完成通知（subagent-settled）后如何要求根代理写回 timeline。默认 remind：在下一步提醒验收并用 timeline_tasks 写回；gate：写回前拒绝根代理新的 subagent / subagent_fork 派发；off：关闭。仅在本次会话已成功用过 timeline_tasks 时生效；从其他档位切到 gate 需重载插件或重拨插件行开关，切出 gate 立即生效。",
        syncOff: "off — 关闭",
        syncRemind: "remind（默认）— 仅提醒",
        syncGate: "gate — 写回前拒绝新派发",
        timelineSyncDetailRemind: "remind（默认）：子代理结算通知到达根代理后，在下一步注入一条提醒，要求先验收结果并用 timeline_tasks 把结果与状态写回；成功写回后自动解除，不占用主提醒次数上限。",
        timelineSyncDetailGate: "gate：在提醒的基础上，若结果尚未写回 Timeline，则拒绝根代理接下来的 subagent / subagent_fork 派发，直到成功调用 timeline_tasks 写回；其他工具（含验收所需的读取与测试）不受影响。需重载插件或重拨插件行开关后生效，切出 gate 立即生效。",
        timelineSyncDetailOff: "off：不提醒也不拦截子代理完成后的 Timeline 写回。",
        enabledNote: "enabled 总开关由配置文件中的 enabled 字段控制（关闭后插件不运行，停止观测与门禁）；插件管理器的行开关控制整个插件是否加载运行。两者都不在本表单中修改。",
        secThresholds: "阈值与每轮上限",
        thresholdsHint: "workCalls 按根代理非豁免叶子工具调用计，steps 按模型步骤计；cooldownSteps 是两次提醒之间的最小步数间隔；maxPromptsPerTurn 限制每轮提醒次数（1–10）；maxDeniesPerTurn 限制每轮门禁拒绝次数（0–10，0 表示不拒绝）。",
        workCalls: "工作调用阈值（workCalls）",
        workCallsHint: "本轮非豁免工具调用达到该值即命中提醒阈值；默认 8，须为正整数。",
        steps: "模型步数阈值（steps）",
        stepsHint: "本轮模型步数达到该值即命中提醒阈值；默认 8，须为正整数。",
        cooldownSteps: "提醒冷却步数（cooldownSteps）",
        cooldownStepsHint: "两次提醒之间至少间隔的模型步数；默认 4，须为非负整数（0 表示不额外冷却）。",
        maxPromptsPerTurn: "每轮提醒次数上限（maxPromptsPerTurn）",
        maxPromptsPerTurnHint: "本轮最多注入的提醒条数；默认 2，须为 1 到 10 的整数。",
        maxDeniesPerTurn: "每轮拒绝次数上限（maxDeniesPerTurn）",
        maxDeniesPerTurnHint: "gate 模式下本轮最多拒绝的非豁免调用次数；默认 3，须为 0 到 10 的整数，0 表示不执行门禁拒绝。",
        secExempt: "豁免工具",
        exemptTools: "豁免工具列表（exemptTools）",
        exemptToolsHint: "每行一个工具名，至少保留一行；豁免工具既不计数也不被门禁拒绝，匹配时忽略命名空间前缀（取最后一个点之后的裸名）。默认 17 项：subagent、subagent_fork、list_agents、wait_agent、send_message、team_task_create、team_task_get、team_task_list、team_task_update、skill、ask_user_question、timeline_tree、timeline_tasks、timeline_pull、timeline_read、timeline_reply、compress。",
        exemptToolsPlaceholder: "每行一个工具名，例如：subagent",
        secText: "自定义文案",
        textHint: "留空即使用内置模板；填写后完全覆盖内置模板并原样保存（仅首尾全空白的值视为空）。",
        reminderText: "提醒正文模板（reminderText）",
        reminderTextHint: "留空使用内置 5 行通用模板（不引用特定项目的 AGENTS.md 或规则条目）；可用占位符 {{workCalls}}（本轮非豁免工作调用数）、{{steps}}（本轮步数）、{{remaining}}（本次之后本轮还可触发的提醒次数，不含本次）。",
        reminderTextPlaceholder: "留空使用内置 5 行提醒模板",
        denyReasonTemplate: "门禁拒绝理由模板（denyReasonTemplate）",
        denyReasonTemplateHint: "留空使用内置三段式通用拒绝理由模板（不列举特定项目的规则或例外清单）；可用占位符 {{workCalls}}、{{steps}}、{{tool}}（被拒绝的工具调用名）。",
        denyReasonTemplatePlaceholder: "留空使用内置三段式拒绝理由模板",
      };
      var UI_en = {
        summary: "Injects parallel-dispatch reminders when root agents hit dispatch thresholds; the default remind mode only reminds, while gate mode can deny undispatched tool calls by threshold.",
        loading: "Loading…",
        unavailable: "No editable configuration is available right now.",
        readOnly: "This configuration is read-only.",
        save: "Save",
        saving: "Saving…",
        saved: "Saved",
        revert: "Revert",
        dirty: "Unsaved changes",
        noChange: "No changes",
        invalidDraft: "Fix the invalid fields before saving.",
        saveFailed: "Save failed: the save was rejected or the configuration was updated. Revert and try again.",
        saveRejected: "Save rejected: ",
        errMode: "Choose a valid mode (remind, gate or off).",
        errSyncMode: "Choose a valid write-back sync mode (off, remind or gate).",
        errPositiveInt: "Enter a positive integer (at least 1).",
        errNonNegativeInt: "Enter a non-negative integer (at least 0).",
        errRangeOneToTen: "Enter an integer between 1 and 10.",
        errRangeZeroToTen: "Enter an integer between 0 and 10.",
        errExemptTools: "Keep at least one exempt tool name (one per line).",
        secMode: "Run mode",
        mode: "Mode",
        modeHint: "Choose reminder and gate behavior; the default remind mode only injects reminders at thresholds. Switching to gate requires reloading the plugin or toggling the plugin row switch to register the gate hook; switching out of gate stops denials immediately.",
        modeRemind: "remind — default, remind without denying",
        modeGate: "gate — remind and deny undispatched calls by threshold",
        modeOff: "off — disable reminders and gate",
        modeDetailRemind: "remind (default): counts non-exempt root tool calls and model steps, injecting parallel-dispatch reminders at thresholds; per-turn reminder limits and cooldown steps follow the thresholds below; never denies or blocks any tool call.",
        modeDetailGate: "gate: on top of reminders, denies ordinary root tool calls once workCalls is reached without any dispatched subagent (top-level run_code containers and exempt tools excluded), until a subagent is dispatched, maxDeniesPerTurn is reached or the mode leaves gate. The gate hook is registered only when the plugin is loaded/reloaded with mode gate and maxDeniesPerTurn > 0: switching to gate requires reloading the plugin or toggling the plugin row switch; switching out of gate stops denials immediately.",
        modeDetailOff: "off: no reminders and no gate denials; basic observation counters remain.",
        secTimelineSync: "Write back to Timeline after subagents finish",
        requireTimelineSync: "Write-back sync mode (requireTimelineSync)",
        requireTimelineSyncHint: "How the root agent is required to write results back to timeline after subagent settlement notices (subagent-settled) arrive. Default remind: remind on the next step to verify and write back with timeline_tasks; gate: deny new root subagent / subagent_fork dispatches until written back; off: disabled. Only applies when timeline_tasks has succeeded in this session; switching to gate requires reloading the plugin or toggling the plugin row switch, switching out of gate stops denials immediately.",
        syncOff: "off — disabled",
        syncRemind: "remind (default) — remind only",
        syncGate: "gate — deny new dispatches until written back",
        timelineSyncDetailRemind: "remind (default): once a subagent settlement notice reaches the root agent, inject a reminder on the next step to verify the result and write it back with timeline_tasks; cleared after a successful write-back and does not consume the main reminder quota.",
        timelineSyncDetailGate: "gate: on top of the reminder, while results remain unwritten to Timeline, deny the root agent's next subagent / subagent_fork dispatches until a successful timeline_tasks write-back; other tools (including reads and tests needed for verification) are unaffected. Requires reloading the plugin or toggling the plugin row switch to take effect; switching out of gate stops denials immediately.",
        timelineSyncDetailOff: "off: no reminder and no denial for Timeline write-back after subagent settlement.",
        enabledNote: "The enabled master switch is controlled by the enabled field in the configuration file (when off the plugin stops running and observing); the plugin manager row switch controls whether the whole plugin is loaded and runs. Neither is edited in this form.",
        secThresholds: "Thresholds and per-turn caps",
        thresholdsHint: "workCalls counts non-exempt leaf tool calls by the root agent and steps counts model steps; cooldownSteps is the minimum step gap between reminders; maxPromptsPerTurn caps reminders per turn (1–10); maxDeniesPerTurn caps gate denials per turn (0–10, 0 means no denials).",
        workCalls: "Work call threshold (workCalls)",
        workCallsHint: "When non-exempt tool calls in this turn reach this value, the reminder threshold is hit; default 8, must be a positive integer.",
        steps: "Model step threshold (steps)",
        stepsHint: "When model steps in this turn reach this value, the reminder threshold is hit; default 8, must be a positive integer.",
        cooldownSteps: "Reminder cooldown steps (cooldownSteps)",
        cooldownStepsHint: "Minimum model steps between two reminders; default 4, must be a non-negative integer (0 means no extra cooldown).",
        maxPromptsPerTurn: "Max reminders per turn (maxPromptsPerTurn)",
        maxPromptsPerTurnHint: "Maximum reminders injected in one turn; default 2, must be an integer from 1 to 10.",
        maxDeniesPerTurn: "Max denials per turn (maxDeniesPerTurn)",
        maxDeniesPerTurnHint: "Maximum non-exempt calls denied in one turn in gate mode; default 3, must be an integer from 0 to 10, 0 means no gate denials.",
        secExempt: "Exempt tools",
        exemptTools: "Exempt tool list (exemptTools)",
        exemptToolsHint: "One tool name per line, at least one line required; exempt tools are neither counted nor denied, and matching ignores any namespace prefix (taking the bare name after the last dot). Default 17 entries: subagent, subagent_fork, list_agents, wait_agent, send_message, team_task_create, team_task_get, team_task_list, team_task_update, skill, ask_user_question, timeline_tree, timeline_tasks, timeline_pull, timeline_read, timeline_reply, compress.",
        exemptToolsPlaceholder: "One tool name per line, for example: subagent",
        secText: "Custom text",
        textHint: "Leave empty to use the built-in template; a filled value completely overrides it and is saved verbatim (only values that are entirely whitespace count as empty).",
        reminderText: "Reminder body template (reminderText)",
        reminderTextHint: "Leave empty to use the built-in 5-line generic template (it cites no project-specific AGENTS.md or rule clauses); placeholders {{workCalls}} (non-exempt work calls this turn), {{steps}} (steps this turn) and {{remaining}} (further reminders still available after this one, not counting it) are supported.",
        reminderTextPlaceholder: "Leave empty to use the built-in 5-line reminder template",
        denyReasonTemplate: "Gate deny reason template (denyReasonTemplate)",
        denyReasonTemplateHint: "Leave empty to use the built-in three-paragraph generic deny reason template (it lists no project-specific rules or exception lists); placeholders {{workCalls}}, {{steps}} and {{tool}} (the denied tool call name) are supported.",
        denyReasonTemplatePlaceholder: "Leave empty to use the built-in three-paragraph deny reason template",
      };

      // ---------------------------------------------------------------- 纯逻辑
      var MODES = ["remind", "gate", "off"];
      var SYNC_MODES = ["off", "remind", "gate"];
      function normalizeSyncMode(value) {
        if (typeof value !== "string") return DEFAULTS.requireTimelineSync;
        var raw = value.trim();
        return SYNC_MODES.indexOf(raw) !== -1 ? raw : DEFAULTS.requireTimelineSync;
      }
      // 同步点：与宿主 lib/core.js 的 DEFAULT_CONFIG 对应字段保持一致；仅表单可编辑字段，不含 enabled。
      // DEFAULTS 使用与宿主相同的数值类型，草稿（normalizeDraft 输出）中数值字段为字符串。
      var DEFAULTS = {
        mode: "remind",
        thresholds: { workCalls: 8, steps: 8, cooldownSteps: 4 },
        maxPromptsPerTurn: 2,
        maxDeniesPerTurn: 3,
        exemptTools: [
          "subagent", "subagent_fork", "list_agents", "wait_agent", "send_message",
          "team_task_create", "team_task_get", "team_task_list", "team_task_update",
          "skill", "ask_user_question",
          "timeline_tree", "timeline_tasks", "timeline_pull", "timeline_read", "timeline_reply",
          "compress",
        ],
        reminderText: null,
        denyReasonTemplate: null,
        requireTimelineSync: "remind",
      };

      function isPlainObject(value) {
        return value !== null && typeof value === "object" && !Array.isArray(value);
      }

      function normalizeMode(value) {
        if (typeof value !== "string") return DEFAULTS.mode;
        var raw = value.trim();
        return MODES.indexOf(raw) !== -1 ? raw : DEFAULTS.mode;
      }

      /** 把多行文本拆成去除首尾空白、丢弃空行的行数组；非字符串按空文本处理。 */
      function splitLines(text) {
        if (typeof text !== "string") return [];
        var result = [];
        var lines = text.split(/\r?\n/);
        for (var i = 0; i < lines.length; i += 1) {
          var line = lines[i].trim();
          if (line !== "") result.push(line);
        }
        return result;
      }

      /** 数组 -> 多行草稿文本：逐项 trim，丢弃非字符串与空项；结果为空时回退默认。 */
      function listToText(value, fallback) {
        if (!Array.isArray(value)) return fallback.join("\n");
        var lines = [];
        for (var i = 0; i < value.length; i += 1) {
          if (typeof value[i] !== "string") continue;
          var item = value[i].trim();
          if (item !== "") lines.push(item);
        }
        return lines.length === 0 ? fallback.join("\n") : lines.join("\n");
      }

      /** 宿主快照数值校验：必须是有限安全整数且位于 min..max（max 为 null 表示无上限）。 */
      function isHostInt(raw, min, max) {
        if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < min) return false;
        return max === null || raw <= max;
      }

      /** 草稿整数校验：接受纯数字文本或数字，满足 min..max（max 为 null 表示无上限）。 */
      function isIntInRange(raw, min, max) {
        var text = typeof raw === "number" ? String(raw) : raw;
        if (typeof text !== "string") return false;
        var trimmed = text.trim();
        if (!/^(0|[1-9][0-9]*)$/.test(trimmed)) return false;
        var value = Number(trimmed);
        if (!Number.isSafeInteger(value) || value < min) return false;
        return max === null || value <= max;
      }

      function normalizeTextDraft(value) {
        return typeof value === "string" && value.trim() !== "" ? value : "";
      }

      /** 宿主快照值 -> 表单草稿：数值转字符串、列表转多行文本，非法值按项回退默认。 */
      function normalizeDraft(raw) {
        var cfg = isPlainObject(raw) ? raw : {};
        var thresholds = isPlainObject(cfg.thresholds) ? cfg.thresholds : {};
        var workCalls = isHostInt(thresholds.workCalls, 1, null) ? thresholds.workCalls : DEFAULTS.thresholds.workCalls;
        var steps = isHostInt(thresholds.steps, 1, null) ? thresholds.steps : DEFAULTS.thresholds.steps;
        var cooldownSteps = isHostInt(thresholds.cooldownSteps, 0, null) ? thresholds.cooldownSteps : DEFAULTS.thresholds.cooldownSteps;
        var prompts = isHostInt(cfg.maxPromptsPerTurn, 1, 10) ? cfg.maxPromptsPerTurn : DEFAULTS.maxPromptsPerTurn;
        var denies = isHostInt(cfg.maxDeniesPerTurn, 0, 10) ? cfg.maxDeniesPerTurn : DEFAULTS.maxDeniesPerTurn;
        return {
          mode: normalizeMode(cfg.mode),
          thresholds: {
            workCalls: String(workCalls),
            steps: String(steps),
            cooldownSteps: String(cooldownSteps),
          },
          maxPromptsPerTurn: String(prompts),
          maxDeniesPerTurn: String(denies),
          exemptTools: listToText(cfg.exemptTools, DEFAULTS.exemptTools),
          reminderText: normalizeTextDraft(cfg.reminderText),
          denyReasonTemplate: normalizeTextDraft(cfg.denyReasonTemplate),
          requireTimelineSync: normalizeSyncMode(cfg.requireTimelineSync),
        };
      }

      /** 草稿深拷贝：所有字段均为基础类型字符串或新建对象。 */
      function cloneDraft(draft) {
        var source = isPlainObject(draft) ? draft : {};
        var thresholds = isPlainObject(source.thresholds) ? source.thresholds : {};
        return {
          mode: source.mode,
          thresholds: {
            workCalls: thresholds.workCalls,
            steps: thresholds.steps,
            cooldownSteps: thresholds.cooldownSteps,
          },
          maxPromptsPerTurn: source.maxPromptsPerTurn,
          maxDeniesPerTurn: source.maxDeniesPerTurn,
          exemptTools: source.exemptTools,
          reminderText: source.reminderText,
          denyReasonTemplate: source.denyReasonTemplate,
          requireTimelineSync: source.requireTimelineSync,
        };
      }

      /** 稳定序列化：对象键按字典序排序，数组保持原序，用于深比较。 */
      function stableStringify(value) {
        if (value === null || typeof value !== "object") return JSON.stringify(value);
        if (Array.isArray(value)) {
          return "[" + value.map(stableStringify).join(",") + "]";
        }
        var keys = Object.keys(value).sort();
        return "{" + keys.map(function (key) {
          return JSON.stringify(key) + ":" + stableStringify(value[key]);
        }).join(",") + "}";
      }

      function sameDraft(a, b) {
        return stableStringify(a) === stableStringify(b);
      }

      /** 草稿 -> 仅含可编辑字段的配置对象；不包含 enabled。文本空白转 null。 */
      function toConfig(draft) {
        var source = isPlainObject(draft) ? draft : {};
        var thresholds = isPlainObject(source.thresholds) ? source.thresholds : {};
        function textOrNull(text) {
          return typeof text === "string" && text.trim() !== "" ? text : null;
        }
        return {
          mode: normalizeMode(source.mode),
          thresholds: {
            workCalls: Number(String(thresholds.workCalls).trim()),
            steps: Number(String(thresholds.steps).trim()),
            cooldownSteps: Number(String(thresholds.cooldownSteps).trim()),
          },
          maxPromptsPerTurn: Number(String(source.maxPromptsPerTurn).trim()),
          maxDeniesPerTurn: Number(String(source.maxDeniesPerTurn).trim()),
          exemptTools: splitLines(source.exemptTools),
          reminderText: textOrNull(source.reminderText),
          denyReasonTemplate: textOrNull(source.denyReasonTemplate),
          requireTimelineSync: normalizeSyncMode(source.requireTimelineSync),
        };
      }

      /** 校验草稿；返回字段键 -> 文案键映射，空对象表示合法。 */
      function validateDraft(draft) {
        var source = isPlainObject(draft) ? draft : {};
        var thresholds = isPlainObject(source.thresholds) ? source.thresholds : {};
        var errors = {};
        if (MODES.indexOf(typeof source.mode === "string" ? source.mode : "") === -1) errors.mode = "errMode";
        if (!isIntInRange(thresholds.workCalls, 1, null)) errors["thresholds.workCalls"] = "errPositiveInt";
        if (!isIntInRange(thresholds.steps, 1, null)) errors["thresholds.steps"] = "errPositiveInt";
        if (!isIntInRange(thresholds.cooldownSteps, 0, null)) errors["thresholds.cooldownSteps"] = "errNonNegativeInt";
        if (!isIntInRange(source.maxPromptsPerTurn, 1, 10)) errors.maxPromptsPerTurn = "errRangeOneToTen";
        if (!isIntInRange(source.maxDeniesPerTurn, 0, 10)) errors.maxDeniesPerTurn = "errRangeZeroToTen";
        if (splitLines(source.exemptTools).length === 0) errors.exemptTools = "errExemptTools";
        if (SYNC_MODES.indexOf(typeof source.requireTimelineSync === "string" ? source.requireTimelineSync : "") === -1) errors.requireTimelineSync = "errSyncMode";
        return errors;
      }

      /** 宿主表单对象是否具备可用状态与写入方法。 */
      function formUsable(form) {
        return !!form && !!form.state && typeof form.mutate === "function";
      }

      // ---------------------------------------------------------------- 样式
      var STYLE_ID = "dsh-parallel-dispatch-style";
      // 只使用宿主主题令牌（可带浅色 fallback），并在深色主题下追加覆盖，避免深色主题白底白字。
      var CSS = [
        ".dpd-form{display:flex;flex-direction:column;gap:16px;max-width:880px}",
        ".dpd-card{border:1px solid var(--dsw-alias-border-l2,#d8dce2);border-radius:var(--dsw-radius-lg,10px);background:var(--dsw-alias-card-fill,transparent);padding:14px 16px;display:flex;flex-direction:column;gap:12px}",
        ".dpd-card-head{display:flex;align-items:center;gap:10px;justify-content:space-between;flex-wrap:wrap}",
        ".dpd-card-title{font-size:13px;font-weight:600;margin:0;color:var(--dsw-alias-label-primary,#1a1a1a)}",
        ".dpd-section{display:flex;flex-direction:column;gap:8px}",
        ".dpd-field{display:flex;flex-direction:column;gap:6px;min-width:0}",
        ".dpd-field-label{font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary,#1a1a1a)}",
        ".dpd-field-hint{font-size:11px;margin:0;line-height:1.5;color:var(--dsw-alias-label-tertiary,#6b7280)}",
        ".dpd-field-error{font-size:11px;margin:0;line-height:1.5;color:var(--dsw-alias-state-error-primary,#c0392b)}",
        ".dpd-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px 16px}",
        ".dpd-input,.dpd-select,.dpd-textarea{font:inherit;font-size:12px;padding:6px 8px;border-radius:var(--dsw-radius-sm,6px);border:1px solid var(--dsw-alias-border-l2,#c9ced6);background:var(--dsw-specific-input-major,#fff);color:var(--dsw-alias-label-primary,#1a1a1a);box-sizing:border-box;width:100%}",
        ".dpd-textarea{min-height:96px;resize:vertical;line-height:1.5}",
        ".dpd-input::placeholder,.dpd-textarea::placeholder{color:var(--dsw-alias-label-tertiary,#8a8f98);opacity:1}",
        ".dpd-input[aria-invalid=true],.dpd-textarea[aria-invalid=true]{border-color:var(--dsw-alias-state-error-primary,#c0392b)}",
        ".dpd-input:focus-visible,.dpd-select:focus-visible,.dpd-textarea:focus-visible,.dpd-button:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,#2563eb);outline-offset:1px}",
        ".dpd-input:disabled,.dpd-select:disabled,.dpd-textarea:disabled{opacity:.55;cursor:not-allowed}",
        ".dpd-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}",
        ".dpd-button{font:inherit;font-size:12px;padding:6px 12px;border-radius:var(--dsw-radius-sm,6px);border:1px solid var(--dsw-alias-border-l2,#c9ced6);background:var(--dsw-alias-button-elevated-fill,#f6f7f9);color:var(--dsw-alias-label-primary,#1a1a1a);cursor:pointer}",
        ".dpd-button:hover:not(:disabled){background:var(--dsw-alias-button-floating-hover,#eef0f3)}",
        ".dpd-button:disabled{opacity:.5;cursor:default}",
        ".dpd-button-primary{background:var(--dsw-alias-button-primary-fill,#1f6feb);border-color:var(--dsw-alias-button-primary-fill,#1f6feb);color:var(--dsw-alias-label-primary-foreground,#fff)}",
        ".dpd-button-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,#1a5fd0)}",
        ".dpd-status{font-size:12px;margin:0;color:var(--dsw-alias-label-secondary,#4b5563)}",
        ".dpd-message{font-size:12px;margin:0;line-height:1.5}",
        ".dpd-message-ok{color:var(--dsw-alias-state-success-primary,#15803d)}",
        ".dpd-message-error{color:var(--dsw-alias-state-error-primary,#c0392b)}",
        ".dpd-note{font-size:11px;margin:0;line-height:1.5;color:var(--dsw-alias-label-secondary,#4b5563);padding:8px 10px;border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08))}",
        ".dpd-mode-detail{font-size:12px;margin:0;line-height:1.6;color:var(--dsw-alias-label-secondary,#4b5563)}",
        ".dpd-summary{font-size:12px;color:var(--dsw-alias-label-secondary,#4b5563)}",
        "body[data-ds-dark-theme] .dpd-input,body[data-ds-dark-theme] .dpd-select,body[data-ds-dark-theme] .dpd-textarea{background:var(--dsw-specific-input-major,#232429);color:var(--dsw-alias-label-primary,#e8e8ea);border-color:var(--dsw-alias-border-l2,#3a3b40)}",
        "body[data-ds-dark-theme] .dpd-input::placeholder,body[data-ds-dark-theme] .dpd-textarea::placeholder{color:var(--dsw-alias-label-tertiary,#8d929c)}",
        "body[data-ds-dark-theme] .dpd-button:not(.dpd-button-primary){background:var(--dsw-alias-button-elevated-fill,#2f3035);color:var(--dsw-alias-label-primary,#e8e8ea);border-color:var(--dsw-alias-border-l2,#3a3b40)}",
        "body[data-ds-dark-theme] .dpd-button-primary{color:var(--dsw-alias-label-primary-foreground,#fff)}",
        "body[data-ds-dark-theme] .dpd-card{border-color:var(--dsw-alias-border-l2,#3a3b40)}",
        "body[data-ds-dark-theme] .dpd-field-hint,body[data-ds-dark-theme] .dpd-status,body[data-ds-dark-theme] .dpd-mode-detail,body[data-ds-dark-theme] .dpd-summary{color:var(--dsw-alias-label-tertiary,#9aa0aa)}",
        "body[data-ds-dark-theme] .dpd-note{background:var(--dsw-alias-bg-layer-2,#24262b);color:var(--dsw-alias-label-secondary,#c3c7ce)}",
      ].join("\n");

      // 模块级样式持有计数：记录当前安装产生的节点与引用数，跨 apply 调用复用同一节点。
      var styleLease = null;

      /** 在 head 注入样式；返回清理函数。非浏览器环境安全返回空清理。 */
      function installStyles() {
        if (typeof document === "undefined" || !document.head) return function () {};
        var head = document.head;
        var existing = document.getElementById(STYLE_ID);
        if (existing) {
          // 已有同名节点且由本模块持有：只增加引用计数；他人插入的同名节点不接管也不删除。
          if (!styleLease || styleLease.node !== existing || existing.parentNode !== head) return function () {};
          styleLease.count += 1;
        } else {
          var style = document.createElement("style");
          style.id = STYLE_ID;
          style.setAttribute("data-plugin", NS);
          style.textContent = CSS;
          head.append(style);
          styleLease = { node: style, count: 1 };
        }
        var lease = styleLease;
        var released = false;
        return function () {
          // 清理函数幂等：同一清理函数只减一次计数，归零时只移除本模块创建的节点。
          if (released) return;
          released = true;
          if (styleLease !== lease) return;
          lease.count -= 1;
          if (lease.count > 0) return;
          styleLease = null;
          if (lease.node.parentNode === head && typeof head.removeChild === "function") head.removeChild(lease.node);
        };
      }

      // ---------------------------------------------------------------- 辅助
      var h = React && typeof React.createElement === "function" ? React.createElement.bind(React) : null;

      /** 从 t(key) 取本地化文案；缺失或空串时回退给定默认文本。 */
      function text(t, key, fallback) {
        var value = typeof t === "function" ? t(key) : undefined;
        return value === undefined || value === null || value === "" ? fallback : value;
      }

      function joinIds(ids) {
        var list = [];
        for (var i = 0; i < ids.length; i += 1) {
          if (ids[i]) list.push(ids[i]);
        }
        return list.length > 0 ? list.join(" ") : undefined;
      }

      // ---------------------------------------------------------------- 组件
      /** 实例序号：同一页面可同时挂载多个行配置页，据此派生互不冲突的 DOM id。 */
      var instanceCounter = 0;

      /** 通用字段外壳：标签、控件、说明与行内错误。 */
      function Field(props) {
        return h("div", { className: "dpd-field" }, [
          props.htmlFor
            ? h("label", { className: "dpd-field-label", key: "label", htmlFor: props.htmlFor }, props.label)
            : h("span", { className: "dpd-field-label", key: "label" }, props.label),
          h("div", { key: "control" }, props.children),
          props.hint ? h("p", { className: "dpd-field-hint", key: "hint", id: props.hintId }, props.hint) : null,
          props.error ? h("p", { className: "dpd-field-error", key: "error", id: props.errorId }, props.error) : null,
        ]);
      }

      /** 数值文本输入：type=text + inputMode=numeric，校验口径与 validateDraft 一致。 */
      function NumberField(props) {
        var hintId = props.hint ? props.id + "-hint" : null;
        var errorId = props.error ? props.id + "-error" : null;
        return h(Field, {
          label: props.label,
          htmlFor: props.id,
          hint: props.hint,
          hintId: hintId,
          error: props.error,
          errorId: errorId,
          children: h("input", {
            id: props.id,
            name: props.id,
            className: "dpd-input",
            type: "text",
            inputMode: "numeric",
            autoComplete: "off",
            spellCheck: false,
            value: props.value,
            disabled: props.disabled === true,
            "aria-invalid": props.error ? "true" : undefined,
            "aria-describedby": joinIds([hintId, errorId]),
            onChange: function (event) { props.onChange(event.target.value); },
          }, null),
        });
      }

      /** 下拉选择字段。 */
      function SelectField(props) {
        var hintId = props.hint ? props.id + "-hint" : null;
        var errorId = props.error ? props.id + "-error" : null;
        return h(Field, {
          label: props.label,
          htmlFor: props.id,
          hint: props.hint,
          hintId: hintId,
          error: props.error,
          errorId: errorId,
          children: h("select", {
            id: props.id,
            name: props.id,
            className: "dpd-select",
            value: props.value,
            disabled: props.disabled === true,
            "aria-invalid": props.error ? "true" : undefined,
            "aria-describedby": joinIds([hintId, errorId]),
            onChange: function (event) { props.onChange(event.target.value); },
          }, props.options.map(function (option) {
            return h("option", { key: option.value, value: option.value }, option.label);
          })),
        });
      }

      /** 多行文本字段。 */
      function TextAreaField(props) {
        var hintId = props.hint ? props.id + "-hint" : null;
        var errorId = props.error ? props.id + "-error" : null;
        return h(Field, {
          label: props.label,
          htmlFor: props.id,
          hint: props.hint,
          hintId: hintId,
          error: props.error,
          errorId: errorId,
          children: h("textarea", {
            id: props.id,
            name: props.id,
            className: "dpd-textarea",
            rows: props.rows || 3,
            value: props.value,
            placeholder: props.placeholder,
            spellCheck: false,
            disabled: props.disabled === true,
            "aria-invalid": props.error ? "true" : undefined,
            "aria-describedby": joinIds([hintId, errorId]),
            onChange: function (event) { props.onChange(event.target.value); },
          }, null),
        });
      }

      /** 模式详情文案键：remind/gate/off -> modeDetailRemind 等。 */
      function modeDetailKey(mode) {
        return "modeDetail" + mode.charAt(0).toUpperCase() + mode.slice(1);
      }

      /**
       * 插件行配置页表单。
       *
       * 状态约定：baseline 是最近一次与宿主快照对齐的草稿；draft 是用户当前编辑值。
       * 宿主快照在未改动时被采纳；一旦 dirty 就保留本地草稿，保存时用基线对应的
       * revision 做 CAS，避免把别人已推进的配置覆盖掉。
       */
      function RuleFormPage(props) {
        var t = props.t;
        var form = props.form;
        var snapshot = form.state;

        var baselineState = React.useState(null);
        var baseline = baselineState[0];
        var setBaseline = baselineState[1];
        var draftState = React.useState(null);
        var draft = draftState[0];
        var setDraft = draftState[1];
        var busyState = React.useState(false);
        var busy = busyState[0];
        var setBusy = busyState[1];
        var messageState = React.useState(null);
        var message = messageState[0];
        var setMessage = messageState[1];
        var revisionRef = React.useRef(undefined);
        // 保存已被接受、等待宿主推送新快照时置位；期间避免旧快照把草稿/基线回退。
        var pendingSaveRef = React.useRef(null);
        // 同步提交锁：state 更新要等下一次渲染才生效，无法拦住同一 tick 内连续触发的 onSubmit。
        var savingRef = React.useRef(false);
        // 每个实例一个稳定前缀，保证同一实例多次重渲染后 id 不变、不同实例互不重复。
        var instanceRef = React.useRef(null);
        if (instanceRef.current === null) {
          instanceCounter += 1;
          instanceRef.current = "dpd-inst" + instanceCounter;
        }
        var idPrefix = instanceRef.current + "-";

        var dirty = draft !== null && baseline !== null && !sameDraft(draft, baseline);

        React.useEffect(function () {
          if (!snapshot || snapshot.status !== "ready") return;
          var pending = pendingSaveRef.current;
          if (pending) {
            // 宿主尚未推进到已接受保存的新 revision：保留当前草稿与基线，等待新快照。
            if (typeof snapshot.revision !== "number" || snapshot.revision <= pending.revision) return;
            var savedIncoming = normalizeDraft(snapshot.value);
            pendingSaveRef.current = null;
            revisionRef.current = snapshot.revision;
            setBaseline(savedIncoming);
            // 保存后用户又做了新编辑则保留本地草稿，仅把基线推进到宿主已接受的值。
            if (!dirty) setDraft(cloneDraft(savedIncoming));
            return;
          }
          if (baseline !== null && dirty) return;
          if (baseline !== null && revisionRef.current === snapshot.revision) return;
          var incoming = normalizeDraft(snapshot.value);
          revisionRef.current = snapshot.revision;
          setBaseline(incoming);
          setDraft(cloneDraft(incoming));
        }, [snapshot, snapshot && snapshot.status, snapshot && snapshot.revision, baseline, dirty]);

        if (!snapshot || snapshot.status === "loading") {
          return h("p", { className: "dpd-field-hint" }, text(t, "loading", UI_zh.loading));
        }
        if (snapshot.status === "unavailable") {
          return h("p", { className: "dpd-field-hint" }, text(t, "unavailable", UI_zh.unavailable));
        }
        if (draft === null || baseline === null) {
          return h("p", { className: "dpd-field-hint" }, text(t, "loading", UI_zh.loading));
        }

        var writable = snapshot.writable !== false;
        var disabled = busy || !writable;
        var errors = validateDraft(draft);
        var invalid = Object.keys(errors).length > 0;

        function update(changes) {
          setDraft(Object.assign({}, draft, changes));
          setMessage(null);
        }

        function updateThreshold(name, value) {
          update({ thresholds: Object.assign({}, draft.thresholds, (function () { var c = {}; c[name] = value; return c; })()) });
        }

        function revert() {
          if (savingRef.current) return;
          setDraft(cloneDraft(baseline));
          setMessage(null);
        }

        function save() {
          if (savingRef.current || busy || !writable || !dirty || invalid) return;
          savingRef.current = true;
          setBusy(true);
          setMessage(null);
          // dirty 期间上面的 effect 不跟随宿主快照，revisionRef 记录的是本地基线对应的 revision。
          var revision = revisionRef.current === undefined ? snapshot.revision : revisionRef.current;
          Promise.resolve()
            .then(function () {
              return form.mutate([{ op: "set", path: [], value: toConfig(draft) }], revision);
            })
            .then(function (accepted) {
              savingRef.current = false;
              setBusy(false);
              if (accepted === false) {
                setMessage({ kind: "error", text: text(t, "saveFailed", UI_zh.saveFailed) });
                return;
              }
              // 宿主可能异步推进快照：记录本次保存对应的 revision，待快照前进后再对齐。
              pendingSaveRef.current = { revision: revision };
              setBaseline(cloneDraft(draft));
              revisionRef.current = revision;
              setMessage({ kind: "ok", text: text(t, "saved", UI_zh.saved) });
            })
            .catch(function (error) {
              savingRef.current = false;
              setBusy(false);
              var detail = error && error.message ? error.message : String(error);
              setMessage({ kind: "error", text: text(t, "saveRejected", UI_zh.saveRejected) + detail });
            });
        }

        function numericField(idSuffix, key, labelKey, hintKey, errorKey) {
          var id = idPrefix + idSuffix;
          var isThreshold = idSuffix.indexOf("thresholds-") === 0;
          var errorMessage = errorKey ? text(t, errorKey, UI_zh[errorKey]) : undefined;
          return h(NumberField, {
            key: idSuffix,
            id: id,
            label: text(t, labelKey, UI_zh[labelKey]),
            hint: text(t, hintKey, UI_zh[hintKey]),
            value: isThreshold ? draft.thresholds[key] : draft[key],
            disabled: disabled,
            error: errorMessage,
            onChange: function (value) {
              if (isThreshold) updateThreshold(key, value);
              else { var changes = {}; changes[key] = value; update(changes); }
            },
          });
        }

        var detailKey = modeDetailKey(draft.mode);
        var syncDetailKey = "timelineSyncDetail" + normalizeSyncMode(draft.requireTimelineSync).charAt(0).toUpperCase() + normalizeSyncMode(draft.requireTimelineSync).slice(1);
        var statusText = busy
          ? text(t, "saving", UI_zh.saving)
          : !writable
            ? text(t, "readOnly", UI_zh.readOnly)
            : message
              ? message.text
              : dirty
                ? (invalid ? text(t, "invalidDraft", UI_zh.invalidDraft) : text(t, "dirty", UI_zh.dirty))
                : text(t, "noChange", UI_zh.noChange);

        var messageNode = h("p", {
          key: "message",
          className: "dpd-message" + (!message
            ? ""
            : message.kind === "error" ? " dpd-message-error" : " dpd-message-ok"),
          role: !message ? undefined : message.kind === "error" ? "alert" : "status",
          "aria-live": !message ? "polite" : message.kind === "error" ? "assertive" : "polite",
        }, message ? message.text : "");

        var stateNode = h("span", { key: "state", className: "dpd-status", role: "status", "aria-live": "polite" }, message ? "" : statusText);

        return h("form", {
          className: "dpd-form",
          onSubmit: function (event) { if (event && typeof event.preventDefault === "function") event.preventDefault(); save(); },
        }, [
          !writable ? h("p", { className: "dpd-note", key: "readonly" }, text(t, "readOnly", UI_zh.readOnly)) : null,
          // 1) 运行模式
          h("section", { className: "dpd-card", key: "mode" }, [
            h("div", { className: "dpd-card-head", key: "head" }, [
              h("h3", { className: "dpd-card-title", key: "title" }, text(t, "secMode", UI_zh.secMode)),
            ]),
            h(SelectField, {
              key: "mode",
              id: idPrefix + "mode",
              label: text(t, "mode", UI_zh.mode),
              hint: text(t, "modeHint", UI_zh.modeHint),
              value: draft.mode,
              disabled: disabled,
              error: errors.mode ? text(t, errors.mode, UI_zh[errors.mode]) : undefined,
              options: [
                { value: "remind", label: text(t, "modeRemind", UI_zh.modeRemind) },
                { value: "gate", label: text(t, "modeGate", UI_zh.modeGate) },
                { value: "off", label: text(t, "modeOff", UI_zh.modeOff) },
              ],
              onChange: function (value) { update({ mode: value }); },
            }),
            h("p", { className: "dpd-mode-detail", key: "detail" }, text(t, detailKey, UI_zh[detailKey])),
            h("p", { className: "dpd-note", key: "enabled-note" }, text(t, "enabledNote", UI_zh.enabledNote)),
          ]),
          // 1b) 子代理完成后写回 Timeline
          h("section", { className: "dpd-card", key: "timelineSync" }, [
            h("div", { className: "dpd-card-head", key: "head" }, [
              h("h3", { className: "dpd-card-title", key: "title" }, text(t, "secTimelineSync", UI_zh.secTimelineSync)),
            ]),
            h(SelectField, {
              key: "requireTimelineSync",
              id: idPrefix + "requireTimelineSync",
              label: text(t, "requireTimelineSync", UI_zh.requireTimelineSync),
              hint: text(t, "requireTimelineSyncHint", UI_zh.requireTimelineSyncHint),
              value: draft.requireTimelineSync,
              disabled: disabled,
              error: errors.requireTimelineSync ? text(t, errors.requireTimelineSync, UI_zh[errors.requireTimelineSync]) : undefined,
              options: [
                { value: "off", label: text(t, "syncOff", UI_zh.syncOff) },
                { value: "remind", label: text(t, "syncRemind", UI_zh.syncRemind) },
                { value: "gate", label: text(t, "syncGate", UI_zh.syncGate) },
              ],
              onChange: function (value) { update({ requireTimelineSync: value }); },
            }),
            h("p", { className: "dpd-mode-detail", key: "detail" }, text(t, syncDetailKey, UI_zh[syncDetailKey])),
          ]),
          // 2) 阈值与每轮上限
          h("section", { className: "dpd-card", key: "thresholds" }, [
            h("div", { className: "dpd-card-head", key: "head" }, [
              h("h3", { className: "dpd-card-title", key: "title" }, text(t, "secThresholds", UI_zh.secThresholds)),
            ]),
            h("p", { className: "dpd-field-hint", key: "hint" }, text(t, "thresholdsHint", UI_zh.thresholdsHint)),
            h("div", { className: "dpd-grid", key: "grid" }, [
              numericField("thresholds-workCalls", "workCalls", "workCalls", "workCallsHint", errors["thresholds.workCalls"]),
              numericField("thresholds-steps", "steps", "steps", "stepsHint", errors["thresholds.steps"]),
              numericField("thresholds-cooldownSteps", "cooldownSteps", "cooldownSteps", "cooldownStepsHint", errors["thresholds.cooldownSteps"]),
              numericField("maxPromptsPerTurn", "maxPromptsPerTurn", "maxPromptsPerTurn", "maxPromptsPerTurnHint", errors.maxPromptsPerTurn),
              numericField("maxDeniesPerTurn", "maxDeniesPerTurn", "maxDeniesPerTurn", "maxDeniesPerTurnHint", errors.maxDeniesPerTurn),
            ]),
          ]),
          // 3) 豁免工具
          h("section", { className: "dpd-card", key: "exempt" }, [
            h("div", { className: "dpd-card-head", key: "head" }, [
              h("h3", { className: "dpd-card-title", key: "title" }, text(t, "secExempt", UI_zh.secExempt)),
            ]),
            h(TextAreaField, {
              key: "exemptTools",
              id: idPrefix + "exemptTools",
              label: text(t, "exemptTools", UI_zh.exemptTools),
              hint: text(t, "exemptToolsHint", UI_zh.exemptToolsHint),
              placeholder: text(t, "exemptToolsPlaceholder", UI_zh.exemptToolsPlaceholder),
              value: draft.exemptTools,
              disabled: disabled,
              rows: 7,
              error: errors.exemptTools ? text(t, errors.exemptTools, UI_zh[errors.exemptTools]) : undefined,
              onChange: function (value) { update({ exemptTools: value }); },
            }),
          ]),
          // 4) 自定义文案
          h("section", { className: "dpd-card", key: "text" }, [
            h("div", { className: "dpd-card-head", key: "head" }, [
              h("h3", { className: "dpd-card-title", key: "title" }, text(t, "secText", UI_zh.secText)),
            ]),
            h("p", { className: "dpd-field-hint", key: "hint" }, text(t, "textHint", UI_zh.textHint)),
            h(TextAreaField, {
              key: "reminderText",
              id: idPrefix + "reminderText",
              label: text(t, "reminderText", UI_zh.reminderText),
              hint: text(t, "reminderTextHint", UI_zh.reminderTextHint),
              placeholder: text(t, "reminderTextPlaceholder", UI_zh.reminderTextPlaceholder),
              value: draft.reminderText,
              disabled: disabled,
              rows: 5,
              onChange: function (value) { update({ reminderText: value }); },
            }),
            h(TextAreaField, {
              key: "denyReasonTemplate",
              id: idPrefix + "denyReasonTemplate",
              label: text(t, "denyReasonTemplate", UI_zh.denyReasonTemplate),
              hint: text(t, "denyReasonTemplateHint", UI_zh.denyReasonTemplateHint),
              placeholder: text(t, "denyReasonTemplatePlaceholder", UI_zh.denyReasonTemplatePlaceholder),
              value: draft.denyReasonTemplate,
              disabled: disabled,
              rows: 4,
              onChange: function (value) { update({ denyReasonTemplate: value }); },
            }),
          ]),
          // 页脚：保存 / 还原 / 消息 / 状态
          h("div", { className: "dpd-actions", key: "footer" }, [
            h("button", {
              key: "save",
              type: "submit",
              className: "dpd-button dpd-button-primary",
              disabled: busy || !writable || !dirty || invalid,
            }, text(t, "save", UI_zh.save)),
            h("button", {
              key: "revert",
              type: "button",
              className: "dpd-button",
              disabled: busy || !writable || !dirty,
              onClick: revert,
            }, text(t, "revert", UI_zh.revert)),
            messageNode,
            stateNode,
          ]),
        ]);
      }

      /** slot 入口：summary 视图只给一句话，page 视图在表单可用时渲染完整表单。 */
      function RuleForm(props) {
        if (!h) return null;
        if (props.view === "summary") {
          return h("span", { className: "dpd-summary" }, text(props.t, "summary", UI_zh.summary));
        }
        if (!formUsable(props.form)) {
          return h("p", { className: "dpd-field-hint" }, text(props.t, "unavailable", UI_zh.unavailable));
        }
        return h(RuleFormPage, props);
      }

      // ---------------------------------------------------------------- 插件注册
      var inject = ["slots", "locale"];

      /** 在 effect 可用时经其托管副作用；否则直接执行工厂（仅用于最小宿主替身）。 */
      function runEffect(ctx, factory, label) {
        if (typeof ctx.effect === "function") return ctx.effect(factory, label);
        return factory();
      }

      /** 只注册插件行配置页（plugins.row.config）；绝不注册 settings.section。 */
      function apply(ctx) {
        if (!React || typeof React.createElement !== "function") return;
        if (!ctx || !ctx.slots || !ctx.locale) return;

        if (typeof ctx.locale.register === "function") {
          runEffect(ctx, function () {
            return ctx.locale.register(NS, { zh: UI_zh, en: UI_en });
          }, "dsh-parallel-dispatch: locale");
        }

        // 样式安装同样放进 effect：卸载时由宿主回收，避免热重载残留失效的 style 节点。
        runEffect(ctx, function () { return installStyles(); }, "dsh-parallel-dispatch: styles");

        if (typeof ctx.slots.inject !== "function") return;
        ctx.slots.inject("plugins.row.config", function () {
          return ctx.slots.register(
            { name: "plugins.row.config", key: SLOT_KEY, locale: NS, order: 10 },
            RuleForm,
          );
        });
      }

      exports.inject = inject;
      exports.apply = apply;
      exports.UI_zh = UI_zh;
      exports.UI_en = UI_en;
      exports.__internals = {
        NS: NS,
        ROW_ID: ROW_ID,
        SLOT_KEY: SLOT_KEY,
        DEFAULTS: DEFAULTS,
        MODES: MODES,
        SYNC_MODES: SYNC_MODES,
        normalizeSyncMode: normalizeSyncMode,
        CSS: CSS,
        normalizeDraft: normalizeDraft,
        cloneDraft: cloneDraft,
        sameDraft: sameDraft,
        toConfig: toConfig,
        validateDraft: validateDraft,
        splitLines: splitLines,
        formUsable: formUsable,
      };

      module.exports = exports;
      return module.exports;
    },
  });
})(typeof window !== "undefined" ? window : typeof self !== "undefined" ? self : null);
