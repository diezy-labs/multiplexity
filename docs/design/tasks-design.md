# Design Team Tasks — UI/UX & Design System (`0.3.0`)

> **Folder Role:** Design (`UI/UX`)  
> **Reference Specs:** [`docs/design/README.md`](README.md), [`docs/design/handoff-specs-0.3.0.md`](handoff-specs-0.3.0.md), [`docs/technical/frd.md`](../technical/frd.md), [`docs/technical/api-contract.md`](../technical/api-contract.md)  
> **Component Kit Constraint:** Reuse [`Dialog.tsx`](../../src/components/Dialog.tsx), [`OpsPreviewDialog.tsx`](../../src/components/OpsPreviewDialog.tsx), [`Select.tsx`](../../src/components/Select.tsx), [`SecondarySidebar.tsx`](../../src/components/ui/SecondarySidebar.tsx), and tokens in [`globals.css`](../../src/styles/globals.css).

---

### [x] `DES-TECH-01` `[P1]`: Spec & Wireframe **MCP Read-Only Tool Runner & HITL Confirmation Modal** (`#24`)
- **Owner Role:** Design (`UI/UX`)
- **Unblocks:** `FE-TECH-01`, `QA-TECH-03`
- **Goal:** Provide a safe, self-explanatory UI flow in `Library -> MCP` (or `Settings -> Integrations`) to run `tools/call` on discovered MCP tools with mandatory human-in-the-loop (HITL) parameter inspection and redacted output rendering.
- **Technical Scope & Components:**
  1. Tool list row action **"Run Tool (Read-Only)"** inside `Library.tsx` (`app.id === 'mcp'`) showing each tool's JSON Schema parameters.
  2. **HITL Confirmation Dialog (`Dialog.tsx`):**
     - Header badge: `Read-Only MCP Call` + Server Label + Origin URL.
     - Read-only argument preview (JSON formatted) + edit fields derived from `inputSchema`.
     - Explicit guardrail note: *"The server declares this tool read-only. Confirm that you trust the server and its credentials grant only read access. Text output is capped at 24k characters and redacted."*
     - Disabled submit if server is disabled or tool was not probed.
  3. **Result / Edge States:** Redacted output viewer (`MarkdownOutput` / monospace block with copy + "Save to Evidence Case" button), HTTP timeout/error alert, `428 Precondition Required` recovery, and loading spinner.
- **Deliverable:** Frame in `multiplexity-pages-complete.figcraft` (`08 · Library App Detail`) + edge-state table in spec.
- **Spec match (T3):** the code deviated from this spec in D1-D4 and D7 (banner sentence, titles, identity rows, `aria-busy`). PR #17 (`4943c3a`) closes them and the frame now carries the spec copy.
- **Acceptance Criteria (Given / When / Then):**
  - **Given** a designer hands off the MCP runner spec to FE, **When** reviewed against MCP `2025-11-25` consent rules, **Then** every invocation displays server identity, tool name, exact JSON arguments, and read-only boundary notice before confirmation is clickable.

---

### [x] `DES-TECH-02` `[P1]`: Spec **Checkmarx (SAST/SCA) Lockfile Match & Unified Jira/Bitbucket/GHES Cards** in `Investigate` (`#21`, `#22`)
- **Owner Role:** Design (`UI/UX`)
- **Unblocks:** `FE-TECH-03`, `FE-TECH-04`
- **Goal:** Present Checkmarx findings (`cxone` / `cxsast` / `sca`), lockfile dependency mismatches, SARIF duplicate badges, and Jira/Bitbucket/GHES context cleanly inside `Investigate.tsx` without adding new sidebar items.
- **Technical Scope & Components:**
  1. **`Settings -> Integrations` Form Fields (`IntegrationsSettings.tsx`):**
     - For `checkmarx`: add `Edition` select (`Checkmarx One`, `CxSAST Self-Managed`, `SCA Standalone`), `Auth Mode` (`Bearer / PAT` vs `OAuth Client`), and optional `Project ID`.
  2. **`Investigate.tsx` Evidence Cards:**
     - **SCA Lockfile Badge Matrix:** Ecosystem (`npm`, `cargo`, `maven`), Package + Installed Version vs Fixed Version, and Lockfile Match state, one enum end to end (`matched`, `version_mismatch`, `not_found`, none) with icon and full label (`Matched (<path>)`, `Version mismatch (<path>)`, `Not in lockfile (<path>)`, `No Local Repo Linked`). Frame: `04 · Investigate` › `Investigate · Lockfile pill states + revision badge`. The mismatch state rendered as `No Repo` before PR #19 (`423abd5`, C1/D10/D11); it is fixed there (T2).
     - **Cross-Source Dedup Tag:** `Matched SARIF Finding` pill linking provenance when Checkmarx API finding matches an imported SARIF item.
     - **Jira Issue Read & Bitbucket/GHES Summary Card:** Read-only issue summary/status/assignee pill + linked PR & branch mismatch warning when checkout revision differs from scan/PR commit.
