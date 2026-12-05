# Design Architecture, Figcraft Parity & Edge-State Audit — Multiplexity (`0.3.0`)

> **Owner Role:** UI/UX Designer & Design System Lead  
> **Handoff & A11y Audit Spec:** [`docs/design/handoff-specs-0.3.0.md`](handoff-specs-0.3.0.md)  
> **Design Artifacts Audited:**  
> - [`docs/design/multiplexity-pages-complete.figcraft`](multiplexity-pages-complete.figcraft) (`16` pages — updated for `DES-TECH-01..04`)  
> - [`docs/design/multiplexity-uiux-redesign.figcraft`](multiplexity-uiux-redesign.figcraft) (`13` pages)  
> **Codebase Tokens & Primitives:** [`src/styles/globals.css`](../../src/styles/globals.css), [`src/components/ui/`](../../src/components/ui/index.ts), [`src/client/DashboardLayout.tsx`](../../src/client/DashboardLayout.tsx)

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
