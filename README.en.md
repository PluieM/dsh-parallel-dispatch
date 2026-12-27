# dsh-parallel-dispatch

A DeepSeek Harness (DSH) host plugin that observes root-agent parallel dispatch, reminds when it is overdue, and optionally gates non-dispatch calls.

On long tasks that benefit from parallel work, a root agent often keeps calling tools serially instead of delegating independent subtasks to subagents. `dsh-parallel-dispatch` turns that from a line in a prompt into a runtime mechanism: it counts how many work calls the root agent makes without dispatching, injects a reminder on the next step once a threshold is reached, and optionally denies further non-dispatch calls until a dispatch happens.

## Features

| Layer | How it works | Default |
|---|---|---|
| Observe | Listens to `agent/pre-step` and `tools/post-execute` and keeps step and work-call counts in memory; never changes tool results | On (`enabled: true`) |
| Remind | Appends a user-role notice to the `agent/pre-step` decision with current counts, general parallel-dispatch suggestions and a concrete next step | On (`mode: remind`) |
| Gate | Returns `deny` plus a readable reason from `tools/pre-execute` for non-exempt root-agent calls, pushing toward a dispatch first | Off (only in `mode: gate`) |
| Write-back sync | After a subagent settlement notice (`source.kind: subagent-settled`), reminds the root agent to verify results and write them back with `timeline_tasks`; can optionally deny new dispatches until written back | Remind (`requireTimelineSync: remind`) |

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

Message shape: `{ role: 'user', id, content: [{ type: 'text', text }], source: { kind: 'parallel-dispatch', form: 'notice', summary } }`, recursively frozen, with `summary` at most 120 characters. The built-in reminder text is five lines of Simplified Chinese (at most 120 characters each) and gives general parallel-dispatch advice only, without citing any specific project or version of `AGENTS.md`: it reports non-exempt work calls and steps this turn; suggests considering splitting work when the current task contains independent, separable subtasks (such as changing multiple independent files or gathering several lines of evidence); asks to break down subtasks and acceptance criteria before dispatching (optionally recorded in timeline or team_task), dispatch concurrently in one message with `subagent` / `subagent_fork` and accept each result on return; notes that reasoning effort inherits the configured child default (falling back to the parent when unconfigured; when an adjustment is truly needed, pass `provider`, `model` and `reasoning_effort` together in one `subagent` call — the built-in `subagent_fork` has none of these fields); and states that whether to dispatch and which exceptions apply are governed by the current project rules, asking for a reason when not dispatching, followed by how many further reminders remain available this turn. The built-in deny reason likewise lists no specific criteria or exception list; it only says that a task unsuited to parallel dispatch (for example tightly coupled, needing continuous context, lacking information, or otherwise covered by project rules) should be explained in the reply.

### Gate layer (`mode: gate`)

A call receives `{ kind: 'deny', reason }` when all of the following hold:

- `enabled` is true, `mode === 'gate'` and `maxDeniesPerTurn > 0`;
- the call comes from a root-agent session and its tool name is not in `exemptTools`;
- it is not the top-level `run_code` container (that is never denied, otherwise the root agent could not call any tool);
- nothing has been dispatched this turn and `workCalls >= thresholds.workCalls`;
- denies this turn are below `maxDeniesPerTurn`.

The reason is a three-part message: factual counts, an immediately actionable evaluation and dispatch suggestion, and a note that an unsuited task should be explained (governed by the current project rules) plus a statement that this call was not executed. Once the per-turn deny limit is reached, calls are allowed again and only reminders remain, avoiding a loop of repeated denials.

### Write back to Timeline after subagents finish (`requireTimelineSync`)

When a subagent settles, the host delivers a user-role notice with `source.kind === 'subagent-settled'` to the parent agent. If `timeline_tasks` has succeeded in this session (`timelineUses > 0`), the plugin uses that to require the root agent to write results back to Timeline first:

- `remind` (default): once a settlement notice awaits write-back, inject one sync reminder on the next `agent/pre-step` (`source.kind: parallel-dispatch`, fixed `summary`) asking the agent to verify the result and write the task's `done`/`status`, `note` and remaining work back with `timeline_tasks`. Each notice is reminded once per batch, does not consume the `maxPromptsPerTurn` quota, and is independent of `mode` (`mode: off` only disables the dispatch reminder and main gate, not write-back sync).
- `gate`: on top of `remind`, deny the root agent's next `subagent` / `subagent_fork` dispatches while results remain unwritten (returning `deny` with the pending count); other tools (including reads, tests needed for verification, and `timeline_tasks` itself) are unaffected, and subagent sessions are never denied.
- `off`: no sync reminder and no dispatch denial.