- **Acceptance Criteria (Given / When / Then):**
  - **Given** an Evidence Case contains both SARIF and Checkmarx SCA items, **When** rendered per spec, **Then** severity, fixed version, local lockfile match state, and duplicate provenance badge remain scannable at `1440px` and `768px` with zero horizontal overflow.

---

### [x] `DES-TECH-03` `[P1]`: Redesign **`Confluent.tsx`** for Consumer Lag, Schema Registry & Save-to-Case (`#23`)
- **Owner Role:** Design (`UI/UX`)
- **Unblocks:** `FE-TECH-02`
- **Goal:** Evolve [`src/pages/Confluent.tsx`](../../src/pages/Confluent.tsx) from a flat topic list into an incident-triage metadata view covering Topics, Consumer Group Lag Summary, and Schema Registry Subjects/Versions—explicitly showing zero message payload access.
- **Technical Scope & Components:**
  1. **`Settings -> Integrations` (`confluent` kind):** Cluster mode (`Confluent Cloud` vs `Self-Managed Platform`), optional `Cluster ID`, `Schema Registry URL`, and `Control Center URL` (for safe external open).
  2. **`Confluent.tsx` Tabbed / Sectioned View (`Topics` | `Consumer Lag` | `Schema Registry`):**
     - Partition count badges, lag severity with an icon-and-text prefix (`0 lag` neutral, `! n lag` warning, `!! n lag` danger; WCAG 1.4.1), latest schema version + compatibility mode.
     - Top guardrail banner: *"Metadata Only — message payloads are never consumed."*
     - Action button **"Save Snapshot to Evidence Case"** (`case` picker -> `POST /api/cases/{id}/evidence`).
     - Empty/Partial states: Schema Registry URL omitted (`Configure Schema Registry in Settings`), lag endpoint unavailable (`403`/`501` partial warning without breaking Topics view).
- **Spec match (T3):** the code deviated in D5-D9 (lag text prefix, group state tones, `role="status"` partial banners, Schema Registry link, header note with mode and `Read-Only` badges). PR #17 (`4943c3a`) closes them, and `handoff-specs-0.3.0.md` 3.B is authoritative over the old README row (X4).
- **Acceptance Criteria (Given / When / Then):**
  - **Given** a Confluent connector has Topics accessible but Schema Registry returns `403`, **When** displayed using the redesigned layout, **Then** Topics render normally while Schema Registry displays an inline scoped partial-status notice.

---

### [x] `DES-TECH-04` `[P2]`: **PostgreSQL Schema Picker, `PrettifyModal` Dialog Standardization & WCAG 2.2 AA Contrast Audit**
- **Owner Role:** Design (`UI/UX`)
- **Unblocks:** `FE-TECH-05`, `QA-TECH-02`
- **Goal:** Close minor UI/A11y discrepancies discovered during QA audit (`docs/qa-audit-report.md` & `multiplexity-uiux-redesign.figcraft`).
- **Technical Scope & Components:**
  1. **Databases Schema Selector ([`Databases.tsx`](../../src/pages/Databases.tsx)):** Compact schema filter/group label in the DB tree sidebar (`public`, `orders`, `billing`, etc.) keeping single-axis scroll without nested horizontal scrollbars.
  2. **Modal Unification ([`PrettifyModal.tsx`](../../src/components/PrettifyModal.tsx)):** Align custom `fixed inset-0` overlay with native [`Dialog.tsx`](../../src/components/Dialog.tsx) (`<dialog>`, Escape dismiss, focus restoration, ARIA `labelledby`).
  3. **WCAG 2.2 AA Token Check ([`globals.css`](../../src/styles/globals.css)):** Verify `>= 4.5:1` contrast for `--ui-text-muted` (was `#73726c`, now `#5f5e59` in `globals.css` since `10555d1`; T4) and `--ui-warning-fg` in both Light & Dark themes, plus `>= 24x24 CSS px` target spacing (WCAG 2.2 `2.5.8 Target Size Minimum`) on compact icon buttons (`icon-action`, `chat-msg-icon-btn`).
  4. **Work Board Responsive Check ([`Board.tsx`](../../src/pages/Board.tsx)):** Confirm `768px` tablet Kanban column scroll container doesn't clip card action buttons or dropdown popovers.
