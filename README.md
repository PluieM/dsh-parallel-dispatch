# dsh-parallel-dispatch

面向 DeepSeek Harness（DSH）根代理的并行派发观测、提醒与可选门禁插件。

在收到需要并行处理的长任务时，根代理常常沿惯性一路串行调用工具，而不是把互不依赖的子任务分派给子代理。`dsh-parallel-dispatch` 在插件层把这件事从「提示词里的一条规则」变成运行时机制：统计根代理连续做了多少工作调用而不派发，达到阈值时在下一步注入提醒，并可选地拦截后续调用直到完成派发。

## 功能概览

| 层 | 生效方式 | 默认 |
|---|---|---|
| 观测 | 监听 `agent/pre-step` 与 `tools/post-execute`，在内存中统计步数与工作调用数，不改变任何工具结果 | 开（`enabled: true`） |
| 提醒 | 在 `agent/pre-step` 的决策末尾追加一条 user-role 通知，说明当前计数、通用并行派发建议与可执行的下一步 | 开（`mode: remind`） |
| 门禁 | 在 `tools/pre-execute` 对根代理的非豁免调用返回 `deny` 及可读理由，促使先派发子代理 | 关（`mode: gate` 才开） |
| 写回同步 | 检测到子代理完成通知（`source.kind: subagent-settled`）后，提醒根代理验收并用 `timeline_tasks` 写回；可配置为写回前拒绝新的派发 | 提醒（`requireTimelineSync: remind`） |

- 只对根代理生效：`session.header.origin === 'subagent'` 的子代理会话既不会收到提醒，也不会被拒绝。
- 不依赖模型写任何标记或 todo；判据完全来自宿主事件（工具调用名、步数、turn 切换）。
- 不引入第三方运行时依赖（仅使用宿主提供的 `@deepseek-ai/schemastery` 做配置 schema），不修改 DSH 源码，不修改 `AGENTS.md`。

## 工作流程

```mermaid
flowchart LR
  A["根代理调用工具"] --> B["tools/post-execute 计数"]
  B -->|未派发且达到阈值| C["agent/pre-step 注入 user-role 提醒"]
  C -->|mode: gate| D["tools/pre-execute 拒绝非豁免调用"]
  D -->|每 turn 拒绝达上限| E["放行并仅保留提醒"]
  B -->|观察到成功的 subagent 调用| F["本轮不再提醒、不再拒绝"]
```

### 计数规则

- 统计范围：根代理经 `tools/post-execute` 且最终决策为 `accept`、未取消的调用。
- `workCalls`：叶子工作调用数。顶层 `run_code` 容器本身不计，其内部嵌套的工具调用逐个计数；`exemptTools` 中的工具不计。
- `steps`：`agent/pre-step` 确认进入执行的模型步数，每次加一。
- `dispatched`：仅当成功（`result.isError !== true`）的 `subagent` 或 `subagent_fork` 调用被观察到时置真；`team_task_create` 只豁免计数，不视为已派发。
- 被本插件拒绝的调用即使仍会进入 `tools/post-execute`，也会按 `callId` 跳过计数，不会放大 `workCalls`。
- 新一轮：turn 变化或出现新的真实用户消息时重置全部本轮统计与冷却。
- 工具名先归一化（取最后一个 `.` 之后的裸名）再与豁免名单比较。

### 提醒层（默认）

满足以下全部条件时，在下一步 `agent/pre-step` 的 `decision.messages` 末尾追加一条用户角色消息：

- `enabled` 为真且 `mode` 不是 `off`；
- 本轮尚未派发（`!dispatched`）；
- 本轮提醒次数小于 `maxPromptsPerTurn`；
- 距上次提醒至少经过 `thresholds.cooldownSteps` 步；
- `workCalls >= thresholds.workCalls` 或 `steps >= thresholds.steps`。

