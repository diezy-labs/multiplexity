# UI/UX Design Handoff & Accessibility Audit Specification — Multiplexity (`0.3.0`)

> **Owner Role:** UI/UX Designer & Design System Lead  
> **Scope:** `DES-TECH-01`, `DES-TECH-02`, `DES-TECH-03`, `DES-TECH-04`  
> **Status of this document:** a changelog of the `0.3.0` design handoff. Items marked **Fixed in `<sha>`** are already in `main`; sections 1.A-1.C and 3.B are implemented by PR #17 (`4943c3a`) and are the single source of truth where `README.md` once differed (X4, X5).  
> **Updated Design Artifact:** [`docs/design/multiplexity-pages-complete.figcraft`](multiplexity-pages-complete.figcraft)  
> **Contract References:** [`docs/technical/api-contract.md`](../technical/api-contract.md), [`docs/technical/frd.md`](../technical/frd.md), [`docs/technical/tasks-frontend.md`](../technical/tasks-frontend.md)

---

## 1. `DES-TECH-01` — MCP Read-Only Tool Runner & HITL Confirmation Modal (`FE-TECH-01`)

- **Figcraft Frame:** `08 · Library App Detail` (`McpRunner_Section` in `multiplexity-pages-complete.figcraft`)
- **Target Components:** [`src/pages/Library.tsx`](../../src/pages/Library.tsx), new `src/components/McpToolRunnerModal.tsx` reusing [`Dialog.tsx`](../../src/components/Dialog.tsx), [`MarkdownOutput.tsx`](../../src/components/MarkdownOutput.tsx), `Badge`, `Button`, `Card`.

### A. User Flow & Interaction Contract
1. **Entry (`Library.tsx` where `app.id === 'mcp'`):**
   - Each server card in `Discovered MCP Server Tools` renders its probed tools (`srv.tools[]`).
   - Each tool row shows: `tool.name` (`font-mono font-semibold`), `tool.description`, compact parameter summary derived from `tool.inputSchema?.properties` (highlighting `required` fields with `*`), and primary row button **`Inspect / Run Tool`**.
   - **Disabled Guard:** If `srv.enabled === false` or `srv.tools.length === 0` (unprobed), disable the run trigger with an accessible tooltip/helper explaining `"Probe MCP server or enable it before running tools."`
2. **HITL Confirmation Modal (`McpToolRunnerModal.tsx` on `<Dialog>`):**
   - **Header:** `Run MCP Tool (Read-Only)` (`h1` via `Dialog.tsx` `aria-labelledby`) + `Badge` (`tone="accent"`): `Read-Only MCP Call`.
   - **Identity Strip (`Card tone="elevated"`):**
     - `Server`: `srv.label`
     - `Origin`: `srv.target` (`font-mono`) + `srv.transport` (`http`)
     - `Tool`: `tool.name` (`font-mono`)
   - **Mandatory Guardrail Banner (`role="note"` using `--ui-warning-soft` / `--ui-warning-fg` + `warning` icon):**
     - *"The server declares this tool read-only. Confirm that you trust the server and its credentials grant only read access. Text output is capped at 24k characters and redacted."*
   - **Parameter Input & Read-Only JSON Preview:**
     - Render typed inputs for top-level `inputSchema.properties` (text/number/boolean/enum) with inline validation on blur/submit for `required` keys; fallback/toggle to raw JSON editor when schema is complex/nested.
     - Always display a **Read-Only Formatted JSON Argument Preview** (`<pre className="ui-card ... font-mono">`) synced live from the inputs so the human reviewer sees the exact `arguments` object sent to `POST /api/mcp/{id}/call`.
   - **Action Footer:**
     - `Cancel` (`Button variant="secondary"`): closes dialog (`0` network calls).
     - `Confirm & Execute (Read-Only)` (`Button variant="primary"`): sends `POST /api/mcp/{id}/call` with `{ tool: tool.name, arguments: parsedArgs, confirmed: true }`. Disabled while `busy` or when JSON/required validation fails.

