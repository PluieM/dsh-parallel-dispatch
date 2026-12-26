# dsh-parallel-dispatch

A DeepSeek Harness (DSH) host plugin that observes root-agent parallel dispatch, reminds when it is overdue, and optionally gates non-dispatch calls.

On long tasks that benefit from parallel work, a root agent often keeps calling tools serially instead of delegating independent subtasks to subagents. `dsh-parallel-dispatch` turns that from a line in a prompt into a runtime mechanism: it counts how many work calls the root agent makes without dispatching, injects a reminder on the next step once a threshold is reached, and optionally denies further non-dispatch calls until a dispatch happens.

## Features

| Layer | How it works | Default |
|---|---|---|
| Observe | Listens to `agent/pre-step` and `tools/post-execute` and keeps step and work-call counts in memory; never changes tool results | On (`enabled: true`) |
| Remind | Appends a user-role notice to the `agent/pre-step` decision with current counts, criteria and a concrete next step | On (`mode: remind`) |
| Gate | Returns `deny` plus a readable reason from `tools/pre-execute` for non-exempt root-agent calls, pushing toward a dispatch first | Off (only in `mode: gate`) |

- Root agents only: subagent sessions (`session.header.origin === 'subagent'`) are never reminded or denied.
- No model-written markers or todo items: criteria come solely from host events (tool names, step count, turn changes).
- No third-party runtime dependencies beyond the host-provided `@deepseek-ai/schemastery` used for the config schema; does not patch DSH source or `AGENTS.md`.

## How it works

```mermaid
flowchart LR
  A["Root agent calls a tool"] --> B["Count in tools/post-execute"]
  B -->|Not dispatched and threshold reached| C["Inject user-role reminder in agent/pre-step"]
  C -->|mode: gate| D["Deny non-exempt call in tools/pre-execute"]
  D -->|Per-turn deny limit reached| E["Allow again; reminders only"]
  B -->|Successful subagent call observed| F["Stop reminding and gating this turn"]
```

### Counting rules

- Scope: root-agent calls observed in `tools/post-execute` whose final decision is `accept` and which were not aborted.
- `workCalls`: leaf work-call count. The top-level `run_code` container is not counted; nested tool calls inside it are counted individually. Tools listed in `exemptTools` are not counted.
- `steps`: model steps confirmed to enter execution at `agent/pre-step`, incremented by one each time.
- `dispatched`: set only when a successful (`result.isError !== true`) `subagent` or `subagent_fork` call is observed; `team_task_create` is exempt from counting but does not mark dispatch.
- Calls denied by this plugin may still reach `tools/post-execute`; they are skipped by `callId` so they never inflate `workCalls`.
- New round: all counters and cooldown reset on a turn change or a new real user message.
- Tool names are normalized (text after the last `.`) before comparing against the exempt list.

### Remind layer (default)

When all of the following hold, one user-role message is appended to `decision.messages` on the next `agent/pre-step`:

- `enabled` is true and `mode` is not `off`;
- nothing has been dispatched this turn (`!dispatched`);
- reminders this turn are below `maxPromptsPerTurn`;
- at least `thresholds.cooldownSteps` steps have passed since the last reminder;
- `workCalls >= thresholds.workCalls` or `steps >= thresholds.steps`.

Message shape: `{ role: 'user', id, content: [{ type: 'text', text }], source: { kind: 'parallel-dispatch', form: 'notice', summary } }`, recursively frozen, with `summary` at most 120 characters. The built-in reminder text is five lines of Simplified Chinese (at most 120 characters each) covering the key points of AGENTS.md section 8 (diffing or reading ≥3 mutually independent files/modules, ≥2 independent lines of external evidence, a single line expected to need ≥8 tool calls, or ≥2 separable independent deliverables; hitting any one means dispatch by default), breaking down subtasks and acceptance criteria before dispatching (optionally recorded in timeline or team_task), dispatching concurrently in one message with `subagent` / `subagent_fork` and accepting each result on return, inheriting the configured child default reasoning effort (falling back to the parent when unconfigured; when an adjustment is truly needed, pass `provider`, `model` and `reasoning_effort` together in one `subagent` call — the built-in `subagent_fork` has none of these fields), exceptions limited to the section 8 list with the specific exception and reason stated in the first paragraph of the reply, and how many further reminders remain available this turn.

### Gate layer (`mode: gate`)

A call receives `{ kind: 'deny', reason }` when all of the following hold:

- `enabled` is true, `mode === 'gate'` and `maxDeniesPerTurn > 0`;
- the call comes from a root-agent session and its tool name is not in `exemptTools`;
- it is not the top-level `run_code` container (that is never denied, otherwise the root agent could not call any tool);
- nothing has been dispatched this turn and `workCalls >= thresholds.workCalls`;
- denies this turn are below `maxDeniesPerTurn`.

