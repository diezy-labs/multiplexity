# Agent Chat Panel — Design, API Contract & Delivery (`0.3.0`)

> **Owner roles** — UI/UX, Frontend, Rust Backend, and QA.
>
> **Dependencies** — [Local runtime pilot](../design/README.md#chat-agent-runtime-pilot), [API contract](api-contract.md), and [database design](database-design.md).
>
> **Target files** — [Chat workspace](../../src/components/ChatWorkspace.tsx), [Codex panel](../../src/components/CodexChatPanel.tsx), and [Rust Chat handler](../../rust/app/src/ai.rs).

## Baseline and scope

On `main` at `f4ea88c`, the Codex App Server pilot is an opt-in checkbox in the model popover. Chat uses the same empty state for both runtimes. The local runtime probe already checks the executable and the isolated Codex account. App Server exposes threads and events through JSON-RPC. Multiplexity owns the panel and renders those events in its existing Chat surface.

References [Codex partner client architecture](https://openai.com/index/unlocking-the-codex-harness/) and [App Server lifecycle](https://learn.chatgpt.com/docs/app-server).

## Phases and acceptance

| Phase | Deliverable | Acceptance gate |
| --- | --- | --- |
| 1. Design | Four editable frames on **05 · Chat & Composer** in [Multiplexity Complete Pages](../design/multiplexity-pages-complete.figcraft). | Given page 05 in FigCraft, when the designer inspects the layers below the original Chat reference, then Chat default, Codex ready, sign-in required, and active at 1024 px are available. |
| 2. Contract | Separate Chat and Codex panels within the existing Chat page. Persist the runtime on each conversation and expose safe resume metadata. | Define admission checks, migration behavior, and the exact runtime selected before the first prompt. |
| 3. Build and test | Implement tab navigation, readiness, resume entry point, and the provider-aware composer. Retain existing tool activity and source-sharing behavior. | Given the Chat and Codex panels, when the user opens Codex, then readiness is visible before their first prompt and native turns stay within the Codex conversation. Verify setup states, legacy history, and resume. |
| 4. Verify | Browser comparison against FigCraft at 1440 and 1024 px, frontend checks, Rust checks, and reviewable branch. | Show a visible Codex panel before any prompt. Inspect screenshots and report the difference between offline fixtures and live provider verification. |

- [X] **Design** — Four editable Agent Chat frames on page 05. [Design checklist](../design/tasks-design.md#agent-chat-panel)
- [X] **Contract** — Runtime binding, readiness, and native resume are defined and implemented. [Contract](#contract)
- [X] **Build and test** — Runtime tabs, readiness, and resume are implemented on the Agent Chat Panel branch. [Codex panel](../../src/components/CodexChatPanel.tsx), [Codex panel tests](../../tests/unit/codex-chat-panel.test.tsx)
- [X] **Verify with fixtures** — Desktop and compact browser checks passed using the local App Server protocol fixture. [Verification](#verification)
- [ ] **Live check** — Exercise a signed-in model turn and resume using live Codex App Server.

## Contract

- **Tab selection.** Chat is the default. Codex App Server opens an agent-specific panel before a prompt is sent. Both tabs share the application shell, sidebar components, composer primitives, and transcript renderer. Tab changes do not send prompts. New conversations and sidebar history are scoped to the selected panel.
- **Readiness.** The Codex panel uses `/api/ai/settings` and `POST /api/ai/runtime/probe`. The probe checks the App Server handshake and account status without refreshing credentials or running a model turn. Display runtime unavailable, install required, provider setup required, checking, sign-in required, ready, or probe error. Sending is available only when ready. Existing transcripts remain readable during setup or failure.
- **Runtime binding.** Persist the runtime on new conversation records, with an empty runtime for generic Chat and `codex-app-server` for Codex. Migrate historical conversations whose assistant replies all identify Codex App Server. Mixed or unclassified transcripts remain in Chat. The backend rejects a request that tries to send on a conversation using the other runtime. Direct legacy callers omitting runtime continue to create generic Chat conversations. Forks retain the panel and discard native resume references.
- **Resume.** Expose a nullable model hint from the latest eligible assistant reply for the local Chat scope. The browser may open the associated Multiplexity conversation and restore its model. The next turn uses the existing native resume mechanism. The backend owns the thread ID and checks runtime, model and case scope. A lost native pointer starts a new runtime session within the visible conversation. A change in model does not present a resume guarantee.
- **Governance.** Codex keeps the pilot's local agent workspace, read-only policy, separate account, and approval rules. SSH and repository selection belong to generic Chat context. The Codex composer supports explicit attachment and log source controls. File writes, remote execution, and live Antigravity turns remain outside this phase.

## Permission modes

The API accepts `read-only`, `ask` and `allow-all` (`validate_chat` in `ai.rs`, `validate_role_fields` in `board/mod.rs`). The UI names differ. CLI providers are `codex`, `kiro` and `antigravity` (`settings::is_cli`). All other providers (`openai`, `claude`, `gemini`, `ollama`, `openrouter`, `groq`, `grok`, `custom`) are API providers.

| API value | Chat label (`ChatComposer.tsx`) | Board label (`BoardRolesModal.tsx`) | Chat and API provider | Chat and CLI provider | Board and API provider | Board and CLI provider |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `read-only` | Read only | Read-Only | Tools: `list_artifacts`, `read_artifact`. No writes. | Codex `-s read-only`, approval `never`. Kiro read tools only (`fs_read`, `grep`, `glob`). Antigravity `strict`. | Same as Chat. | Same as Chat. |
| `ask` | Confirm source sharing | Ask Approval (default for a new role) | Same tools as `read-only`. If the request carries `sources` or `evidenceIds` and `approved` is not `true`, the API answers `428` `approvalRequired` and the UI asks before sending. | Same limits as `read-only`, plus the same `428` source check. | Same tools as `read-only`. No source prompt: the `428` check exists only in the Chat handler. Approval is the stage's own `requires_approval` gate. | Same limits as `read-only`. |
| `allow-all` | Not offered in the picker. The API still accepts it. | Allow All | Adds `write_artifact` (saves under `artifacts/`). | Rejected with `403` "CLI providers cannot run with Allow All (sandbox bypass)...". | Same as Chat. | Rejected: role save and update return `403`; a run fails with `Role "<name>": ...`. `BoardRolesModal` shows a warning and the API error. |

- One helper decides the CLI rule: `settings::reject_cli_allow_all` (`ai/settings.rs`). It is called from the Chat handler (`ai.rs`), Board role save and update (`board/mod.rs`), and Board runs (`board/runner.rs`).
- The Codex App Server runtime ignores the picker. It always starts with `sandbox: read-only` and `approvalPolicy: never` (`ai/runtime.rs`), and declines writes and commands.
- `ask` never grants more than `read-only` to a tool. It only adds the source-sharing confirmation in Chat.

## Design handoff

The tabs sit above Chat content. Codex shows the runtime identity, effective workspace and permission, and a readiness badge immediately. The empty ready state offers a new prompt and one eligible recent session. The setup state links to AI Provider settings and provides a retry. Tool activity stays inline in the transcript. The compact frame is the same layout with wrapping labels and scrollable transcript content.

The build uses the shipped sidebar widths, buttons, icons, and message actions. At 1024 px, a growing transcript scrolls inside the Chat panel while the tabs and composer stay in view.

## Verification

- FigCraft CLI 0.19.0 opened and rendered page 05 with the four editable frames. The archive integrity check passed. All 16 pages and the original layers were preserved.
- `npm run typecheck`, `npm run lint`, and `npm run build:web` passed. Vitest passed 434 tests across 38 files. Rust passed 66 tests, and `npm run rust:check` passed with warnings treated as errors.
- The standard Rust browser smoke test passed. A separate Chrome run used the built frontend, Rust server, a disposable database, and a local Codex App Server protocol fixture. It exercised Chat as the default, the Codex tab before any prompt, sign-in gating, the first native turn alongside existing Chat history, streamed plan and approval events, and native resume after reload. The run checked for horizontal overflow and kept the composer visible at 1024 px. Axe reported zero serious or critical violations on the ready panel at 1440 px and the active conversation at 1024 px.
- Browser verification used fixture credentials and provider responses. The subsequent Show tabs work records its [local verification and pending live checks](chat-workspace-tabs.md#10-cross-phase-verification).