### B. Edge-State Matrix (`McpToolRunnerModal`)

| State | Visual & Behavioral Spec |
| :--- | :--- |
| **Idle / Ready** | Inputs editable, JSON preview live, `Confirm & Execute (Read-Only)` enabled once required fields pass client validation. |
| **Executing (`busy`)** | `Confirm & Execute` shows `"Executing…"` + disabled state; `Cancel` disabled or aborts safely; `aria-busy="true"` on result region. |
| **Success (`isError: false`)** | Displays `Badge tone="success"` (`Completed · Read-Only`), redacted `output` in `MarkdownOutput` or monospace block (`max-h-72 overflow-auto`), **`Copy Output`** button, and **`Save to Evidence Case`** selector + action (`POST /api/cases/{caseId}/evidence` with `sourceType: "note"`, redacted `content`, and `metadata: { mcpServer, tool }`). |
| **Truncated (`truncated: true`)** | Displays `Badge tone="warning" iconName="warning"` (`Output truncated at 24k chars`) alongside the output viewer. |
| **Tool-Level Error (`200 OK` + `isError: true`)** | Renders `role="alert"` danger banner (`--ui-danger-soft` / `--ui-danger-fg`) showing scrubbed `output` without closing modal so user can adjust arguments. |
| **`428 Precondition Required` / `400 Bad Request` / `15s` Timeout** | Preserves user-entered arguments; displays `role="alert"` error message (`data.error`) plus contextual recovery hint (e.g., `"Re-probe server tools in Integrations if the tool list changed."`). |

### C. Accessibility & Keyboard Notes
- Must use [`Dialog.tsx`](../../src/components/Dialog.tsx) (`<dialog>`, `showModal()`, Escape dismiss, focus trap & return focus to the triggering `Inspect / Run Tool` button).
- Announce async completion/error inside a `role="status"` / `role="alert"` live region inside the modal body.

---

## 2. `DES-TECH-02` — Checkmarx (SAST/SCA) Lockfile Match & Unified Jira / Bitbucket / GHES Cards (`FE-TECH-03`, `FE-TECH-04`)

- **Figcraft Frames:** `04 · Investigate` (`InvIntake_Bar`, `InvEv_CxCard`, `InvEv_JiraPrCard`) & `14 · Settings (Side Menu)` (`St_Delta_Card`)
- **Target Files:** [`src/components/IntegrationsSettings.tsx`](../../src/components/IntegrationsSettings.tsx), [`src/pages/Investigate.tsx`](../../src/pages/Investigate.tsx), [`src/pages/CodeReview.tsx`](../../src/pages/CodeReview.tsx).

### A. `IntegrationsSettings.tsx` (`kind === 'checkmarx'`) Form Spec
- When `kind === 'checkmarx'`, render:
  1. **Edition** (`<Select>`): `Checkmarx One (cxone)` | `CxSAST Self-Managed (cxsast)` | `SCA Standalone (sca)` -> serialized to `configJson.edition`.
  2. **Auth Flow** (`<Select>`): `Bearer / PAT` (`bearer`) | `OAuth Client` (`oauth_client`) -> serialized to `configJson.authFlow`.
  3. **IAM Token URL** (shown when `authFlow === 'oauth_client'`, placeholder `https://sng.iam.checkmarx.net/auth/realms/<tenant>/protocol/openid-connect/token`) -> `configJson.iamTokenUrl`.
  4. **Project ID (Optional)** (`<input className="ui-field font-mono">`) -> `configJson.projectId`.

### B. `Investigate.tsx` Evidence Intake & Structured Cards
1. **Unified Case Intake Bar (`InvIntake_Bar`):**
   - Existing `fetchCiRun` bar supports `bamboo`, `sonarqube`, `bitbucket`, `ghes`, `checkmarx`.
   - Add sibling **Read-Only Jira Lookup** control (`Import Jira Issue / JQL` calling `POST /api/connectors/{id}/jira/search` with `{ issueKey }` or `{ jql }`), only visible when at least one enabled `jira` connector exists.
   - Layout wraps cleanly (`flex-wrap gap-2`) so `768px` and `375px` viewports never overflow horizontally.