The reason is a three-part message: factual counts, an immediately actionable dispatch instruction, and the exception list plus a statement that this call was not executed. Once the per-turn deny limit is reached, calls are allowed again and only reminders remain, avoiding a loop of repeated denials.

## Installation

Requires Node.js `>=22.19.0` and DSH `>=0.3.0-rc.4 <0.4.0` (see `engines` in `package.json`). Latest version: `0.1.1` ([npm](https://www.npmjs.com/package/dsh-parallel-dispatch)).

### Via the DSH plugin manager (recommended)

Add the plugin from the DSH **Plugins** page (source: npm or a market), or call the plugin manager's `install_bundle` in a session with the package name `dsh-parallel-dispatch` (optionally pinned, e.g. `dsh-parallel-dispatch@0.1.1`). It is enabled by default after installation and takes effect immediately or after a restart depending on host hot-reload support.

### Manual installation in a profile (npm)

1. In the DSH profile directory (e.g. `~/.dsh/profiles/desktop`) run:

   ```bash
   pnpm add dsh-parallel-dispatch
   ```

   (Or `npm install dsh-parallel-dispatch`; DSH ships its own pnpm, so `pnpm add` is recommended.)
2. Add `dsh-parallel-dispatch` to the `dsh.profile.bundles` array in that directory's `package.json` (already done automatically when installed through the plugin manager).
3. Reload the profile or restart DSH.

### Prerelease versions

Prereleases (e.g. `0.2.0-rc.1`) are published under npm's `next` dist-tag and do not take over `latest`:

```bash
pnpm add dsh-parallel-dispatch@next
# or pin a version: pnpm add dsh-parallel-dispatch@0.2.0-rc.1
```

### From source or a local tarball (development)

1. Run `npm pack` in this repository to produce a tarball (for example `dsh-parallel-dispatch-0.1.1.tgz`).
2. In the target profile's `package.json`, add `"dsh-parallel-dispatch": "file:<absolute path to tarball or repository>"` under `dependencies`.
3. Add `dsh-parallel-dispatch` to the `dsh.profile.bundles` array in the same file.
4. Run `pnpm install` in the profile directory, then reload the profile or restart DSH.

### Uninstall

Remove the package from `dependencies` and `dsh.profile.bundles`, delete any override for it in the profile's `cordis.patch.yml`, run `pnpm install` and reload.


## Configuration

### Configuring from the Plugins page

Open the **Plugins** page in DSH, open the bundle that contains `dsh-parallel-dispatch`, and click the **Configure** control on its row to open this plugin's configuration form (the entry lives only on the Plugins page, not in Settings). The form edits:

- Run mode `mode` (`remind`, `gate`, or `off`);
- Trigger thresholds `thresholds.workCalls`, `thresholds.steps`, `thresholds.cooldownSteps`;
- Per-turn limits `maxPromptsPerTurn`, `maxDeniesPerTurn`;
- Exempt tools `exemptTools` (one tool name per line);
- Custom texts `reminderText`, `denyReasonTemplate` (empty uses the built-in templates).

Saving writes the hot-updated config references and takes effect immediately (except switching to `gate` from another mode or enabling the gate with `maxDeniesPerTurn`, as described under Hot-reload boundaries). The `enabled` master switch is not part of the form: change it in YAML, or use the row switch on the Plugins page to enable or disable the whole plugin.

### Configuration file

Default configuration ships in the bundle's `cordis.patch.yml` and can be overridden in the profile's `cordis.patch.yml`:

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
```

| Key | Type | Default | Description |
|---|---|---|---|
| `enabled` | boolean | `true` | Master switch; when `false` nothing is counted, injected or denied |
| `mode` | `remind` \| `gate` \| `off` | `remind` | Remind / remind plus gate / count-only debugging |
| `thresholds.workCalls` | integer `>=1` | `8` | Non-exempt work-call threshold (shared by reminder and gate) |
| `thresholds.steps` | integer `>=1` | `8` | Model-step threshold (independent fallback; reminder only) |
| `thresholds.cooldownSteps` | integer `>=0` | `4` | Minimum steps between two reminders |
| `maxPromptsPerTurn` | integer `1..10` | `2` | Maximum reminders injected per turn |
| `maxDeniesPerTurn` | integer `0..10` | `3` | Maximum denies per turn; `0` disables the gate |
| `exemptTools` | string[] | see below | Tools neither counted nor denied; empty or non-string arrays fall back to default |
| `reminderText` | string | built-in 5-line Chinese template | Custom reminder body; placeholders `{{workCalls}}` (non-exempt work calls this turn), `{{steps}}` (steps this turn), `{{remaining}}` (further reminders available after this one, not counting it) |
| `denyReasonTemplate` | string | built-in three-part template | Custom deny reason; `{{workCalls}}` `{{steps}}` `{{tool}}` |

Default `exemptTools`: `subagent`, `subagent_fork`, `list_agents`, `wait_agent`, `send_message`, `team_task_create`, `team_task_get`, `team_task_list`, `team_task_update`, `skill`, `ask_user_question`, `timeline_tree`, `timeline_tasks`, `timeline_pull`, `timeline_read`, `timeline_reply`, `compress`.

Invalid values fall back to defaults per field and never prevent the plugin from loading.

### Hot-reload boundaries

- `enabled`, `mode`, `thresholds.*`, `maxPromptsPerTurn`, `maxDeniesPerTurn`, `exemptTools` and text fields are re-read on every event and take effect immediately.
- The gate hook is registered at plugin apply time only when `enabled && mode === 'gate' && maxDeniesPerTurn > 0`. Switching from `remind` or `off` to `gate` (or from `maxDeniesPerTurn: 0` to a positive value) requires a config change and a plugin reload; switching back takes effect immediately.
- The graphical configuration page is registered only on the Plugins page (`plugins.row.config`); there is no Settings-page entry. YAML configuration remains available when the client is absent or when changing `enabled`.

## Interoperability

- Multiple plugins using `tools/pre-execute` form a waterfall in load order. If another dispatch-oriented gate plugin is enabled, keep only one of them in `gate` mode and set the rest to `remind`.
- Thresholds and exception lists in the reminder and deny texts are static strings; when workspace guidelines or threshold config change, update the text fields accordingly.

## Development and testing

```bash
npm test         # node --test --experimental-test-isolation=none "test/*.test.js"
npm run check    # node --check each module under lib/
npm run pack     # npm pack --dry-run preview of published contents
```

- Release: pushing a `v*` tag to Gitea triggers `.gitea/workflows/publish.yml`, which verifies, tests, packs, publishes to npm and creates a matching Gitea Release; see [Gitea Actions release workflow](.gitea/workflows/README.md) for triggers, secrets and steps.
- `test/core.test.js` (31 cases): config normalization, thresholds and cooldown, dispatch detection, turn reset, `deniedCallIds`, gate conditions, text line limits and placeholders.
- `test/index.test.js` (16 cases): a fake `ctx` driving `agent/pre-step`, `tools/pre-execute` and `tools/post-execute` to verify message injection, gate denials, hot reload and subagent isolation.
- `test/schema.test.js` (8 cases): schemastery config schema defaults, volatile reference unwrapping and hot reload, entry export and `settings.configure({ auto: false })`, package manifest declarations.
- `test/client.test.js` (46 cases): browser bundle registration (`plugins.row.config` only, never `settings.section`), draft normalization and validation, React form rendering and save payloads.
- All 101 cases pass. The Host side has been verified in a real session on DSH 0.3.0-rc.4: a reminder was injected once the threshold was reached and a `subagent` call followed; no injection was observed in subagent sessions.

Modules:

- `lib/core.js`: pure state machine and config normalization (including volatile reference unwrapping; no I/O, no host dependency).
- `lib/text.js`: built-in reminder body, deny reason template and placeholder replacement.
- `lib/host-runtime.js`: local `createUserMessage`, `deepFreeze` and related runtime adapters.
- `lib/schema.js`: config schema based on `@deepseek-ai/schemastery` (all fields except `enabled` are hot-updatable).
- `lib/index.js`: host entry; exports the config schema, registers event hooks and conditionally registers the gate.
- `lib/client.js`: browser configuration form (lazy CJS bundle loaded by the host module loader).
- `locale/`, `icon.svg`: Plugins-page row metadata and icon.

## Known limitations

- The plugin does not parse task semantics and cannot tell whether parallelizable subtasks actually exist; it only counts, reminds and optionally denies. Exception decisions remain with the model and the user.
- Counters are in-memory per session only; nothing is persisted or shared across sessions.
- The gate triggers on the `workCalls` threshold only, not on `steps`; if the model still does not dispatch, calls are allowed again after `maxDeniesPerTurn`, so this is corrective guidance rather than a hard block.
- The default exempt list covers dispatch and collaboration tools, the timeline planning tools (`timeline_tree`, `timeline_tasks`, `timeline_pull`, `timeline_read`, `timeline_reply`) and the context-compression tool `compress`; built-in text targets common DSH tool names. If the host adds new dispatch or control-plane tools, add them to `exemptTools` yourself. DSH's built-in `compact` is a user slash command, not a model tool, so it is not in the list.
- An empty `exemptTools: []` is not treated as valid and falls back to the default list; there is no "count every tool" mode.
- Does not create subagents automatically and does not change DSH tool visibility.

## License

[MIT](LICENSE) — see [LICENSE](LICENSE).
