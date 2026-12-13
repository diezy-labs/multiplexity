# Design Architecture, Figcraft Parity & Edge-State Audit — Multiplexity (`0.3.0`)

> **Owner Role:** UI/UX Designer & Design System Lead  
> **Handoff & A11y Audit Spec:** [`docs/design/handoff-specs-0.3.0.md`](handoff-specs-0.3.0.md)  
> **Design Artifacts Audited:**  
> - [`docs/design/multiplexity-pages-complete.figcraft`](multiplexity-pages-complete.figcraft) (`16` pages, `270` top-level frames, synced with `main` at `d56067e`)  
> - [`docs/design/multiplexity-uiux-redesign.figcraft`](multiplexity-uiux-redesign.figcraft) (`13` pages, `74` frames)  
> **Codebase Tokens & Primitives:** [`src/styles/globals.css`](../../src/styles/globals.css), [`src/components/ui/`](../../src/components/ui/index.ts), [`src/client/DashboardLayout.tsx`](../../src/client/DashboardLayout.tsx)

## Membuka desain di FigCraft

Pasang [FigCraft Desktop](https://github.com/storytold/figcraft/releases) dan font [Geist Mono](https://github.com/vercel/geist-font/releases) untuk tampilan desain lengkap. Jalankan dari root repo di macOS:

```sh
open -a FigCraft docs/design/multiplexity-pages-complete.figcraft
open -a FigCraft docs/design/multiplexity-uiux-redesign.figcraft
```

Jika FigCraft dipasang di folder Applications akun pengguna, path aplikasi juga bisa disebutkan langsung:

```sh
open -a "$HOME/Applications/FigCraft.app" docs/design/multiplexity-pages-complete.figcraft
```

---

## 1. Design Token Architecture (`src/styles/globals.css`)

Multiplexity enforces semantic CSS custom properties across Light and Dark modes (with Geist Sans & Geist Mono fonts):

- **Surface & Text Tokens:** `--ui-canvas` (`#faf9f5` / `#141413`), `--ui-surface` (`#ffffff` / `#262624`), `--ui-surface-elevated` (`#f5f4ed` / `#30302e`), `--ui-surface-subtle` (`#f0eee6` / `#1f1e1d`), `--ui-text` (`#141413` / `#faf9f5`), `--ui-text-secondary` (`#3d3d3a` / `#c2c0b6`), `--ui-text-muted` (`#5f5e59` / `#9c9a92`).
- **Interactive & Feedback Tokens:** `--ui-brand` (`#b5502f` / `#d97757`), `--ui-brand-fg`, `--ui-accent-soft`, `--ui-ring`, `--ui-info` / `--ui-info-soft`, `--ui-success` / `--ui-success-soft`, `--ui-warning` / `--ui-warning-soft`, `--ui-danger` / `--ui-danger-soft`.
- **Layout & Control Discipline:** Single-level scroll inside `SecondarySidebar`, `overflow-x: hidden` inside `.composer-popup` (`max-height: min(410px, 58vh)`), Tympanus **Reveal (`st-effect-2`)** layered push/reveal transitions (`translate3d`, `perspective: 1500px`, `@starting-style`, `visibility` focus gating, `overflow-x: clip`) across primary, 2nd-level, and right-docked sidebars, `@media (prefers-reduced-motion: reduce)` fallbacks, zero duplicated selectors inside popovers.
- **Seamless Button & Capture Alignment:** Default secondary `.ui-button`, `.composer-pill`, `.composer-menu-item`, `.ui-badge`, `.panel-tab`, and `.ui-icon-btn` remove redundant `1px` borders in favor of soft semantic surface fills (`color-mix(in srgb, var(--ui-text) 6%, transparent)` / `--ui-surface-subtle`), reserving high-contrast strokes strictly for `:focus-visible` rings, forced colors, inputs, and destructive hovers; `.composer-send` uses a borderless circular pill (`border-radius: 999px`) with smooth ambient composer glow (`data-ambient`, `data-busy`), inline Reasoning Effort slider (`supportsEffort`), and macOS `osascript` Terminal login support for `/api/ai/connect`.

---

## 2. Figcraft-to-Codebase Screen Parity Matrix

### A. `multiplexity-pages-complete.figcraft` (16 Canonical Pages, 270 top-level frames)

| Figcraft Page | Target Route / File | Code Parity Status | Concrete Gap / Design Action | Known Deviations (design vs code) |
| :--- | :--- | :--- | :--- | :--- |
| `01 · Tokens & Unified Top Bar` | [`globals.css`](../../src/styles/globals.css), [`DashboardLayout.tsx`](../../src/client/DashboardLayout.tsx) | Aligned | Zero undefined `--ui-*` tokens (`--ui-info-soft` added), `.icon-action { flex-shrink: 0 }` mobile guard (`DES-TECH-04`) | None known. Variables are hex copies of `globals.css`; they are not bound to nodes. |
| `02 · Login (/login)` | [`src/pages/Login.tsx`](../../src/pages/Login.tsx) | Aligned | Show/Hide password toggle + single-line local setup hint & `(i)` tooltip above password field (`QA-TECH-02`) | None known. |
| `03 · Terminal SSH (Main)` | [`src/pages/VirtualMachines.tsx`](../../src/pages/VirtualMachines.tsx) | Aligned | SSH key/passphrase toggle, `--ui-brand` active split pane, `24×24px` drag handles (`DES-TECH-04`) | None known. Frames `03 Terminal SSH / <Component> / <State>`: 13 host cards (online, warning 70-84, critical 85+, offline, unreachable, resources loading and failed, terminal open, drag target, dragging, 3 dark), 6 host list states, 10 Add/Edit SSH Host dialogs with every validation message, delete and notes dialogs, 8 terminal panel states, 16 Services modal states (list, scanning, errors, 403 denied, empty Environment, Git row and pull, restart and pull previews, files panel), 10 file editor states, 8 Snippets popup states, 3 snippet ConfirmDialogs. Not drawn: host status `checking` (code has only online, offline, unreachable), terminal search presets menu, fullscreen terminal, port test result pill, service logs modal, AI Analyze and Prettify dialogs. The older frame at the top still shows the pre-2026-12 card (text buttons); the new `Host card` frames match `VMCard`. |
| `04 · Investigate` | [`src/pages/Investigate.tsx`](../../src/pages/Investigate.tsx) | Implemented | Structured Checkmarx, Jira, and SCM evidence cards are available. Verify the enterprise trace in the pilot. | Frames added for lockfile pill states and the restart preview (cluster first, re-preview, no cluster). The Checkmarx card shows the real enum value; all four states are in the pill frame. Policy-denied restart shows as a status message, see page 13. |
| `05 · Chat & Composer` + `15 · Chat Popovers & Project` | [`ChatWorkspace.tsx`](../../src/components/ChatWorkspace.tsx), [`CodexChatPanel.tsx`](../../src/components/CodexChatPanel.tsx), [`ChatComposer.tsx`](../../src/components/ChatComposer.tsx), [`ChatProjectModal.tsx`](../../src/components/ChatProjectModal.tsx) | Aligned | Icon-only `Show tabs`/`Hide tabs` button with tooltip, active-chat-only sidebar selection & deduplicated `Recents`, mutually exclusive resizing `Summary` / `Snippets` inset drawer, & Codex Sessions + runtime thread import | Frames added: composer clears on send, embedded top bar (quiet ghost buttons), workspace tab button states. Older Chat frames still show the full-page top bar; the embedded variant hides Summary, Clear history and More. Page 15 changes: permission menu has two options (D13), Conversations Project tab, `ConfirmDialog` and `ConnectionBanner` frames. Page 15 frames `15 Chat Popovers / <Component> / <State>` are drawn to the target of the pending `fix/r1-review-followups` work (no project badge in the embedded bar, ghost style on icon toolbars): 9 embedded top bar states, 12 Conversations picker states (Active, Archived, All, Project list and sessions, rename, empty, search, error, 2 light), 12 project dialog states, 17 composer menu states (permission, approval card, SSH sources, repositories, provider and model, error, statuses), 9 full-page toolbar states, 4 More menu and 3 Summary drawer states, 3 ConfirmDialogs. Not drawn: Codex App Server composer variants beyond page 05, skills and diagnostics menus (`commands`, `skills`, `settings` in `ChatComposer`). |
| `06 · Workspace & Artifacts` | [`src/pages/Workspace.tsx`](../../src/pages/Workspace.tsx) | Aligned | `Changes` (`Patch Local Checkout` static `<Card>` without outer `:hover`/`:focus-within`), `Artifacts`, and `Toolbox` tabs covered | None known. |
| `07..09 · Library Directory, Detail, Skills` | [`src/pages/Library.tsx`](../../src/pages/Library.tsx) | Implemented | MCP discovery, read-only confirmation banner with the handoff 1.A sentence, and HITL JSON parameter modal | Banner sentence follows handoff 1.A (X5). Library row shows the same `Inspect / Run Tool` label as code. |
| `10 · Activity` | [`src/pages/Activity.tsx`](../../src/pages/Activity.tsx) | Aligned | Status (`success`/`denied`/`timeout`/`unknown`), environment badges, zero auto-retry button | Receipt rows show label and namespace; env relabel and `db_write` receipts have no sample row. |
| `11 · Databases` | [`src/pages/Databases.tsx`](../../src/pages/Databases.tsx) | Implemented | PostgreSQL schema selection, keyboard-scrollable `QueryResults` (`tabIndex=0`), concise PK Picker & EN mutation confirm | Frames added: connection form with Environment and `Allow writes & DDL` (read-only by default, B7) and the Query Guard states. |
| `12 · Konga & Confluent` | [`Konga.tsx`](../../src/pages/Konga.tsx), [`Confluent.tsx`](../../src/pages/Confluent.tsx) | Aligned | Konga borderless `<li>` row-only hover, ghost top-bar controls & `<Pagination>` + Confluent `Metadata Only` note banner with mode and `Read-Only` badges | Header follows handoff 3.B.1 (X4): `role=note` banner, mode badge and `Read-Only` badge. Group state tone table is in a note, not a separate frame. |
| `13 · OpenShift & Code Review` | [`Openshift.tsx`](../../src/pages/Openshift.tsx), [`CodeReview.tsx`](../../src/pages/CodeReview.tsx) | Aligned | OpenShift borderless `<li>` row-only hover, borderless Events segmented filters, `<Pagination>`, OpsPreviewDialog & CodeReview deep links | Frames added: 403 policy-denied preview, empty Environment (B12), pod exec denied. The embedded `OpsPreviewDialog` sample keeps `Policy: Allowed`; its Blocked branch is defence in depth (D15). |
| `14 · Settings (Side Menu)` | [`src/pages/Settings.tsx`](../../src/pages/Settings.tsx), [`IntegrationsSettings.tsx`](../../src/components/IntegrationsSettings.tsx) | Implemented | Vertical side menu matching Library + Checkmarx/Confluent/Schema Registry & MCP HTTP settings | None known. |
| `16 · Work Board & Modals` | [`Board.tsx`](../../src/pages/Board.tsx), [`BoardRolesModal.tsx`](../../src/components/BoardRolesModal.tsx), [`BoardSettingsModals.tsx`](../../src/components/BoardSettingsModals.tsx) | Aligned | Light/Dark `--ui-danger-soft` banners, `<Checkbox size="sm">`, `≥11px` labels & concise inspector empty copy (`DES-TECH-04`) | Frames added: Allow All rejected for a CLI provider (warning before save, API error after, B9). Board keeps three permission modes; Chat keeps two. |
| `01 · Unified Top Bar` + `11 · Snackbar` (Notification center) | [`NotificationBell.tsx`](../../src/components/notifications/NotificationBell.tsx), [`NotificationPanel.tsx`](../../src/components/notifications/NotificationPanel.tsx), [`DashboardLayout.tsx`](../../src/client/DashboardLayout.tsx) | Implemented | Bell (`IconButton` + count `Badge`, `9+` above 9) in the top bar, non-modal right dock panel with a `<ul>` of items, `Mark all read`, empty and loading states | Toasts show only for live warning and critical events; Settings → Notifications (`NotificationSettings.tsx`) holds the category table, do-not-disturb and the Desktop column, which shows only in the desktop app (`osAvailable`). Frames now exist (58 added, Light and Dark, `Multiplexity Semantic` bound): on `01`, 44 frames named `01 Top Bar / NotificationBell / <State>` (no unread, 3, `9+`, panel open), `NotificationPanel / <State>` (empty, loading, error with Retry, list with unread, read and merged `×3` rows, all read, Load more, a closed row before and after) and `Snackbar / <State>` (all five tones, action, stack with `+2`), and `ConnectionBanner / <State>` (offline, session expired, backend down). On `14`, 14 frames named `14 Settings / Notifications / <State>` (Desktop default, Web without the Desktop column, DND active with the list off and the toast locked, saved, save error, loading, load error). **Gaps not drawn:** the bell tooltip, hover and focus rings, the `Retry` pressed state, the Select dropdown open, and a toast opened from a real notification. A closed row has no look of its own: the code removes a row once `doneAt` is set (`useNotifications.ts:132`), so the frame shows the list before and after. Menu icons are simple stand-ins, not the MCP icon set. `--ui-warning-soft`, `--ui-danger-soft` and `--ui-success-soft` have no variable, so those fills are literal hex. |

**Status words.** *Aligned*: the frame matches the code, and the Known Deviations column lists only design-side notes. *Implemented*: the code ships the feature and the frame shows it, but at least one named deviation remains. Where this README and `handoff-specs-0.3.0.md` disagreed (X4 Confluent header, X5 MCP banner), the handoff spec is authoritative, as PR #17 (`4943c3a`) implemented it.

**Frames added in the first sync** (all drawn from the strings in `main` at `423abd5`): `04` lockfile pill states, restart preview x3. `05` composer clears on send, embedded side chat top bar, workspace tab button states. `11` DB connection form x2, Query Guard states. `13` policy denied (403), empty Environment, pod exec denied. `15` Conversations Project tab x2, permission menu, offline `ConnectionBanner`, `ConfirmDialog` danger and default. `16` Board roles with Allow All on a CLI provider x2. Edited in place: `15` permission popover (two options, no Allow All) and z-order so the popovers show, `08` MCP runner copy and result badges, `12` Confluent banner, lag text and empty Schema Registry link, `04` lockfile and revision text.

**Pages 03 and 15 detail sync.** Frames are named `<page> / <Component> / <State>`, grouped under a bold section label in a grid, and use the `Multiplexity Semantic` variables bound to each frame's Light or Dark mode (tint fills use the token colour at low opacity; solid danger buttons use the `--ui-danger` hex). Copy comes from `main` at `894e847`.

### Permission modes (one table, X6)

| Surface | Options | Notes |
| :--- | :--- | :--- |
| Chat composer (`ChatComposer.tsx`) | `Read only`, `Confirm source sharing` | Maps to `read-only` and `ask`. No Allow All. A restored `allow-all` is coerced to `read-only` (B10). CLI requests that try to bypass the sandbox are rejected. |
| Board role (`BoardRolesModal.tsx`) | `Read-Only`, `Ask Approval`, `Allow All` | `Allow All` is valid for API providers. With a CLI provider it shows a warning, then the API rejects save and run (B9). |
| API (`read-only` / `ask` / `allow-all`) | same three values | One helper, `settings::reject_cli_allow_all`, covers Chat, Board run and Board role save. |

### Edge states by page (X7)

| Page | States drawn |
| :--- | :--- |
| `13` | Policy denied 403 with receipt id; empty or unscoped Environment; pod exec denied |
| `04` | Restart: preview ready, cluster changed (new preview), no cluster connected; lockfile pill: matched, version_mismatch, not_found, none |
| `11` | Read-only by default; writes enabled on a non-production Environment; stored read-only guard |
| `15` | Offline `ConnectionBanner`; `ConfirmDialog` danger and default |
| `08`, `12` | MCP executing, truncated, 428/400 re-probe hint; Confluent partial error and empty Schema Registry |
| Not drawn | Loading skeletons on pilot pages; error and retry on Investigate and Activity |

### How these files were edited

Both files were edited in FigCraft Desktop 0.19.0 through its loopback control channel (`--control`), then saved with the app's own save command. No script rewrote the archive. Saving normalised the file: the layer parent lists that `figcraft-cli info` reported as inconsistent (100 notes before) now report none, and the file is smaller. Renders: `figcraft-cli render <file> --page "<name>" -o out.png`.

---

## 3. Navigation Spine Guardrail

Per [`docs/product/local-first-roadmap.md`](https://github.com/diezy-labs/multiplexity/blob/3fd0f20d05315976346e63d2e613a92f89ef1b8a/docs/product/local-first-roadmap.md) & [`docs/product/plugin-and-toolbox-research.md`](https://github.com/diezy-labs/multiplexity/blob/3fd0f20d05315976346e63d2e613a92f89ef1b8a/docs/product/plugin-and-toolbox-research.md):
1. Do **NOT** add permanent vendor entries to the main left sidebar.
2. Core primary spine (`DashboardLayout.tsx`): `Terminal SSH`, `Investigate`, `Chat`, `Workspace`, `Library`, pinned enabled Library apps, `Activity`, `Settings`.
3. `Work Board` (`/board`), `Confluent` (`/confluent`), and `Code Review` (`/code-review`) remain cleanly gated through `Library` activation (`visibleApps`), and enterprise findings (Jira, Bitbucket/GHES, Bamboo, SonarQube, Checkmarx) surface contextually inside `Investigate`.

## Chat agent runtime pilot

The pilot follows **05 · Chat & Composer** and **15 · Chat Popovers & Project** in [the canonical FigCraft file](multiplexity-pages-complete.figcraft). The Chat and Codex App Server tabs use the existing message column and composer. Activity cards reuse the existing surface, border, muted text, warning, and brand tokens.

| Area | Implemented change |
| --- | --- |
| Context bar | The SSH selector labels the source host. The repo selector labels a connector. Neither changes the agent's working directory. The Codex App Server option shows **Local agent workspace** when enabled. |
| Permission | **Confirm source sharing** applies to selected logs and evidence. Chat CLI requests that try to bypass the sandbox are rejected. The Codex pilot uses a restricted read-only workspace with shell and patch tools disabled. If a native approval request arrives, the app declines it and shows the decision inline. |
| Transcript | Expandable plan, tool, change and diff events sit above the response when the runtime provides them. The Summary drawer counts stored activity. Old transcripts retain their existing generic run stages. |
| Provider settings | **Local agent runtimes** shows the Codex setup command, readiness checks, and managed install state. Antigravity ACP exposes a protocol readiness check. Its agent turns still use the existing Chat path. |

### Run the pilot

1. Use the desktop app. For a local web development instance, run `MULTIPLEXITY_LOCAL_AGENT_RUNTIME=1 npm run dev` on macOS or Linux. In PowerShell, run `$env:MULTIPLEXITY_LOCAL_AGENT_RUNTIME = '1'; npm run dev`. The flag enables local runtime operations on that backend. Leave it unset on a shared web deployment.
2. Under **Settings → AI Provider → Local agent runtimes**, use your installed Codex CLI or install the pinned managed release. On unsupported installation targets, install the official CLI and point Multiplexity to the executable. Complete the separate Codex sign-in using the command shown in Settings, then select **Check Codex** and configure or enable the Codex provider.
3. In Chat, open the **Codex App Server** tab. Its readiness indicator and workspace and permission labels appear before the first prompt. Subsequent turns in the same conversation resume a successful session for the same model and case. Regenerations run separately. A failed or interrupted turn invalidates its native resume pointer rather than replaying uncertain state. Multiplexity keeps the visible transcript.

Managed Codex downloads live under the app data directory by release version. The installer uses the asset size and SHA-256 digest pinned from [the OpenAI release](https://github.com/openai/codex/releases/tag/rust-v0.174.0), verifies the archive before extraction, and performs a handshake before activating the executable. A manually configured executable takes precedence. The Tauri bundle still contains no provider executables. On macOS, Tauri reuses the existing PNG brand mark for its window icon, while the NSIS icon remains the existing ICO. Session files from the pilot live in a separate per-user Codex home. Deleting a Multiplexity conversation removes its visible history and the app's resume reference. Runtime session files follow that Codex home's retention.

Protocol references: [Codex App Server](https://learn.chatgpt.com/docs/app-server), [Antigravity ACP](https://antigravity.google/docs/cli/acp/), and [ACP tool events](https://agentclientprotocol.com/protocol/v1/tool-calls).

## Agent Chat panel

Open **05 · Chat & Composer** in [Multiplexity Complete Pages](multiplexity-pages-complete.figcraft). Below the original Chat reference are four editable frames for the default Chat tab, Codex ready, Codex sign-in required, and an active Codex conversation at 1024 px. See the [design task](tasks-design.md#agent-chat-panel) and the [technical phases and acceptance criteria](../technical/agent-chat-panel.md).

## Chat workspace tabs

Find the **Show tabs** frames on **05 · Chat & Composer** in [Multiplexity Complete Pages](multiplexity-pages-complete.figcraft). They cover hidden, New tab, multiple tabs, full view, compact navigation, and the tool views. The Chat and Codex App Server runtime tabs stay in the Chat column. See the [design task](tasks-design.md#chat-workspace-tabs) and [technical audit and delivery plan](../technical/chat-workspace-tabs.md).

### Membuka Live Preview Show tabs

Setelah file `.figcraft` diperbarui di disk melalui Git atau CLI, tutup tab **multiplexity-pages-complete** yang sudah terbuka di FigCraft dan buka ulang file dari folder repo `multiplexity`. Pada FigCraft Desktop 0.19.0, tab yang sudah terbuka masih menampilkan dokumen yang sebelumnya dimuat. Jika masih ada edit lokal di tab itu, simpan salinan edit tersebut terlebih dahulu.

1. Pilih **05 · Chat & Composer → Prototype**.
2. Di **Flow starting points**, pilih ikon **Preview this flow** di samping **Show tabs — Desktop** atau **Show tabs — Compact**. Gunakan **Present this flow** untuk tampilan berukuran penuh.
3. Untuk Desktop, klik **Show tabs → Changes → New tab → Sources**. Coba berpindah tab, **Expand**, **Back to split**, **Hide tabs**, dan **Show tabs** lagi. Klik **×** pada Sources untuk kembali ke Changes.
4. Untuk Compact, klik **Show tabs → All 3 tabs**, lalu **Back to Chat**.

Preview mengikuti edit pada dokumen yang sedang terbuka di editor. Flow berisi simulasi klik antarlayar. Status dan alat produksi tetap mengikuti [fase BE/FE](../technical/chat-workspace-tabs.md#3-delivery-phases-and-gates). [Dokumentasi Prototype FigCraft 0.19.0](https://github.com/storytold/figcraft/blob/v0.19.0/docs/mcp.md)

Untuk mencoba implementasi di aplikasi lokal, buka **Chat → Show tabs → New tab**. **Changes** memakai proyek Git lokal yang terpasang pada percakapan. **Side chat** memakai transkrip sendiri. **Terminal SSH** meminta pemilihan host dan **Connect**. Preview FigCraft tetap memakai data contoh.
