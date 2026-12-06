# Frontend Team Tasks — React 18 / TypeScript / Vite (`src/`) (`0.3.0`)

> **Owner Role:** Frontend (`React 18 + Vite 8 + TypeScript Strict`)  
> **Architecture, Contracts & Design Specs:** [`api-contract.md`](api-contract.md), [`docs/design/README.md`](../design/README.md), [`docs/design/tasks-design.md`](../design/tasks-design.md)  
> **FE Standards:** Strict TS (zero `any`), React Router `<Link>`/`<SpaLink>` for SPA routes, `openExternalUrl` (`/api/external/open`) for Desktop/Web parity, zero secrets cached in state/localStorage, clean `eslint` (`EXIT=0`) and `tsc --noEmit` (`EXIT=0`).

---

## Phase 1 — Vertical Slices & Contract Closing

- [x] **`FE-TECH-01` `[P1]` Implement **MCP Read-Only Tool Runner & HITL Confirmation Modal** (`#24`)**
  - **Dependencies:** `DES-TECH-01` (Backend `POST /api/mcp/{id}/call` already exists in [`mcp.rs`](../../rust/app/src/pilot/mcp.rs#L303))
  - **Target Files:** [`src/pages/Library.tsx`](../../src/pages/Library.tsx#L243), new `src/components/McpToolRunnerModal.tsx` (reusing [`Dialog.tsx`](../../src/components/Dialog.tsx) & [`MarkdownOutput.tsx`](../../src/components/MarkdownOutput.tsx))
  - **Technical Scope:**
    - In `Library.tsx` (`app.id === 'mcp'`), add an **"Inspect / Run Tool"** button next to each probed tool returned by `GET /api/mcp`.
    - Open `McpToolRunnerModal` displaying server label, origin URL, tool name, tool description, JSON schema argument inputs (or validated JSON editor), and read-only warning.
    - Submit `POST /api/mcp/{id}/call` with `{ tool, arguments, confirmed: true }` ONLY upon explicit confirmation click; display redacted `output`, bounded character warning if truncated, and **"Save to Evidence Case"** option (via `POST /api/cases/{caseId}/evidence` with `sourceType: "note"` or `"ci_run"` metadata).
  - **Acceptance Criteria (Given / When / Then):**
    - **Given** a probed MCP server with tool `smoke_inspect`, **When** user clicks Run Tool, fills `service: "checkout"`, and confirms, **Then** `POST /api/mcp/{id}/call` sends `confirmed: true` and renders the redacted output; **When** cancelled before confirm, **Then** zero `POST .../call` requests occur.
  - **DoD:** Vitest test covering modal render, cancel (0 fetches), confirm (`confirmed: true`), and `428`/`400` error display; `npm run typecheck`, `npm run lint`, `npm test` pass.

- [x] **`FE-TECH-02` `[P1]` Upgrade **`Confluent.tsx`** & Integrations Form for Lag, Schema Registry & Save-to-Case (`#23`)**
  - **Dependencies:** `BE-TECH-04`, `DES-TECH-03`
  - **Target Files:** [`src/pages/Confluent.tsx`](../../src/pages/Confluent.tsx), [`src/components/IntegrationsSettings.tsx`](../../src/components/IntegrationsSettings.tsx)
  - **Technical Scope:**
    - Extend `IntegrationsSettings.tsx` (`kind === 'confluent'`) with `Cluster Mode` (`cloud` | `platform`), optional `Cluster ID`, `Schema Registry URL`, `Control Center URL`, and `authType` (`basic` | `bearer`) stored in `configJson`.
    - Upgrade `Confluent.tsx` to render tabbed metadata panels (`Topics`, `Consumer Groups & Lag`, `Schema Registry`) from updated `GET /api/connectors/{id}/confluent-metadata`, showing `partialErrors` per section without hiding available tabs.
    - Add **"Save Metadata to Evidence Case"** button posting redacted snapshot to `POST /api/cases/{id}/evidence`, plus safe `openExternalUrl(consoleUrl)` link when configured.
  - **Acceptance Criteria (Given / When / Then):**
    - **Given** `GET /api/connectors/{id}/confluent-metadata` returns topics + consumer lag + `partialErrors.schemas`, **When** `Confluent.tsx` renders, **Then** Topics & Lag tables render cleanly while Schema Registry tab displays the scoped error banner, and clicking Save to Case attaches the snapshot to selected case.
  - **DoD:** Vitest unit test covering multi-tab Confluent state, partial error resilience, and Save-to-Case flow.

- [x] **`FE-TECH-03` `[P1]` Add Checkmarx Edition Form & Structured SCA Lockfile UI in `Investigate` (`#22`)**
  - **Dependencies:** `BE-TECH-03`, `DES-TECH-02`
  - **Target Files:** [`src/components/IntegrationsSettings.tsx`](../../src/components/IntegrationsSettings.tsx), [`src/pages/Investigate.tsx`](../../src/pages/Investigate.tsx)
  - **Technical Scope:**
    - Add `Checkmarx Edition` (`cxone` | `cxsast` | `sca`), `Auth Flow` (`bearer` | `oauth_client`), and `Project ID` fields inside `IntegrationsSettings.tsx` when configuring `kind === 'checkmarx'`.
    - Render structured `ci_run` / `checkmarx` metadata cards in `Investigate.tsx`: severity chips, SAST file/line, SCA `package@installedVersion -> fixedVersion`, lockfile verification pill (`Matched`, `Mismatch`, `No Repo`), and SARIF duplicate provenance link.
    - Add one-click **"Send Finding to Workspace Changes / AI Fix"** handing context + linked repo revision into Chat / Investigate AI Preview.
  - **Acceptance Criteria (Given / When / Then):**
    - **Given** an Evidence Item containing Checkmarx SCA metadata (`lodash@4.17.20`, `fixedVersion: "4.17.21"`, `lockfileMatch: "matched"`), **When** opened in `Investigate.tsx`, **Then** severity, upgrade target, and lockfile badge render clearly and can be selected in AI Send Preview.
  - **DoD:** Vitest tests verify Checkmarx settings payload & structured Evidence Item rendering.

- [x] **`FE-TECH-04` `[P1]` Wire Jira Issue / JQL Lookup & Bitbucket/GHES Cards in `Investigate` (`#21`)**
  - **Dependencies:** `BE-TECH-05`, `DES-TECH-02`
  - **Target Files:** [`src/pages/Investigate.tsx`](../../src/pages/Investigate.tsx), [`src/pages/CodeReview.tsx`](../../src/pages/CodeReview.tsx)
  - **Technical Scope:**
    - Add read-only **"Import Jira Issue / JQL"** & **"Fetch PR (Bitbucket / GHES)"** controls inside the existing case evidence intake panel in `Investigate.tsx`, calling `BE-TECH-05` endpoints and displaying structured issue/PR cards + deep links to `/code-review`.
    - Highlight revision mismatch warning if the fetched PR/CI commit SHA differs from `selectedCase.revision`.
  - **Acceptance Criteria (Given / When / Then):**
    - **Given** an active case with `revision: "abc1234"` and imported PR at commit `"def5678"`, **When** displayed in `Investigate.tsx`, **Then** a non-blocking revision mismatch badge appears and user can jump cleanly to `/code-review` via `<Link>`.
  - **DoD:** Vitest tests cover Jira lookup, revision mismatch badge, and SPA navigation.

- [x] **`FE-TECH-05` `[P2]` Add PostgreSQL Schema Picker & Standardize `PrettifyModal` on `Dialog.tsx`**
  - **Dependencies:** `BE-TECH-06`, `DES-TECH-04`
  - **Target Files:** [`src/pages/Databases.tsx`](../../src/pages/Databases.tsx), `src/components/db/DBTreeView.tsx` (or schema sidebar component), [`src/components/PrettifyModal.tsx`](../../src/components/PrettifyModal.tsx)
  - **Technical Scope:**
    - Group or filter PostgreSQL tables/columns by `schema` (`public`, `billing`, etc.) returned by updated `GET /api/databases/{id}/schema/{database}` and qualify selected table SQL previews as `"schema"."table"` when non-`public`.
    - Refactor [`PrettifyModal.tsx`](../../src/components/PrettifyModal.tsx#L74-L82) from manual `<div className="fixed inset-0 ...">` to [`Dialog.tsx`](../../src/components/Dialog.tsx) while preserving the pure-JSX `JsonHighlight` (zero `dangerouslySetInnerHTML`) and `S1-2` test guarantees.
  - **Acceptance Criteria (Given / When / Then):**
    - **Given** a PostgreSQL database returns tables across `public` and `billing` schemas, **When** rendered in `Databases.tsx`, **Then** both schemas appear selectable without horizontal scrollbar overflow.
    - **Given** `PrettifyModal` opens and closes via Escape, **When** tested with React Testing Library, **Then** `<dialog>` accessibility attributes (`aria-modal`, `role="dialog"`) and XSS escaping remain intact.
  - **DoD:** Existing `db-tree-view.test.ts` + `presentation.test.tsx` updated & passing.

- [x] **`FE-TECH-06` `[P2]` Add `allowedRepoRoots` Configuration in `Settings -> Policies`**
  - **Dependencies:** `BE-TECH-07`
  - **Target Files:** [`src/pages/Settings.tsx`](../../src/pages/Settings.tsx)
  - **Technical Scope:**
    - Expose optional `Allowed Git Workspace Roots` textarea (1 path per line) in the `Policies` settings section, persisted via `PUT /api/policies`, with clear helper text showing empty = unrestricted user checkouts.
  - **Acceptance Criteria (Given / When / Then):**
    - **Given** user enters allowed repo paths and clicks Save Policies, **When** `PUT /api/policies` completes, **Then** saved roots reload on refresh and display server validation errors cleanly if invalid.
  - **DoD:** Unit/integration assertions verify policy payload serialization; `npm run typecheck`, `npm run lint`, `npm run build:web` pass.

## Phase 2 — Chat Workspace Tabs

- [X] **`FE-TECH-07` `[P1]` Build Show tabs and the workspace tab lifecycle**
  - **Dependencies** — `DES-TECH-06` and the [workspace tabs contract](chat-workspace-tabs.md#2-ux-contract-and-state-transitions).
  - **Target Files** — [ChatWorkspace](../../src/components/ChatWorkspace.tsx) and [ChatWorkspaceTabs](../../src/components/ChatWorkspaceTabs.tsx).
  - **Technical Scope** — Add hidden/split/full modes, a New tab launcher, conversation-scoped tab order and selection, close, compact overflow, and independent accessible runtime and workspace tablists. Keep the existing Chat composer and streaming subscription mounted while layout changes.
  - **Acceptance Criteria (Given / When / Then)** — **Given** an unsent draft and two open tabs, **When** the user selects another tab, expands, hides, and shows the pane, **Then** the draft, tool selection and tab order are retained for that conversation. Another conversation gets its own tab state.
  - **DoD** — Keyboard and pointer lifecycle tests and browser checks at 1320 and 1024 px with no horizontal overflow. Existing Chat and Codex smoke flows pass.
  - **Evidence** — `54818c9`, the passing [workspace tab tests](../../tests/unit/chat-workspace-tabs.test.tsx), and [Phase 1 browser verification](chat-workspace-tabs.md#6-phase-1-implementation).

- [X] **`FE-TECH-08` `[P1]` Mount scoped Chat tools inside workspace tabs**
  - **Dependencies** — `FE-TECH-07`, then `BE-TECH-08` for Changes and `BE-TECH-09` for Side chat.
  - **Target Files** — [ChatWorkspace](../../src/components/ChatWorkspace.tsx), [workspace tabs and Artifact preview](../../src/components/ChatWorkspaceTabs.tsx), [Changes tab](../../src/components/ChatChangesTab.tsx), [Side chat](../../src/components/ChatSideTab.tsx), and [Terminal SSH tab](../../src/components/ChatTerminalTab.tsx).
  - **Technical Scope** — Ship Sources and eligible Artifact preview first. Add Changes with stale/denied/empty states, then Side chat with a separate draft and visible busy state. Start Terminal SSH as a route link. Mount an in-pane terminal only after the socket lifecycle passes the QA gate.
  - **Acceptance Criteria (Given / When / Then)** — **Given** a context with limited capabilities, **When** the user opens a tool, **Then** eligible content loads from the active conversation and any unavailable tool gives a clear reason. Tab layout actions trigger zero sends, approvals, Git writes, and SSH sessions.
  - **DoD** — Tool-level loading, failure, stale-response, account-scope, and close tests pass.
  - **Evidence** — `54818c9`, `6089888`, and `19c74f4`. Sources, scoped Artifact preview, Changes, Side chat, and explicit in-pane SSH passed the [local browser verification](chat-workspace-tabs.md#10-cross-phase-verification).

- [X] **`FE-TECH-09` `[P2]` Restore a per-conversation workspace layout**
  - **Dependencies** — `FE-TECH-07`, `FE-TECH-08`.
  - **Acceptance Criteria** — Given a known account and conversation, reload restores the validated tab order, active tool, and split width. The terminal remains at the host picker and sign-out clears layout records.
  - **DoD** — Storage-validation and account-isolation tests plus browser reload and sign-out.
  - **Evidence** — `df390fe`, [workspace layout tests](../../tests/unit/chat-workspace-layout.test.ts), and the reload and sign-out cases in [browser verification](chat-workspace-tabs.md#10-cross-phase-verification).