消息结构：`{ role: 'user', id, content: [{ type: 'text', text }], source: { kind: 'parallel-dispatch', form: 'notice', summary } }`，递归冻结，`summary` 不超过 120 字。内置提醒正文为 5 行中文（每行不超过 120 字），只给通用并行派发建议，不引用任何特定项目或特定版本的 `AGENTS.md`：先报本轮非豁免工作调用数与步数；建议在当前任务包含互不依赖、可分开推进的子任务（如改动多个独立文件、多路独立取证）时考虑拆分派发；派发前拆清子任务与验收标准（可记入 timeline 或 team_task），用 `subagent` / `subagent_fork` 在同一条消息内并发派发并逐项验收；思考强度默认沿用已配置的子代理默认值（未配置则继承父级；确需调整时用 `subagent` 同一次调用传入 `provider`、`model`、`reasoning_effort`，内置 `subagent_fork` 无这三个字段）；是否派发及例外以当前项目规则为准，未派发时请说明原因，并附本轮还可触发的提醒次数。内置拒绝理由同样不列举具体判据或例外清单，只说明不适合并行派发时（如高度耦合、需连续上下文、信息不足，或项目规则另有规定）须说明原因。

### 门禁层（`mode: gate`）

同时在以下条件满足时，对根代理的调用返回 `{ kind: 'deny', reason }`：

- `enabled` 为真、`mode === 'gate'` 且 `maxDeniesPerTurn > 0`；
- 调用来自根代理会话且工具名不在 `exemptTools` 中；
- 不是顶层 `run_code` 容器（顶层 `run_code` 永不拒绝，否则根代理无法调用任何工具）；
- 本轮尚未派发，且 `workCalls >= thresholds.workCalls`；
- 本轮拒绝次数尚未达到 `maxDeniesPerTurn`。

拒绝理由为三段式：当前计数事实、可立即执行的评估与派发建议、不适用时须说明原因（以当前项目规则为准）并声明「本次调用未执行」。达到每 turn 拒绝上限后自动放行，仅保留提醒层，避免反复撞墙。

### 子代理完成后写回 Timeline（`requireTimelineSync`）

子代理结算时，宿主会向父代理投递 `source.kind === 'subagent-settled'` 的 user 角色通知。若本次会话此前成功调用过 `timeline_tasks`（`timelineUses > 0`），插件据此要求根代理先把结果写回 Timeline：

- `remind`（默认）：检测到待写回的结算通知后，在下一步 `agent/pre-step` 注入一条同步提醒（`source.kind: parallel-dispatch`，`summary` 固定），要求先验收结果并用 `timeline_tasks` 把对应任务的 `done`/`status`、`note` 与剩余工作写回；同一批通知只提醒一次，不占用 `maxPromptsPerTurn` 配额，也不依赖 `mode`（`mode: off` 只关闭主动派发提醒与主门禁，不影响写回同步）。
- `gate`：在 `remind` 的基础上，待写回期间拒绝根代理接下来的 `subagent` / `subagent_fork` 派发（返回 `deny` 并说明待写回数量），其他工具（含验收所需的读取、测试、`timeline_tasks` 本身）不受影响；子代理会话不拦。
- `off`：不发同步提醒也不拦新派发。

只有成功（`result.isError !== true`）的 `timeline_tasks` 调用会清除待写回计数与已提醒计数，失败调用不清除；未使用过 Timeline 的会话不触发同步提醒与同步 gate。

## 安装