- **Acceptance Criteria (Given / When / Then):**
  - **Given** updated tokens & dialog specs are applied, **When** scanned by `axe-core` driven through `playwright-core` (`tests/rust/a11y-smoke.cjs`, `QA-TECH-02`; the repo does not use `@axe-core/playwright`), **Then** `0` contrast or target-size critical/serious violations occur across `375px`, `768px`, and `1440px` viewports.

---

## Agent Chat panel

### [X] `DES-TECH-05` `[P1]` — Design the Chat and Codex App Server tabs

- **Owner Role** — Design (UI/UX).
- **Target Page** — **05 · Chat & Composer** in [Multiplexity Complete Pages](multiplexity-pages-complete.figcraft).
- **Technical Scope & Components** — Four editable frames beneath the original Chat reference. Use the existing palette and shell components. Show the workspace, read-only scope, and readiness before the first prompt.
- **Acceptance Criteria (Given / When / Then)** — **Given** the canonical file in FigCraft, **When** the designer selects page 05, **Then** the Layers panel lists Chat default, Codex ready, sign-in required, and active at 1024 px.
- **DoD** — FigCraft CLI renders the updated page. The [technical phases and verification](../technical/agent-chat-panel.md) link to the canonical file.
- **Evidence** — `e9a374c` and `6b33ae9`. Four editable Agent Chat frames on page 05. [FigCraft and browser verification](../technical/agent-chat-panel.md#verification)

---

## Chat workspace tabs

### [X] `DES-TECH-06` `[P1]` — Design Show tabs for Chat

- **Owner Role** — Design (UI/UX).
- **Unblocks** — `FE-TECH-07` and `FE-TECH-08`.
- **Target Page** — **05 · Chat & Composer** in [Multiplexity Complete Pages](multiplexity-pages-complete.figcraft).
- **Technical Scope & Components** — Model Show/Hide, New tab, selecting and closing tabs, full view, compact overflow, and Sources, Changes, Side chat, Terminal SSH, and Artifact preview. Reuse Multiplexity color and component tokens.
- **Acceptance Criteria (Given / When / Then)** — **Given** the canonical file, **When** a reviewer opens page 05 and views the lower frames, **Then** they can trace hidden → launcher → multiple tabs → full view → compact and see each planned tool.
- **DoD** — Ten editable design frames rendered and checked. Two clickable FigCraft flows were opened and exercised in Desktop 0.19.0. See [Live Preview instructions](README.md#membuka-live-preview-show-tabs) and [scope, evidence and delivery gates](../technical/chat-workspace-tabs.md).
- **Evidence** — `738b799` and `c55e266`. The canonical archive contains 16 pages and both Show tabs flows on page 05. [Prototype verification](../technical/chat-workspace-tabs.md#5-audit-verification)

---

## Design sync with merged PRs #17, #18 and #19

### [x] `DES-TECH-07` `[P1]` — Sync both FigCraft files and design docs with `main` at `423abd5`

- **Owner Role** — Design (UI/UX).
- **Target Pages** — `04`, `05`, `08`, `11`, `12`, `13`, `15`, `16` in [Multiplexity Complete Pages](multiplexity-pages-complete.figcraft); `04 Activity & Konga` in [the redesign file](multiplexity-uiux-redesign.figcraft).
- **Technical Scope & Components** — Add or update frames for the composer clear on send, the embedded side chat top bar, workspace tab quiet buttons, the Conversations Project tab, the permission menu (D13), `ConfirmDialog` danger tone, the offline `ConnectionBanner` (D14), ops policy-denied and empty-environment states (B12, X7), the restart preview with cluster, lockfile pill states (C1, D10, D11), DB read-only default (B7), Board allow-all rejected for CLI (B9), and the MCP runner and Confluent copy from PR #17. Rename the `orders-prod` sample (X8).
- **Acceptance Criteria (Given / When / Then)** — **Given** the two files, **When** a reviewer opens the listed pages, **Then** each frame matches the strings in the merged code and the README matrix names its known deviations.
- **DoD** — `figcraft-cli render` of each changed page opens without errors. See the README parity matrix for the page and frame counts.