2. **Checkmarx SAST / SCA Evidence Card (`InvEv_CxCard`):**
   - Parse `item.metadata_json` when `metadata.kind === 'checkmarx'`.
   - **Header Row (`flex-wrap`):**
     - Title: `[checkmarx · {edition}]` + `runKey` + optional `commitSha` (`font-mono`)
     - Summary severity chips (`critical`, `high`, `medium`, `low`) using non-color labels (`CRIT 0`, `HIGH 2`, `MED 5`) + `<Badge tone="danger|warning|neutral">`.
   - **Findings Table / Stacked Rows (Responsive `>= 768px` row, `< 768px` stacked card):**
     - **Rule / CVE + Severity:** e.g. `CVE-2021-23337` + `<Badge tone="danger" iconName="warning">HIGH</Badge>`
     - **SCA Upgrade Pair:** `{ecosystem}` pill (`npm`, `cargo`, `maven`) + `{packageName}` `{installedVersion} -> {fixedVersion}` (`font-mono`)
     - **Lockfile Match Pill (WCAG 1.4.1 icon + label):**
       - `matched` -> `<Badge tone="success" iconName="check-circle">Matched in {lockfilePath}</Badge>`
       - `mismatch` -> `<Badge tone="warning" iconName="warning">Mismatch ({lockfilePath || 'version differs'})</Badge>`
       - `no_repo` -> `<Badge tone="neutral">No Local Repo Linked</Badge>`
     - **Cross-Source SARIF Dedup Pill:** When `finding.sarifMatchItemId` is non-null (or `duplicatesSkipped > 0` on card), render `<Badge tone="accent">Matched SARIF Finding</Badge>` linking/scrolling to the matched evidence item ID (`scrollIntoView`).
   - **Action CTA:** **`Send Finding to Workspace / AI Fix`** (`Button size="sm"`) — selects the evidence item in `selectedIds`, prefills `aiPrompt` with the CVE/package upgrade target, and scrolls to `AI Analysis` (or opens `AI Send Preview`).
3. **Jira Issue Read & Bitbucket/GHES PR Card (`InvEv_JiraPrCard`):**
   - **Jira Issue Card (`source_type === 'jira'` or normalized `{ key, summary, status, assignee, priority, updatedAt, url }`):**
     - Shows `key` (`font-mono`), `summary`, `Badge` for `status`, `assignee`, `priority`, and safe external link via `openExternalUrl(url)`.
   - **Bitbucket / GHES PR Card (`metadata` `{ prNumber, title, state, sourceBranch, targetBranch, commitSha, author, url }`):**
     - Shows `PR #{prNumber} · {title}`, `{sourceBranch} -> {targetBranch}`, `commitSha` (`font-mono`), and `<Link className="ui-button ui-button-sm" to="/code-review">Open in Code Review →</Link>` (SPA `<Link>`, never raw `<a>`).
     - **Revision Mismatch Guard:** If `selectedCase.revision` and PR/scan `commitSha` are both present and do not share a prefix match, display a non-blocking `<Badge tone="warning" iconName="warning">Revision mismatch (PR {commitSha.slice(0,7)} ≠ Case {selectedCase.revision.slice(0,7)})</Badge>`.

### C. Responsive & Overflow Constraints
- All cards inside `Investigate.tsx` must set `min-w-0` on grid/flex children, `break-words` / `truncate` on long package names or URLs, and wrap badge groups (`flex-wrap gap-1.5`) so `1440px`, `768px`, and `375px` viewports produce `0px` horizontal page overflow.

---

## 3. `DES-TECH-03` — `Confluent.tsx` Metadata Redesign & `IntegrationsSettings` (`FE-TECH-02`)