要求 Node.js `>=22.19.0`，DSH `>=0.3.0-rc.4 <0.4.0`（见 `package.json` 的 `engines`）。当前最新版本：`0.2.1`（[npm](https://www.npmjs.com/package/dsh-parallel-dispatch)）。

### 通过 DSH 插件管理器（推荐）

在 DSH 的**插件**页面添加插件（来源选 npm 或市场），或让会话中调用插件管理器的 `install_bundle`，目标填写包名 `dsh-parallel-dispatch`（可带版本号，如 `dsh-parallel-dispatch@0.2.1`）。安装后默认启用；按宿主是否开启热重载，立即生效或重启后生效。

### 在 profile 中手动安装（npm）

1. 在 DSH 的 profile 目录（如 `~/.dsh/profiles/desktop`）执行：

   ```bash
   pnpm add dsh-parallel-dispatch
   ```

   （或 `npm install dsh-parallel-dispatch`；DSH 自带 pnpm，推荐 `pnpm add`。）
2. 把 `dsh-parallel-dispatch` 加入该目录 `package.json` 的 `dsh.profile.bundles` 数组（若上一步用插件管理器安装，这一步已自动完成）。
3. 重载 profile 或重启 DSH。

### 预发布版本

预发布版本（如 `0.2.0-rc.1`）发布在 npm 的 `next` 标签下，不占用 `latest`：

```bash
pnpm add dsh-parallel-dispatch@next
# 或指定版本：pnpm add dsh-parallel-dispatch@0.2.0-rc.1
```

### 从源码或本地 tarball 安装（开发调试）

1. 在本仓库执行 `npm pack` 生成 tarball（例如 `dsh-parallel-dispatch-0.2.1.tgz`）。
2. 在目标 profile 的 `package.json` 的 `dependencies` 中加入 `"dsh-parallel-dispatch": "file:<tarball 或仓库的绝对路径>"`。
3. 把 `dsh-parallel-dispatch` 加入同文件的 `dsh.profile.bundles` 数组。
4. 在 profile 目录执行 `pnpm install`，然后重载 profile 或重启 DSH。

### 卸载

从 `dependencies` 与 `dsh.profile.bundles` 中移除该包，在 profile 的 `cordis.patch.yml` 中删除对应覆盖行（如有），执行 `pnpm install` 并重载。


## 配置

### 在插件页配置

在 DSH 的**插件**页面打开 `dsh-parallel-dispatch` 所在组合包的详情，点击该行的**配置**控件即可打开本插件的配置表单（入口只在插件页，不在「设置」页）。表单支持编辑：

- 运行模式 `mode`（`remind`、`gate` 或 `off`）；
- 子代理完成后写回 Timeline 的同步模式 `requireTimelineSync`（`off`、`remind` 或 `gate`）；
- 触发阈值 `thresholds.workCalls`、`thresholds.steps`、`thresholds.cooldownSteps`；
- 每轮上限 `maxPromptsPerTurn`、`maxDeniesPerTurn`；
- 豁免工具 `exemptTools`（每行填写一个工具名）；
- 自定义文案 `reminderText`、`denyReasonTemplate`（留空使用内置模板）。

保存后配置通过热更新引用即时生效（从其他模式切到 `gate`、修改 `maxDeniesPerTurn` 使门禁从无到有，或把 `requireTimelineSync` 切到 `gate` 的情况除外，见下文热更新边界）。`enabled` 总开关不在表单中，请在 YAML 中修改，或使用插件行上的开关启停整个插件。

### 配置文件

默认配置随 bundle 的 `cordis.patch.yml` 下发，可在 profile 的 `cordis.patch.yml` 中覆盖：

```yaml
- id: dsh-parallel-dispatch
  name: dsh-parallel-dispatch
  config:
    enabled: true
    mode: remind
    thresholds:
      workCalls: 8
      steps: 8
      cooldownSteps: 4
    maxPromptsPerTurn: 2
    maxDeniesPerTurn: 3
    requireTimelineSync: remind
```

| 键 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `enabled` | boolean | `true` | 总开关；为 `false` 时不计数、不注入、不拒绝 |
| `mode` | `remind` \| `gate` \| `off` | `remind` | 提醒 / 提醒加门禁 / 只计数调试 |
| `thresholds.workCalls` | 整数 `≥1` | `8` | 非豁免工作调用数触发阈值（提醒与门禁共用） |
| `thresholds.steps` | 整数 `≥1` | `8` | 模型步数触发阈值（独立兜底，仅提醒用） |
| `thresholds.cooldownSteps` | 整数 `≥0` | `4` | 两次提醒之间的最小步数间隔 |
| `maxPromptsPerTurn` | 整数 `1..10` | `2` | 每 turn 最多注入提醒次数 |
| `maxDeniesPerTurn` | 整数 `0..10` | `3` | 每 turn 最多拒绝次数；`0` 等于关闭门禁 |
| `exemptTools` | string[] | 见下 | 不计数也不拦截的工具；空数组或非字符串数组回退默认名单 |
| `reminderText` | string | 内置 5 行中文模板 | 自定义提醒正文；占位符 `{{workCalls}}`（本轮非豁免工作调用数）、`{{steps}}`（本轮步数）、`{{remaining}}`（本次之后本轮还可触发的提醒次数，不含本次） |
| `denyReasonTemplate` | string | 内置三段式模板 | 自定义拒绝理由，`{{workCalls}}` `{{steps}}` `{{tool}}` |
| `requireTimelineSync` | `off` \| `remind` \| `gate` | `remind` | 子代理完成后写回 Timeline：关闭 / 仅提醒 / 写回前拒绝根代理新的 `subagent` 与 `subagent_fork` 派发；仅在本会话成功用过 `timeline_tasks` 时生效 |

默认 `exemptTools`：`subagent`、`subagent_fork`、`list_agents`、`wait_agent`、`send_message`、`team_task_create`、`team_task_get`、`team_task_list`、`team_task_update`、`skill`、`ask_user_question`、`timeline_tree`、`timeline_tasks`、`timeline_pull`、`timeline_read`、`timeline_reply`、`compress`。

非法配置值逐项回退默认，不会导致插件无法加载。

### 热更新边界

- `enabled`、`mode`、`requireTimelineSync`、`thresholds.*`、`maxPromptsPerTurn`、`maxDeniesPerTurn`、`exemptTools` 与文案字段每次事件处理时重新读取，即时生效。
- 门禁钩子只在启动应用插件时满足 `enabled && mode === 'gate' && maxDeniesPerTurn > 0` 或 `enabled && requireTimelineSync === 'gate'` 才注册。从 `remind` 或 `off` 切到 `gate`、把 `maxDeniesPerTurn` 由 0 改为正值，或把 `requireTimelineSync` 切到 `gate` 而启动时未注册钩子，需要修改配置并重载插件实例（或重拨插件行开关）；反向切回即时生效。
- 图形配置页只注册在插件页（`plugins.row.config`），不提供「设置」页入口；未安装客户端或需要修改 `enabled` 时仍可使用 YAML 配置。
- 升级本插件（例如替换本地 tarball）后，运行中的 Host 侧可能仍加载旧版模块；此时在配置页保存新增字段会被拒绝（提示保存失败）。在插件行上重拨启用开关或重载/重启插件使新模块生效后再保存即可。

## 与其它插件共存

- 多个插件同时使用 `tools/pre-execute` 时按加载顺序组成 waterfall。若与其它派发类门禁插件同时启用，建议只保留一个为 `gate`，其余设为 `remind`。
- 内置提醒与拒绝理由是不绑定具体项目规则的通用文本：其中出现的计数来自真实状态，但「何时该派发、哪些情形可例外」由当前项目的 `AGENTS.md` 或等效规则自行决定，插件不解析也不强制其中某一条。若你的项目规则有具体判据、阈值或例外清单并希望提醒逐条呈现，请在 `reminderText` / `denyReasonTemplate` 中自行填写；`thresholds.*` 调整时内置文本只反映计数、不含阈值数字，无需同步改文案。

## 开发与测试

```bash
npm test         # node --test --experimental-test-isolation=none "test/*.test.js"
npm run check    # 逐个 node --check lib/ 下的模块
npm run pack     # npm pack --dry-run 预览发布内容
```

- 发布：向 Gitea 推送 `v*` 标签会触发 `.gitea/workflows/publish.yml`，依次校验、测试、打包、发布到 npm 并创建同名 Gitea Release；触发方式、Secrets 与发布步骤见 [Gitea Actions 发布工作流](.gitea/workflows/README.md)。
- `test/core.test.js`（38 个用例）：配置归一化、阈值与冷却、派发判定、turn 重置、`deniedCallIds`、门禁条件、文案行数与占位符、`requireTimelineSync` 归一化与状态机、结算通知计数、写回清除、同步提醒与同步门禁判定。
- `test/index.test.js`（27 个用例）：以假 `ctx` 模拟 `agent/pre-step`、`tools/pre-execute`、`tools/post-execute`，验证消息注入、门禁拒绝、热更新、子代理隔离与 Timeline 写回同步提醒 / gate。
- `test/schema.test.js`（8 个用例）：schemastery 配置 schema 默认值、volatile 引用解包与热更新、入口导出与 `settings.configure({ auto: false })`、包清单声明。
- `test/client.test.js`（46 个用例）：浏览器端 bundle 注册（仅 `plugins.row.config`，不注册 `settings.section`）、草稿归一化与校验、React 表单渲染与保存载荷。
- 当前 119 个用例全部通过（Node 26 与 Node 24）。Host 侧已在 DSH 0.3.0-rc.4 上完成真实会话验证：提醒在达到阈值后注入，随后出现 `subagent` 调用；子代理会话未观察到注入。Timeline 写回同步已在真实会话中验证：`requireTimelineSync: gate` 下，子代理结算后注入同步提醒，待写回期间拒绝根代理新的 `subagent` 派发，成功调用 `timeline_tasks` 写回后放行。

模块组成：

- `lib/core.js`：纯状态机与配置归一化（含 volatile 配置解包、`requireTimelineSync` 状态与判定，无 I/O，不依赖宿主）。
- `lib/text.js`：内置提醒正文、拒绝理由模板、Timeline 写回同步提醒与拒绝理由模板，以及占位符替换。
- `lib/host-runtime.js`：本地 `createUserMessage`、`deepFreeze` 等运行时适配。
- `lib/schema.js`：基于 `@deepseek-ai/schemastery` 的配置 schema（除 `enabled` 外可热更新）。
- `lib/index.js`：Host 入口，导出配置 schema，注册事件钩子并按配置决定是否注册门禁。
- `lib/client.js`：浏览器端配置表单（惰性 CJS bundle，由宿主模块加载器加载）。
- `locale/`、`icon.svg`：插件页行元数据与图标。

## 已知限制

- 插件不解析任务语义，无法判断「是否真的存在可并行的子任务」；它只是基于计数提醒并给出门禁，例外判断仍由模型与用户负责。内置文案是通用建议，不引用任何特定版本的 `AGENTS.md`、其章节编号、数值判据或例外清单；如果你的工作区规则有特殊要求，请通过自定义文案配置。
- 统计只看当前会话的内存状态，不跨会话、不落盘。
- 门禁只按 `workCalls` 阈值触发，不按 `steps`；门禁触发后若模型仍不派发，每 turn 达到 `maxDeniesPerTurn` 即放行，属于教学式纠正而非硬阻断。
- 默认豁免名单覆盖派发与协作工具、timeline 规划工具（`timeline_tree`、`timeline_tasks`、`timeline_pull`、`timeline_read`、`timeline_reply`）与上下文压缩工具 `compress`，内置文案以 DSH 常用工具名为准；宿主新增派发或控制面工具时需要自行加入 `exemptTools`。DSH 内置的 `compact` 是用户斜杠命令而非模型工具，不在名单内。
- 空数组 `exemptTools: []` 不被视为合法配置，会回退到默认名单；不支持「所有工具都计数」的用法。
- 不自动创建子代理，不改变 DSH 工具可见性。
- Timeline 写回同步依赖宿主向父代理投递 `subagent-settled` 通知，且只在该会话成功调用过 `timeline_tasks` 后生效；若模型不以 `timeline_tasks` 写回而通过文本答复，插件无法检测，gate 期间每轮可多次被拒，但被拒的派发不消耗主门禁的 `maxDeniesPerTurn` 配额（同步门禁不设每轮上限，只由成功写回或切换配置解除）。

## 许可证

[MIT](LICENSE)，详见 [LICENSE](LICENSE)。