Only a successful (`result.isError !== true`) `timeline_tasks` call clears the pending and consumed counters; failed calls do not. Sessions that never used Timeline get no sync reminder and no sync gate.

## Installation

Requires Node.js `>=22.19.0` and DSH `>=0.3.0-rc.4 <0.4.0` (see `engines` in `package.json`). Latest version: `0.2.1` ([npm](https://www.npmjs.com/package/dsh-parallel-dispatch)).

### Via the DSH plugin manager (recommended)

Add the plugin from the DSH **Plugins** page (source: npm or a market), or call the plugin manager's `install_bundle` in a session with the package name `dsh-parallel-dispatch` (optionally pinned, e.g. `dsh-parallel-dispatch@0.2.1`). It is enabled by default after installation and takes effect immediately or after a restart depending on host hot-reload support.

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

1. Run `npm pack` in this repository to produce a tarball (for example `dsh-parallel-dispatch-0.2.1.tgz`).
2. In the target profile's `package.json`, add `"dsh-parallel-dispatch": "file:<absolute path to tarball or repository>"` under `dependencies`.
3. Add `dsh-parallel-dispatch` to the `dsh.profile.bundles` array in the same file.
4. Run `pnpm install` in the profile directory, then reload the profile or restart DSH.

### Uninstall

Remove the package from `dependencies` and `dsh.profile.bundles`, delete any override for it in the profile's `cordis.patch.yml`, run `pnpm install` and reload.


## Configuration

### Configuring from the Plugins page

Open the **Plugins** page in DSH, open the bundle that contains `dsh-parallel-dispatch`, and click the **Configure** control on its row to open this plugin's configuration form (the entry lives only on the Plugins page, not in Settings). The form edits:

- Run mode `mode` (`remind`, `gate`, or `off`);
- Write-back sync mode `requireTimelineSync` (`off`, `remind`, or `gate`);
- Trigger thresholds `thresholds.workCalls`, `thresholds.steps`, `thresholds.cooldownSteps`;
- Per-turn limits `maxPromptsPerTurn`, `maxDeniesPerTurn`;
- Exempt tools `exemptTools` (one tool name per line);
- Custom texts `reminderText`, `denyReasonTemplate` (empty uses the built-in templates).

Saving writes the hot-updated config references and takes effect immediately (except switching to `gate` from another mode, enabling the gate with `maxDeniesPerTurn`, or switching `requireTimelineSync` to `gate`, as described under Hot-reload boundaries). The `enabled` master switch is not part of the form: change it in YAML, or use the row switch on the Plugins page to enable or disable the whole plugin.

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
    requireTimelineSync: remind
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
| `requireTimelineSync` | `off` \| `remind` \| `gate` | `remind` | Write-back after subagents finish: off / remind only / deny the root agent's new `subagent` and `subagent_fork` dispatches until written back; only applies when `timeline_tasks` succeeded in this session |

Default `exemptTools`: `subagent`, `subagent_fork`, `list_agents`, `wait_agent`, `send_message`, `team_task_create`, `team_task_get`, `team_task_list`, `team_task_update`, `skill`, `ask_user_question`, `timeline_tree`, `timeline_tasks`, `timeline_pull`, `timeline_read`, `timeline_reply`, `compress`.

Invalid values fall back to defaults per field and never prevent the plugin from loading.

### Hot-reload boundaries

- `enabled`, `mode`, `requireTimelineSync`, `thresholds.*`, `maxPromptsPerTurn`, `maxDeniesPerTurn`, `exemptTools` and text fields are re-read on every event and take effect immediately.
- The gate hook is registered at plugin apply time only when `enabled && mode === 'gate' && maxDeniesPerTurn > 0` or `enabled && requireTimelineSync === 'gate'`. Switching from `remind` or `off` to `gate`, changing `maxDeniesPerTurn` from `0` to a positive value, or switching `requireTimelineSync` to `gate` when the hook was not registered at startup requires a config change and a plugin reload (or toggling the plugin row switch); switching back takes effect immediately.
- The graphical configuration page is registered only on the Plugins page (`plugins.row.config`); there is no Settings-page entry. YAML configuration remains available when the client is absent or when changing `enabled`.
- After upgrading this plugin (for example replacing a local tarball), the running Host may still hold the old module; saving new fields from the configuration page is then rejected (save-failed message). Toggle the plugin's enable switch or reload/restart the plugin so the new module takes effect, then save again.

## Interoperability

- Multiple plugins using `tools/pre-execute` form a waterfall in load order. If another dispatch-oriented gate plugin is enabled, keep only one of them in `gate` mode and set the rest to `remind`.
- The built-in reminder and deny texts are generic and not tied to any specific project rule set: counts in them come from real state, but when to dispatch and which exceptions apply are left to the current project's `AGENTS.md` or equivalent rules; the plugin neither parses nor enforces any particular clause. If your project rules define concrete criteria, thresholds or exception lists that you want spelled out in reminders, provide them via `reminderText` / `denyReasonTemplate`; the built-in text contains no threshold numbers, so changing `thresholds.*` needs no text update.

## Development and testing

```bash
npm test         # node --test --experimental-test-isolation=none "test/*.test.js"
npm run check    # node --check each module under lib/
npm run pack     # npm pack --dry-run preview of published contents
```

- Release: pushing a `v*` tag to Gitea triggers `.gitea/workflows/publish.yml`, which verifies, tests, packs, publishes to npm and creates a matching Gitea Release; see [Gitea Actions release workflow](.gitea/workflows/README.md) for triggers, secrets and steps.
- `test/core.test.js` (38 cases): config normalization, thresholds and cooldown, dispatch detection, turn reset, `deniedCallIds`, gate conditions, text line limits and placeholders, `requireTimelineSync` normalization and state machine, settlement-notice counting, write-back clearing, sync reminder and sync gate decisions.
- `test/index.test.js` (27 cases): a fake `ctx` driving `agent/pre-step`, `tools/pre-execute` and `tools/post-execute` to verify message injection, gate denials, hot reload, subagent isolation and Timeline write-back sync reminder / gate.
- `test/schema.test.js` (8 cases): schemastery config schema defaults, volatile reference unwrapping and hot reload, entry export and `settings.configure({ auto: false })`, package manifest declarations.
- `test/client.test.js` (46 cases): browser bundle registration (`plugins.row.config` only, never `settings.section`), draft normalization and validation, React form rendering and save payloads.
- All 119 cases pass (Node 26 and Node 24). The Host side has been verified in a real session on DSH 0.3.0-rc.4: a reminder was injected once the threshold was reached and a `subagent` call followed; no injection was observed in subagent sessions. Timeline write-back sync has been verified in a real session: with `requireTimelineSync: gate`, a subagent settlement injects the sync reminder, a new root `subagent` dispatch is denied while results are unwritten, and dispatching is allowed again after a successful `timeline_tasks` write-back.

Modules:

- `lib/core.js`: pure state machine and config normalization (including volatile reference unwrapping and `requireTimelineSync` state/decisions; no I/O, no host dependency).
- `lib/text.js`: built-in reminder body, deny reason template, Timeline write-back sync reminder and deny templates, and placeholder replacement.
- `lib/host-runtime.js`: local `createUserMessage`, `deepFreeze` and related runtime adapters.
- `lib/schema.js`: config schema based on `@deepseek-ai/schemastery` (all fields except `enabled` are hot-updatable).
- `lib/index.js`: host entry; exports the config schema, registers event hooks and conditionally registers the gate.
- `lib/client.js`: browser configuration form (lazy CJS bundle loaded by the host module loader).
- `locale/`, `icon.svg`: Plugins-page row metadata and icon.

## Known limitations

- The plugin does not parse task semantics and cannot tell whether parallelizable subtasks actually exist; it only counts, reminds and optionally denies. Exception decisions remain with the model and the user. The built-in texts are generic advice and cite no particular `AGENTS.md` version, section number, numeric criteria or exception list; if your workspace rules differ, customize the texts in the plugin configuration page.
- Counters are in-memory per session only; nothing is persisted or shared across sessions.
- The gate triggers on the `workCalls` threshold only, not on `steps`; if the model still does not dispatch, calls are allowed again after `maxDeniesPerTurn`, so this is corrective guidance rather than a hard block.
- The default exempt list covers dispatch and collaboration tools, the timeline planning tools (`timeline_tree`, `timeline_tasks`, `timeline_pull`, `timeline_read`, `timeline_reply`) and the context-compression tool `compress`; built-in text targets common DSH tool names. If the host adds new dispatch or control-plane tools, add them to `exemptTools` yourself. DSH's built-in `compact` is a user slash command, not a model tool, so it is not in the list.
- An empty `exemptTools: []` is not treated as valid and falls back to the default list; there is no "count every tool" mode.
- Does not create subagents automatically and does not change DSH tool visibility.
- Timeline write-back sync relies on the host delivering `subagent-settled` notices to the parent agent and only takes effect after `timeline_tasks` has succeeded in the session. If the model answers in plain text instead of writing back with `timeline_tasks`, the plugin cannot detect it; during `gate`, dispatches may be denied repeatedly, and denied dispatches do not consume the main gate's `maxDeniesPerTurn` quota (the sync gate has no per-turn cap and is lifted only by a successful write-back or a config change).

## License

[MIT](LICENSE) — see [LICENSE](LICENSE).