- **Figcraft Frames:** `12 · Konga & Confluent` (`CfBox` / `CfGuardBanner` / `CfTab_0..2` / `CfLagRow_*` / `CfSchRow_*`) & `14 · Settings (Side Menu)` (`St_Delta_Card`)
- **Target Files:** [`src/pages/Confluent.tsx`](../../src/pages/Confluent.tsx), [`src/components/IntegrationsSettings.tsx`](../../src/components/IntegrationsSettings.tsx).

### A. `IntegrationsSettings.tsx` (`kind === 'confluent'`) Form Spec
- Add structured fields persisted in `configJson` + `authType`:
  1. **Cluster Mode** (`<Select>`): `Confluent Cloud` (`cloud`) | `Self-Managed Platform` (`platform`)
  2. **Auth Type** (`<Select>`): `Basic (API Key:Secret)` (`basic`) | `Bearer Token` (`bearer`)
  3. **Cluster ID (Optional)** (`<input className="ui-field font-mono" placeholder="lkc-12345">`)
  4. **Schema Registry URL (Optional)** (`<input className="ui-field font-mono" placeholder="https://psrc-xxxx.region.aws.confluent.cloud">`)
  5. **Control Center / Console URL (Optional)** (`<input className="ui-field font-mono" placeholder="https://confluent.cloud/environments/...">`)

### B. `Confluent.tsx` Layout & Tab Architecture
1. **Top Guardrail Banner (`role="note"`):**
   - *"Metadata Only — message payloads are never consumed."* Paired with cluster mode badge (`Confluent Cloud` / `Platform`) and `Read-Only` badge.
2. **Cluster Toolbar (`flex-wrap items-center justify-between gap-2`):**
   - Cluster `<Select>` (`aria-label="Select Confluent cluster"`)
   - **`Load Metadata`** (`Button` with `reload` icon)
   - **`Save Snapshot to Case`** (`Button variant="primary"`, opens compact inline Case Picker or `<Dialog>` posting redacted metadata snapshot to `POST /api/cases/{id}/evidence`)
   - **`Open Console ↗`** (`Button variant="secondary"` calling `openExternalUrl(consoleUrl)`, rendered only when `consoleUrl` is configured).
3. **Unified `<PanelTabs />` (`Topics` | `Consumer Groups & Lag` | `Schema Registry`):**
   - Follow `01 · Tokens` `<PanelTabs />` rules: `8px` uniform border-radius (`var(--ui-radius-sm)`), zero bottom underlines, count badges in tab labels (`Topics (N)`, `Consumer Groups & Lag (N)`, `Schema Registry (N)`).
   - **Tab 1 — `Topics`:** Topic `name` (`font-mono`) + partition count `<Badge tone="neutral">{partitionsCount} partitions</Badge>`.
   - **Tab 2 — `Consumer Groups & Lag`:** Columns/rows for `groupId` (`font-mono`), `state` (`STABLE` -> `success`, `EMPTY`/`DEAD` -> `neutral`, `REBALANCING` -> `warning`), `totalLag`, and `maxLag`. Lag severity uses **icon + text + token** (WCAG 1.4.1):
     - `lag === 0` -> `neutral` (`0 lag`)
     - `1 <= lag < 1000` -> `warning` (`! {lag} lag`)
     - `lag >= 1000` -> `danger` (`!! {lag} lag`)
   - **Tab 3 — `Schema Registry`:** Columns/rows for `subject` (`font-mono`), `latestVersion` (`v{n}`), `schemaType` (`AVRO` / `JSON` / `PROTOBUF`), and `compatibility` (`BACKWARD` / `FULL` / `NONE`).
4. **Scoped `partialErrors` & Empty States:**
   - Never hide available tabs when a single upstream section fails: if `partialErrors.schemas` or `partialErrors.consumerGroups` is non-null, render an inline `role="status"` warning banner **inside that tab** (`bg-[var(--ui-warning-soft)] text-[var(--ui-warning-fg)]`) while keeping `Topics` fully interactive.
   - If `schemaRegistryUrl` is omitted, show `<EmptyState>` inside Schema Registry tab with `<Link to="/settings?section=integrations">Configure Schema Registry in Settings</Link>`.

---

