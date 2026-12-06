# Chat Workspace Tabs — Audit, Contract & Delivery (`0.3.0`)

> **Owner roles** — UI/UX, Frontend, Rust Backend, and QA.
>
> **Baseline** — Multiplexity `6b33ae9` on PR #11. The audit and design branch builds on that Chat split between generic Chat and Codex App Server.
>
> **Dependencies** — [Agent Chat Panel specification](agent-chat-panel.md), [API contract](api-contract.md), and [Design tasks](../design/tasks-design.md#chat-workspace-tabs).

## 1. Goal and evidence

Build **Show tabs** as an optional workspace within Chat. Users can add, select, close, and reopen tools while retaining the underlying conversation. The panel can be hidden, shown alongside Chat, or expanded. The generic Chat and Codex App Server tabs still select a conversation runtime. The workspace tabs select a tool for the active conversation. Each tool remains subject to Multiplexity's account, project, and sharing rules.

The supplied Codex Desktop captures show the same right-hand split view with one New tab, a close icon, two window controls, a file/URL input, and launch entries for Side chat, Changes, Terminal, and Page. The open popover shows Changes, one repository with change counts, Sources, an add control, and View all. The captures establish labels and visible placement. OpenAI's public documentation establishes general tool behavior and layout commands. A direct Codex Desktop UI inspection was unavailable, so this document marks controls whose exact click outcomes were unobserved. The audited Multiplexity browser displayed an existing Summary drawer with Outputs, Run Steps & Agent, and Sources. That browser tab also displayed a history-load error, so the browser check establishes the layout and controls only. Backend findings come from the checked-out source.

### Codex Desktop breakdown and Multiplexity mapping

| Visible control | Evidence or limit | Multiplexity design and code gap |
| --- | --- | --- |
| Right-hand panel toggle and expand icon | Visible in the supplied captures. OpenAI documents full view, split view, and hidden tabs. The exact icon labels were unobserved. [Commands](https://learn.chatgpt.com/docs/reference/commands) | **Show tabs** and **Hide tabs** are one labeled control. **Expand** and **Back to split** manage the active pane. No existing resizable multi-tab container in `ChatWorkspace`. |
| New tab, close icon, Open list, and its overflow | Visible in the supplied captures. Focus transitions, restoration behavior, overflow contents, and default selections were unobserved. | A New tab launcher, tab strip, close targets, and overflow picker. Opening the existing singleton tool focuses its tab. New tab uses a scoped list, built with existing app primitives. |
| Search files or enter a URL, Suggested | Visible in the supplied captures. OpenAI confirms its built-in browser can open URLs in tabs. The local file index rules and Suggested ranking were unobserved. [Browser](https://learn.chatgpt.com/docs/browser) | Filter supported tools and artifacts already associated with the conversation. Defer filesystem and URL search until a scoped source contract exists. |
| Changes selector and repository row | The capture shows repo, branch, and additions/deletions. Official review docs describe Unstaged, Staged, Commit, Branch, and Last turn views. [Review local changes](https://learn.chatgpt.com/docs/code-review#review-local-changes) | Reuse the local repo policy and inspection. Existing `POST /api/workspace/git/inspect` returns branch, HEAD and dirty files. Patch preview/worktree validation serves a different operation, and `CodeReview` renders SCM review data. Add a bounded read-only staged/unstaged diff contract. |
| Sources, plus, View all | Labels/actions visible in the capture. Exact source picker types, View all behavior, and the title of the icon that opened the popover were unobserved. | Reuse Summary data and composer add-source flow. Distinguish draft attachments/log selections, sources already shared in the transcript, and generated outputs. **View all** opens the Sources tab. |
| Side chat | Visible tile. Official guidance describes a separate transcript and an explicit selected excerpt as context. [Side chat workflow](https://developers.openai.com/blog/mastering-codex-remote-for-engineering) | Existing Fork duplicates history and drops the native resume pointer. Implement an independent child conversation with explicit excerpt. Chat currently holds one active operation per user per app state, including cancellation. Offer draft while busy and explicit Send after release. |
| Terminal | Visible tile. OpenAI documents an integrated terminal and terminal toggle. Its default command, environment, and per-tab close behavior were unobserved. [Commands](https://learn.chatgpt.com/docs/reference/commands) | **Terminal SSH** uses existing SSH authorization and terminal lifecycle. First release links to the existing route. In-pane SSH is gated on socket lifecycle tests. A Chat tab conveys no local shell capability. |
| Page | Visible tile. OpenAI documents generated artifact previews and browser tab previews. The precise meaning of Page in this launcher was unobserved. [Work with files](https://learn.chatgpt.com/docs/artifacts-viewer) | **Artifact preview** can show supported output from the conversation. Reuse authenticated artifact loading, Markdown rendering, and download-only behavior. The full Workspace editor remains the editing surface. |
| Share icon | Visible icon. OpenAI docs describe a read-only snapshot and an audience selection flow. Opening the visible control was unobserved. [Share a Codex snapshot](https://learn.chatgpt.com/docs/use-chatgpt#share-a-read-only-snapshot-of-a-codex-thread) | Keep existing Copy transcript. Public snapshots are a separate delivery decision. Sharing is outside the Show tabs release. |
| Top bar ellipsis | Visible icon. Menu entries were unobserved. | Reuse existing conversation actions including rename, pin, fork, Copy transcript, move project, archive, and delete. Keep workspace tab overflow separate from conversation actions. |

OpenAI's [public CLI repository](https://github.com/openai/codex) documents the terminal agent and is a useful reference for the App Server boundary. The Desktop menu mapping above uses the supplied images and public Desktop guidance. REA was reviewed as an optional research reference. UI observations and primary documentation were sufficient to specify this scope. [REA repository](https://github.com/morluto/rea)

### Internal evidence

| Layer | Verified source | Implication |
| --- | --- | --- |
| Chat shell | [ChatWorkspace](../../src/components/ChatWorkspace.tsx#L735), [PanelTabs](../../src/components/ui/PanelTabs.tsx), [PageHeader](../../src/components/PageHeader.tsx) | Summary/clear/actions exist in the top bar and Summary has one right drawer. The runtime selector is already its own tablist. Keep separate accessible labels and focus. |
| Sources and outputs | [ChatWorkspace Summary](../../src/components/ChatWorkspace.tsx#L1060), [ChatComposer](../../src/components/ChatComposer.tsx), [AI handlers](../../rust/app/src/ai.rs#L1032) | Summary aggregates local draft selections and prior transcript metadata. Chat backend has explicit approval for eligible source reads. Inspecting the tabs does not invoke the chat POST. |
| Changes | [Workspace](../../src/pages/Workspace.tsx), [Git inspect](../../rust/app/src/pilot/git_apply.rs#L159), [CodeReviewDiff](../../src/components/CodeReviewDiff.tsx) | Share diff display where compatible. Keep SCM PR review, local branch status, and patch staging/apply as independently scoped flows. |
| Side chat | [Conversation history](../../rust/app/src/ai/history.rs), [Operation lock](../../rust/app/src/ai.rs#L89), [Chat send](../../rust/app/src/ai.rs#L1036) | Independent conversations are available. Parent reference, source selection, and busy routing need a contract. Until then use the existing lock. |
| Terminal | [TerminalPanel](../../src/components/TerminalPanel.tsx), [Terminal client](../../src/components/Terminal.tsx#L190), [Socket events](../../rust/app/src/machines/sockets.rs#L100) | The terminal event binds a selected VM and a socket lifecycle. Plan explicit connect and close, then test whether multiple pane mounts can maintain independently scoped sockets before enabling any embedded session. |
| Artifact | [Artifact editor](../../src/pages/Artifacts.tsx#L103), [Artifact backend](../../rust/app/src/core.rs#L667), [routes](../../src/client/main.tsx#L38) | The existing endpoint is account-scoped. The side tab also needs a conversation-level association before it can list or load outputs. |

## 2. UX contract and state transitions

The design lives in **05 · Chat & Composer**, lower on the canvas below the four original Agent Chat Panel frames. Ten editable frames cover the launcher, hidden, open/switch, full view, compact, context, and four tools. [Multiplexity Complete Pages](../design/multiplexity-pages-complete.figcraft)

The same document contains **Show tabs — Desktop** and **Show tabs — Compact** as native FigCraft prototype flows. The primary desktop path uses two representative tools, Changes and Sources, to demonstrate their tab lifecycle with mock content. The compact flow demonstrates the workspace and its overflow back path at 1024 px. [Open and reload the prototype](../design/README.md#membuka-live-preview-show-tabs)

| Event | Expected behavior |
| --- | --- |
| Show tabs from hidden | Restore the last visible active tab and tab order. With no open tabs, open one New tab launcher. If the available width cannot fit a useful split, display a single-pane workspace with Back to Chat. |
| Select New tab and choose a tool | New tab is temporary. Choosing a tool converts it in place. Opening an already open single-instance tool focuses its existing tab, using conversation plus tool and resource identifiers for identity. |
| Select, reorder, or close a tab | Switch via click or keyboard. Reorder by explicit menu actions in the first release. Close chooses the next surviving tab, then previous, then the launcher. Closing an active live tool requires its own lifecycle handling. |
| Hide tabs | Hide the workspace pane while retaining open tool descriptors, order, active tab, and the conversation draft in this mounted Chat session. Hiding or switching views never triggers Send, attach, Git mutations, or terminal Connect. |
| Expand or return to split | Render the active workspace tab full width within Chat. Restore the preceding split width on return. Use constrained divider width with keyboard resizing after the basic lifecycle passes. Chat and the tablist keep their identity through layout changes. |
| Change conversation or Chat runtime | Save the UI state for the old conversation, isolate the new conversation's tabs and active tool, and abort or ignore stale loads. Generic Chat and Codex App Server keep their distinct conversation scope. |
| Reload or sign out | Restore the validated layout for the signed-in account, current conversation, and runtime in the same browser tab. Sign-out clears workspace layout records. Draft content and live sessions stay in memory. |
| Empty, unavailable, or error | An unavailable tool shows its reason and an eligible existing route or Retry. The launcher stays accessible if any tool fails. At compact widths, Back to Chat and a tab overflow list remain reachable. |

Keep the existing top navbar, sidebar widths, Charcoal palette, and responsive shell primitives. The workspace tablist uses roving focus, Arrow/Home/End selection, a labeled close target per tab, visible keyboard focus, order controls in overflow, and focus return to Show tabs when hidden. The composer remains visible in split view. Test both Light and Dark themes.

## 3. Delivery phases and gates

| Phase | FE / BE work | Acceptance gate |
| --- | --- | --- |
| 0 — Design and audit | Review the canonical frames, data flow and action boundaries before implementation. | Show tabs is the main affordance. The renderer preserves 16 pages and all earlier layers. |
| 1 — Show tabs and safe content | FE scaffolds the tab lifecycle and adds Sources. Reuse existing scoped Chat data. Add read-only Artifact preview and existing route links where supported. No BE schema change required for layout. | Given a draft and two open tabs, switching, hiding, expanding, closing and changing conversation keep the correct draft and active tab. Two accounts cannot read each other's artifacts. Render at 1320 and 1024 px. |
| 2 — Live Changes | BE adds read-only local Changes. FE checks project eligibility. | The UI explains missing project eligibility or policy denial. Staged and unstaged views return separate results without mutating Git. Stale snapshots can be refreshed independently of Chat. |
| 3 — Side chat and Terminal SSH | Side chat requires isolated conversation binding and a busy state. In-pane SSH requires explicit connect, close and reconnect handling. | An active parent turn survives side-pane changes, prevents concurrent Send, and can be cancelled only by the correct control. The SSH session opens only after the explicit authorized Connect action. |
| 4 — Layout restoration | Restore tab order, the selected tool, and split width in the same browser tab. | Persist layout identifiers only. Recheck permissions on open, handle deleted targets, and clear account-scoped state at logout. |

- [X] **Phase 0** — `738b799` and `c55e266` deliver the canonical FigCraft design, both prototype flows, and the audit. [Prototype verification](#5-audit-verification)
- [X] **Phase 1** — `54818c9` delivers Show tabs, Sources, and scoped Artifact preview. [Implementation and checks](#6-phase-1-implementation)
- [X] **Phase 2** — `6089888` delivers the read-only Changes backend and tab. [Implementation and checks](#7-phase-2-implementation)
- [X] **Phase 3** — `19c74f4` delivers isolated Side chat and explicit in-pane Terminal SSH. [Implementation and checks](#8-phase-3-implementation)
- [X] **Phase 4** — `df390fe` delivers the resizable split and session layout restoration. [Implementation and checks](#9-phase-4-implementation)

## 4. BE / FE contract checkpoints

- **BE-TECH-08 (read-only Changes).** The authenticated `GET /api/ai/conversations/{id}/changes` resolves the owned conversation and approved local project checkout. `scope` selects staged or unstaged changes. The same route takes `file`, `revision`, and optional `offset` for a paginated file diff. [API contract](api-contract.md#chat-workspace-tools)
- **BE-TECH-09 (Side chat admission).** Authenticated `GET` and `POST /api/ai/conversations/{id}/side-chat` look up or create an independent child. The server inherits the parent's runtime and project and validates and redacts an optional excerpt before saving it. Child turns use the existing Chat endpoint and share the account's active-turn limit. Stop targets the active conversation ID. [API contract](api-contract.md#chat-workspace-tools)
- **FE-TECH-07 (Show tabs).** The launcher and workspace tablist manage keyed tool state separately from the runtime tablist. Switching layouts preserves the mounted Chat stream and composer. Switching conversations cancels stale preview loads. [Frontend tasks](tasks-frontend.md#phase-2--chat-workspace-tabs)
- **FE-TECH-08 (tool adapters).** Sources and Artifact preview use conversation scope, Changes uses the project checkout policy, and Side chat has a separate transcript and draft. In-pane Terminal SSH requires explicit Connect and closes its independent socket when hidden or switched away. [Frontend tasks](tasks-frontend.md#phase-2--chat-workspace-tabs)
- **FE-TECH-09 (layout restoration).** Tab order, selection, view, and split width use the authenticated account, conversation, and runtime as keys. [Phase 4 implementation](#9-phase-4-implementation)
- **QA-TECH-07 (delivery).** UI, Rust, and browser checks cover the tab lifecycle, conversation and account boundaries, and explicit tool actions. [Cross-phase verification](#10-cross-phase-verification)

## 5. Audit verification

The reference capture from OpenAI's public side-panel guide shows split Chat and a preview. The baseline Multiplexity browser capture shows the one-off Summary drawer. The design captures are renders of the canonical FigCraft layers. Direct captures of unopened Codex menus were unavailable during the audit.

FigCraft Desktop 0.19.0 displayed an older in-memory version until the canonical file was closed and reopened. After reopening, the Prototype panel showed both flows. The desktop presenter was exercised through Changes, New tab, Sources, switching tabs, expanding, returning to split, hiding and restoring the two-tab view, and closing Sources. The compact presenter was exercised through Show tabs, its overflow view, and Back to Chat. These checks cover the prototype with mock content.

## 6. Phase 1 implementation

- **Show tabs** lives in the existing Chat header. Summary remains available from its existing control. The workspace pane keeps its own tablist for Sources, generated outputs, and the launcher. The conversation component stays mounted across split, full, and compact layouts.
- Open tabs, order, active tool, and text drafts are scoped to the conversation and runtime. The first successful turn transfers the new conversation's tab layout to its assigned ID. Switching conversations clears the previous draft's source selections and attachments. Phase 4 adds layout restoration across a reload.
- Source rows describe whether an attachment or log is in the current draft or was shared in a previous turn. Add source opens the existing composer picker. Phase 1 linked to the existing Terminal SSH route. Phase 3 added an embedded terminal with explicit Connect.
- `GET /api/artifacts?name=…&conversation=…` checks that the artifact is referenced by an assistant message in that conversation for the signed-in user. The same condition applies to downloads. The Workspace route continues using its existing account-scoped contract. The preview renderer skips raw HTML and does not fetch Markdown images.
- The FigCraft flows use sample data independently of the local checkout and providers.

Phase 1 passed typecheck, lint, the production web build, 436 Vitest tests, 67 Rust tests, Clippy, and the standard browser smoke. A Chrome run with a local Codex protocol fixture checked layout switches during an active streamed response, scoped artifact preview, draft retention, and compact navigation. Axe reported no serious or critical findings in the tested dark and light split views at 1320 px and compact view at 1024 px.

## 7. Phase 2 implementation

Changes uses the saved local project on the active conversation. Desktop or the existing local runtime opt-in enables the endpoint. The backend rechecks the owner and configured Git workspace roots each time. The response covers tracked staged or unstaged edits, with a maximum of 200 summary entries and a 4 MiB capture. File details use the revision token, row index, and byte offset with chunks of up to 48 KiB. Oversized captures retain a partial summary and disable patch preview. The existing Settings policy applies to the canonical checkout path.

The fixture exercised rename metadata, separate Git scopes, stale revision rejection, foreign conversation and policy denial, and unchanged Git status. Frontend tests cover unavailable projects, denied access, refresh, and the scope toggle. [Git diff reference](https://git-scm.com/docs/git-diff)

## 8. Phase 3 implementation

Side chat starts with an independent transcript and draft. A read-only lookup may restore the existing child. The first explicit Send creates it idempotently for its parent. The server inherits runtime and project, verifies that the optional selection belongs to a saved parent message, and validates the parent again on later turns. Child chats stay out of the primary conversation list and inherit no native thread pointer. The existing account lock covers both chats. Stop requests for a side chat must name that active child. Deleting a parent removes its child and both transcripts.

Terminal SSH reuses the authenticated VM channel and host-key checks. The pane waits for an explicit Connect and backend PTY readiness. It opens an independent Socket.IO connection with automatic reconnection disabled. Switching away from the terminal, hiding the workspace, closing its tab, or leaving Chat ends that session. Reconnect is explicit. The embedded mode disables the existing Terminal SSH convenience actions that automatically send commands, inspect Git, or list directories. [Socket.IO client options](https://socket.io/docs/v4/client-options/)

## 9. Phase 4 implementation

The split divider supports pointer drag and keyboard arrows within a 36–54% range. Full and compact views hide this control. Returning to the split restores the stored width.

In the same browser tab, the workspace uses session storage keyed by the authenticated account, conversation, and runtime. The stored fields are view, width, order, and validated tool identifiers. The workspace rechecks the conversation's current outputs, checkout policy, and Side chat association when opening those tools. A deleted output shows its unavailable state. A restored Terminal SSH tab starts at the host picker and still needs Connect. Sign-out removes workspace layout records. Drafts, source selections, credentials, selected SSH host, and terminal output stay out of the layout store. Broader tools remain outside the current launcher.

## 10. Cross-phase verification

- The existing FigCraft archive retains 16 pages and the Desktop and Compact flows. Chrome verification compared the local changes, Side chat busy state, and connected Terminal SSH against the corresponding Chat frames.
- The local Git tests cover tracked staged/unstaged changes, rename and binary metadata, bounded file pages, authorization, stale revisions, and unchanged Git status. Side chat tests exercise excerpt ownership, runtime inheritance, independent transcripts, idempotent creation, the account run limit, targeted stop, and parent archive/deletion. Layout tests exercise identifier validation and account/conversation/runtime isolation.
- Browser verification uses the built React frontend, Rust backend, disposable Git checkout, local Codex protocol fixture, and a loopback SSH fixture. It verifies Changes and split width, explicit SSH Connect, PTY readiness, input and cleanup, explicit reconnect, Side chat admission while a parent turn streams, layout rehydration, and logout cleanup. The SSH fixture echoes input, and the provider fixture returns fixed responses. Office host and live Codex validation are separate from these results.
- Typecheck, lint, the production web build, 442 frontend tests, 69 Rust tests, Clippy, standard browser smoke, and Rust HTTP/Socket.IO smoke passed. The focused Axe checks passed for Changes in both themes and Side chat in desktop and compact layouts.
- The 2026-12-06 crosscheck reran 15 focused frontend tests across workspace tabs, Changes, Side chat, Terminal SSH, layout storage, and Codex panel, plus all 69 Rust tests. The saved FigCraft archive passed its integrity check and contains both Show tabs prototype flows with 61 interaction nodes.

### Live verification pending

- [ ] Run a signed-in turn and resume it against live Codex App Server. The local protocol fixture covers the Multiplexity flow.
- [ ] Verify PTY readiness, disconnect, and explicit reconnect against an approved office SSH host. The loopback SSH fixture covers the local lifecycle.

[OpenAI guide — Side panel, page 24](https://cdn.openai.com/pdf/8a9f00cf-d379-4e20-b06f-dd7ba5196a11/OAI_WhitePaper_Codex-maxxing26.pdf#page=24)
