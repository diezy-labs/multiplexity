# Design Architecture, Figcraft Parity & Edge-State Audit — Multiplexity (`0.3.0`)

> **Owner Role:** UI/UX Designer & Design System Lead  
> **Handoff & A11y Audit Spec:** [`docs/design/handoff-specs-0.3.0.md`](handoff-specs-0.3.0.md)  
> **Design Artifacts Audited:**  
> - [`docs/design/multiplexity-pages-complete.figcraft`](multiplexity-pages-complete.figcraft) (`16` pages — updated for `DES-TECH-01..04`)  
> - [`docs/design/multiplexity-uiux-redesign.figcraft`](multiplexity-uiux-redesign.figcraft) (`13` pages)  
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

- **Surface & Text Tokens:** `--ui-canvas` (`#faf9f5`), `--ui-surface` (`#ffffff`), `--ui-surface-elevated` (`#f5f4ed`), `--ui-surface-subtle` (`#f0eee6`), `--ui-text` (`#141413`), `--ui-text-secondary` (`#3d3d3a`), `--ui-text-muted` (`#73726c`).
- **Interactive & Feedback Tokens:** `--ui-brand` (`#c6613f`), `--ui-brand-fg`, `--ui-accent-soft`, `--ui-ring`, `--ui-success` / `--ui-success-soft`, `--ui-warning` / `--ui-warning-soft`, `--ui-danger` / `--ui-danger-soft`.
- **Layout Discipline:** Single-level scroll inside `SecondarySidebar`, `overflow-x: hidden` inside `.composer-popup` (`max-height: min(410px, 58vh)`), reduced-motion fallbacks (`@media (prefers-reduced-motion: reduce)`), zero duplicated selectors inside popovers.

---

## 2. Figcraft-to-Codebase Screen Parity Matrix

### A. `multiplexity-pages-complete.figcraft` (16 Canonical Pages)

| Figcraft Page | Target Route / File | Code Parity Status | Concrete Gap / Design Action |
| :--- | :--- | :--- | :--- |
| `01 · Tokens & Unified Top Bar` | [`globals.css`](../../src/styles/globals.css), [`DashboardLayout.tsx`](../../src/client/DashboardLayout.tsx) | Aligned | Audit contrast ratios across light/dark semantic warning/muted tokens (`DES-TECH-04`) |
| `02 · Login (/login)` | [`src/pages/Login.tsx`](../../src/pages/Login.tsx) | Aligned | Add/verify `375px` mobile & high-contrast focus visibility (`QA-TECH-02`) |
| `03 · Terminal SSH (Main)` | [`src/pages/VirtualMachines.tsx`](../../src/pages/VirtualMachines.tsx) | Aligned | SSH key / passphrase toggle present; verify mobile terminal drawer & keyboard focus (`DES-TECH-04`) |
| `04 · Investigate` | [`src/pages/Investigate.tsx`](../../src/pages/Investigate.tsx) | Implemented | Structured Checkmarx, Jira, and SCM evidence cards are available. Verify the enterprise trace in the pilot. |
| `05 · Chat & Composer` + `15 · Chat Popovers & Project` | [`ChatWorkspace.tsx`](../../src/components/ChatWorkspace.tsx), [`ChatComposer.tsx`](../../src/components/ChatComposer.tsx), [`ChatProjectModal.tsx`](../../src/components/ChatProjectModal.tsx) | Aligned | `Configure AI Provider` direct link fixed (`cc3032d`); verify popover focus return |
| `06 · Workspace & Artifacts` | [`src/pages/Workspace.tsx`](../../src/pages/Workspace.tsx) | Aligned | `Changes` / `Artifacts` / `Toolbox` tabs implemented |
| `07..09 · Library Directory, Detail, Skills` | [`src/pages/Library.tsx`](../../src/pages/Library.tsx) | Implemented | MCP discovery and the confirmation modal are available. Execution requires read-only tool metadata and a trusted read-only server. |
| `10 · Activity` | [`src/pages/Activity.tsx`](../../src/pages/Activity.tsx) | Aligned | Status (`success`/`denied`/`timeout`/`unknown`), environment badges, zero auto-retry button |
| `11 · Databases` | [`src/pages/Databases.tsx`](../../src/pages/Databases.tsx) | Implemented | PostgreSQL schema selection and read-only status are available. Verify against a non-public staging schema. |
| `12 · Konga & Confluent` | [`Konga.tsx`](../../src/pages/Konga.tsx), [`Confluent.tsx`](../../src/pages/Confluent.tsx) | Implemented | Confluent shows topics, lag, and schemas, and can save snapshots to a case. Unavailable lag remains visible as a partial result. |
| `13 · OpenShift & Code Review` | [`Openshift.tsx`](../../src/pages/Openshift.tsx), [`CodeReview.tsx`](../../src/pages/CodeReview.tsx) | Aligned | Events tab & OpsPreviewDialog live; verify CodeReview <-> Investigate bidirectional link (`DES-TECH-02`) |
| `14 · Settings (Side Menu)` | [`src/pages/Settings.tsx`](../../src/pages/Settings.tsx), [`IntegrationsSettings.tsx`](../../src/components/IntegrationsSettings.tsx) | Implemented | Connector setup includes Checkmarx edition and Confluent Cloud/Platform and Schema Registry fields. |
| `16 · Work Board & Modals` | [`Board.tsx`](../../src/pages/Board.tsx), [`BoardRolesModal.tsx`](../../src/components/BoardRolesModal.tsx), [`BoardSettingsModals.tsx`](../../src/components/BoardSettingsModals.tsx) | Aligned | Verify board horizontal overflow ergonomics on `768px` tablet & diff preview contrast (`DES-TECH-04`) |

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