## 4. `DES-TECH-04` — PostgreSQL Schema Picker, `PrettifyModal` Standardization & WCAG 2.2 AA Audit (`FE-TECH-05`, `QA-TECH-02`)

- **Figcraft Frames:** `01 · Tokens & Unified Top Bar` (`A11yAudit_Panel`) & `11 · Databases` (`DbSchemaFilter_Box`, `DbSchemaGrp_*`)
- **Target Files:** [`src/styles/globals.css`](../../src/styles/globals.css), [`src/components/PrettifyModal.tsx`](../../src/components/PrettifyModal.tsx), [`src/pages/Databases.tsx`](../../src/pages/Databases.tsx), [`src/components/db/DatabaseTreeView.tsx`](../../src/components/db/DatabaseTreeView.tsx), [`src/pages/Board.tsx`](../../src/pages/Board.tsx).

### A. WCAG 2.2 AA Contrast Audit & Exact Token Recommendations (`src/styles/globals.css`)

Measured relative luminance contrast ratios against the actual surface palette in `src/styles/globals.css`:

| Token / Pair | Current Hex | Measured Ratio | Status | Recommended Token Update | New Ratio |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Light `--ui-text-muted` on `--ui-surface-elevated` (`#f5f4ed`) | `#73726c` | `4.38:1` | **Fixed in `10555d1`** (`globals.css` now `#5f5e59`) | `#5f5e59` | **`5.89:1` PASS** |
| Light `--ui-text-muted` on `--ui-surface-subtle` (`#f0eee6`) | `#73726c` | `4.15:1` | **Fixed in `10555d1`** | `#5f5e59` | **`5.59:1` PASS** |
| Light `--ui-brand-fg` on `--ui-brand` | `#faf9f5` on `#c6613f` | `3.85:1` | **FAIL (<4.5)** | `#ffffff` on `#b5502f` | **`5.06:1` PASS** |
| Light `--ui-brand` text on `--ui-canvas` (`#faf9f5`) | `#c6613f` | `3.85:1` | **FAIL (<4.5)** | `#b5502f` | **`4.80:1` PASS** |
| Light/Dark `--ui-info-fg` (referenced at lines 279, 456) | **Undefined** | N/A | **Fixed in `10555d1`** (defined at `globals.css:88,127`) | Light `#1d4ed8` (`6.36:1`), Dark `#93c5fd` (`8.41:1`) | **PASS** |
| Dark `--ui-text-muted` on `--ui-surface-elevated` (`#30302e`) | `#9c9a92` | `4.69:1` | PASS (tight) | Optional `#a8a69e` for extra margin | **`5.42:1` PASS** |
| Dark `--ui-warning-fg` on `--ui-warning-soft` (`#483a0f`) | `#d1a041` | `4.67:1` | PASS (tight) | Optional `#e5b85c` | **`6.11:1` PASS** |

### B. WCAG 2.2 SC 2.5.8 Target Size Minimum (`>= 24x24 CSS px`) Audit (`src/styles/globals.css`)

| Selector (`globals.css`) | Current Hit Size | Status | Recommended CSS Fix |
| :--- | :--- | :--- | :--- |
| `.chat-msg-icon-btn` (line 548) | `22px x 22px` | **Fixed in `10555d1`** (now `28px`, `globals.css:593`) | Set `min-width: 24px; min-height: 24px; width: 28px; height: 28px;` |
| `.ui-chip-close` (line 284) | `16px x 16px` | **Fixed in `10555d1`** (`24px` hit target) | Expand hit target to `min-width: 24px; min-height: 24px;` (or `position: relative` with `::after { inset: -4px }` and `>= 4px` chip gap) |
| `.ui-checkbox-sm` / `.ui-radio-sm` (lines 407, 409) | `16px x 16px` | **CONDITIONAL** | Safe ONLY inside `.ui-check-label` (`min-block-size: 28px`); enforce lint/review rule requiring `<label className="ui-check-label">` wrapper |
| `.icon-action` (`32x32`), `.ui-icon-btn-sm` (`28x28`), `.ui-icon-btn-md` (`32x32`) | `>= 28x28` | **PASS** | No change required |

### C. `PrettifyModal.tsx` Dialog & Token Standardization
1. **Migrate Shell to `<Dialog>` (`src/components/Dialog.tsx`):**
   - Replace manual `<div className="fixed inset-0 z-50 ..."><div role="dialog">` with `<Dialog title="Prettify Log" onClose={onClose} className="max-w-3xl">` when `isOpen` is true.
   - Inherits native `<dialog>` `showModal()`, Escape key dismiss, focus restoration, `aria-labelledby`, and backdrop click (`closedby="any"` + fallback).
   - Keep `PanelTabs` (`Pretty | Raw`) and `Button` (`Copy`) in a compact sub-toolbar row directly below the `Dialog` header.
2. **Fix Undefined Surface Variable & Light-Mode Syntax Contrast (`PrettifyModal.tsx:122, 160-185`):**
   - Replace undefined `bg-[var(--ui-surface-muted)]` with `bg-[var(--ui-surface-subtle)]` (**fixed in `10555d1`**; `--ui-surface-muted` has no remaining use in `src/`).
   - Replace low-contrast `*-400` Tailwind classes (`1.53:1`–`2.64:1` in Light mode!) in `JsonHighlight` with dual-theme AA classes:
     - JSON Keys: `text-cyan-800 dark:text-cyan-300` (`6.26:1` light / `11.48:1` dark)
     - String Values: `text-green-800 dark:text-green-300` (`6.14:1` light / `11.85:1` dark)
     - Booleans: `text-purple-700 dark:text-purple-300` (`6.01:1` light / `9.42:1` dark)
     - Numbers: `text-amber-800 dark:text-amber-300` (`6.10:1` light / `11.54:1` dark)
     - `null`: `text-[var(--ui-text-muted)]` (`5.59:1` light with recommended `#5f5e59`)
   - Preserve pure-JSX rendering in `JsonHighlight` (zero `dangerouslySetInnerHTML`, `S1-2` compliant).

### D. PostgreSQL Multi-Schema Picker (`Databases.tsx` & `DatabaseTreeView.tsx`)
- **Tree Sidebar Constraint:** Must maintain single-axis vertical scroll (`overflow-x: hidden; overflow-y: auto`) with no nested horizontal scrollbars inside the `280px` sidebar (`DbTree`).
- **Schema Picker & Grouping:**
  - When `GET /api/databases/{id}/schema/{database}` returns `{ tables: [{ schema, name }, ...] }` (excluding `pg_catalog` and `information_schema`), render a compact `<Select size="sm">` schema filter at the top of the expanded database node (`All schemas (N)` / `public` / `billing` / `audit`) OR collapsible schema group labels (`SCHEMA: billing (2)`), truncating long names with `truncate` + `title`.
  - Selecting a table emits `(dbName, tableName, schemaName)` so `onPreviewTable` generates schema-qualified SQL (`SELECT * FROM "billing"."invoices" LIMIT 100;`) when `schema !== 'public'`. **Rule (X11):** qualify only when `schema !== 'public'`, which matches `DatabaseTreeView.tsx` and `Databases.tsx`; the earlier "always qualify" alternative is dropped.

### E. Work Board `768px` Tablet Responsive Ergonomics (`Board.tsx`)
- On [`src/pages/Board.tsx`](../../src/pages/Board.tsx#L272), `section` currently sets `h-full overflow-hidden` alongside `grid lg:grid-cols-[1fr_360px]`. At `768px` (`< lg`), stacking the Kanban row above the detail panel inside `h-full overflow-hidden` compresses column height and risks clipping card footer actions (`Run`, `Move ->`).
- **Recommendation:** Use `lg:h-full lg:overflow-hidden` (allowing natural vertical flow below `1024px`), ensure card action row uses `flex-wrap gap-1.5`, and ensure any column `<Select>` uses portal rendering (`Select.tsx` already portals via Radix/Dialog context) so dropdowns are never clipped by `overflow-x-auto`.
