# Functional Requirements Document (FRD) — Multiplexity (`0.3.0`)

> **Derived From:** [`docs/product/local-first-roadmap.md`](https://github.com/diezy-labs/multiplexity/blob/3fd0f20d05315976346e63d2e613a92f89ef1b8a/docs/product/local-first-roadmap.md) & [`docs/product/tickets.md`](https://github.com/diezy-labs/multiplexity/blob/3fd0f20d05315976346e63d2e613a92f89ef1b8a/docs/product/tickets.md) (`#1`–`#24`)
> **Codebase Crosscheck Baseline:** `main` @ `423abd5` (includes PRs #17, #18, #19)
> **Target Audience:** Product, Engineering (BE/FE/Design/QA), Pilot Operators

---

## 1. Product Positioning, Goals & Success Metrics

Multiplexity is an **on-prem developer investigation workbench** running identically on localhost Web (`Vite + React 18` proxied to Rust) and Desktop (`Tauri v2` WebView2 over loopback Rust Axum).

| Goal | Target Outcome | Baseline Pilot Metric |
| :--- | :--- | :--- |
| **G1: Evidence-First Investigation** | Connect OpenShift logs, SARIF reports, CI runs, and local Git checkouts inside scoped `Evidence Case` records | Median time to evidence-backed diagnosis (`-25%` target hipotesis in pilot, tracked against pre-pilot baseline) |
| **G2: Safe AI & Local Patch Loop** | Guarantee redacted AI previews (`default + customRegex`), reviewed unified diffs via `git worktree`, and offline dev utilities | `%` diagnoses with explicit `source + revision`, zero unauthorized secret transfer, zero unreviewed repo edits |
| **G3: Controlled Non-Prod Ops & Audit** | Every remote operational mutation passes preview, non-prod environment policy, and records a sanitized `OperationReceipt` | `100%` of OpenShift/VM/Kong mutations and pod exec sessions audited in `/activity` with unambiguous `success\|denied\|timeout\|unknown` status |
| **G4: Enterprise Delivery & Read-Only MCP** | Read-only trace across Jira, Bitbucket/GHES, Bamboo, SonarQube, Checkmarx, Confluent metadata, and HITL MCP tools | End-to-end `Ticket -> PR -> Build/Quality -> Local Fix` trace in pilot team |

The pilot starts with one team, one non-production service, one local checkout, and one approved AI provider. Use the OpenShift log → Evidence Case → redacted AI preview → reviewed local diff flow to measure diagnosis time and source/revision coverage before adding more connectors.

---

## 2. Functional Requirements Matrix (PRD + Backlog `#1`–`#24` + Work Board)

### Domain A — Investigation & Evidence Cases (`#1`, `#2`, `#4`, `#8`, `#13`, `#15`, `#16`)

| Req ID | Backlog | Requirement | Current Codebase Status | Remaining Functional Gap |
| :--- | :--- | :--- | :--- | :--- |
| **FR-INV-01** | `#1`, `#8` | Persist `Evidence Case` (service, environment, namespace, workload, repo, revision) & save redacted OpenShift pod logs across restarts with `/investigate?case=...` deep link | **Implemented** in `pilot/cases.rs`, `Investigate.tsx`, and `OpenshiftLogsModal.tsx`. Evidence intake applies account redaction to text and structured values. | Run OpenShift with the pilot CA and check the saved case in `QA-TECH-06`. |
| **FR-INV-02** | `#2`, `#15` | Multi-step **AI Send Preview** (`/api/ai/preview`) showing redacted payload, provider/model, char limit before sending `/api/ai/chat` or `/api/ai/analyze`; cancel performs 0 network sends | **Implemented** in `cases.rs`, `ai.rs`, `Investigate.tsx`, `AIAnalyzeModal.tsx` | Complete (verified in `smoke.cjs` & `presentation.test.tsx`) |
| **FR-INV-03** | `#4` | Import SARIF 2.1.0 locally (<= 2 MB), record rule/severity/file/line/revision, recognize duplicates without remote scan | **Implemented** in `cases.rs` and `Investigate.tsx`. Canonical keys support cross-source Checkmarx deduplication. | Verify against a sanitized report from the pilot tenant. |
| **FR-INV-04** | `#5`, `#16` | Structured CI/Quality intake into `Evidence Item` for Bamboo (`state`, `branch`, `commit`, failed job log) & SonarQube (`qualityGate`, failing metrics, severity summary), distinguishing partial logs & permission errors | **Implemented** in `connectors.rs`. Redaction applies to the excerpt, source and the normalized evidence metadata. | Verify available logs and read permissions for the selected pilot connector. |
| **FR-INV-05** | `#13` | Hand off AI proposal diff from `Investigate` directly to `Workspace -> Changes` prefill without `allow-all` bypass | **Implemented** in `Investigate.tsx` & `Workspace.tsx` (`sessionStorage` / router transfer) | None |

### Domain B — Workspace, Git Apply & Offline Toolbox (`#3`, `#9`, `#14`, `#19`)

| Req ID | Backlog | Requirement | Current Codebase Status | Remaining Functional Gap |
| :--- | :--- | :--- | :--- | :--- |
| **FR-WRK-01** | `#3`, `#14` | Link Git repo checkout, run isolated `git worktree add` + `git apply --check`, run policy-approved test command (`60s` timeout), allow explicit Apply & Undo without auto commit/push | **Implemented** in `git_apply.rs` and `Workspace.tsx`. Per-user `allowedRepoRoots` restricts eligible checkouts when configured. | Validate the selected pilot checkout and its approved test command. |
| **FR-WRK-02** | `#9` | Unified `/workspace` (`Changes`, `Artifacts`, `Toolbox`) preserving `/artifacts?name=...` deep links and explaining offline/missing repo errors gracefully | **Implemented** in `Workspace.tsx` & `main.tsx` | None |
| **FR-WRK-03** | `#19` | 100% Offline Toolbox: JSON/Nested-JSON beautifier shared with `PrettifyModal` & `OpenshiftLogsModal`, JWT/Base64 decoder, Regex/Redaction tester, Local Diff, Epoch & URL converters | **Implemented** in `src/lib/toolbox/`, `ToolboxPanel.tsx`, `PrettifyModal.tsx` (XSS-safe JSX) | None |

### Domain C — Operational Guardrails, Activity & Infrastructure (`#7`, `#10`, `#12`, `#17`, `#18`, `#23`)

| Req ID | Backlog | Requirement | Current Codebase Status | Remaining Functional Gap |
| :--- | :--- | :--- | :--- | :--- |
| **FR-OPS-01** | `#7`, `#17`, `#18` | Every remote mutation goes through `POST /api/ops/preview` then `POST /api/ops/execute` with a single-use `previewToken` (300 s). Op types: `vm_service`, `vm_config`, `vm_git_pull`, `kong_mutate`, `ocp_rollout`, `ocp_configmap`. Investigate restart uses `POST /api/cases/{id}/restart/preview\|execute` and requires `clusterId`. The environment comes from the stored target row. An empty, production-like (`prod`, `production`, `prd`, `live`, `preprod`) or not-allow-listed environment returns `403` with a reason; denied executes store a `denied` receipt and return `receiptId`. The token is bound to a SHA-256 of the request (target, vmId, clusterId, namespace, kind, method, payload). Pod exec applies the same environment check and writes one `ocp_exec` receipt per session. Client `simulatedOutcome` is ignored. Removed: `POST/PATCH/DELETE /api/konga`, `POST /api/openshift`, `POST /api/vms/{id}/services/git-pull` (git pull is `vm_git_pull`). | **Implemented** in `pilot/ops.rs`, `pilot/policies.rs`, `integrations.rs` (exec), `machines.rs`, `OpsPreviewDialog.tsx`, `Openshift.tsx`, `Konga.tsx`, `ServicesModal.tsx`, `FileEditorModal.tsx`, `Investigate.tsx`, `Activity.tsx`. Rust tests cover token reuse, hash binding and expiry (`pilot/ops.rs`, `pilot/tests.rs`). | Not runtime-tested in Tauri. The pod exec Socket.IO path and SSH `vm_git_pull` execution have no automated test (guards and tokens do). The environment label is advisory: the same user can edit it, and each change writes an `env_relabel` receipt. Exec records one receipt per session, not per typed command. |
| **FR-OPS-02** | `#10`, `#12` | Keep navigation anchored cleanly; search/filter `/activity` receipts by env, target, status without auto-rerun button; open external URLs safely across Web & Tauri (`/api/external/open`) | **Implemented** in `DashboardLayout.tsx`, `Activity.tsx`, `core.rs`, and the Tauri host. | Verify external opening and Activity receipts on the Windows release build and pilot tenant. |
| **FR-INF-01** | `#23`, SRE | PostgreSQL non-`public` schema introspection + SSL mode + OpenShift K8s Events + SSH private key/agent auth + per-connection read-only DB mode. `database_connections.read_only` defaults to `1` (existing rows migrate read-only) and has an `environment` column. A writable connection (`readOnly: false`) needs a non-production environment at save and again at query time. Writes record `db_write` receipts and policy refusals record denied `db_query` receipts. | **Implemented** in `databases.rs`, `Databases.tsx`, `db/ConnectionForm.tsx`, and the infrastructure adapters. PostgreSQL introspection returns schema-qualified table metadata. | Verify SSH key authentication and PostgreSQL non-public schema access on staging. `db_write` detection is a keyword scan, so some read statements may be recorded too. |

### Domain D — Enterprise Connectors, Policies, MCP & AI Providers (`#6`, `#11`, `#20`, `#21`, `#22`, `#23`, `#24`)

| Req ID | Backlog | Requirement | Current Codebase Status | Remaining Functional Gap |
| :--- | :--- | :--- | :--- | :--- |
| **FR-ENT-01** | `#6`, `#21` | **Jira, Bitbucket DC, GHES:** Browse Jira issue (`/rest/api/2/issue/{key}`) & JQL search; display PRs, branch, commit SHA, CI status in `Investigate` & `/code-review`; save/submit redacted `jira_drafts` with idempotency | **Implemented** Jira issue and JQL reads and structured PR intake in Investigate. Code Review displays PR checks and status. | Verify effective vendor read scopes and the ticket → PR → build → local checkout trace on staging. |
| **FR-ENT-02** | `#22` | **Checkmarx (`cxone` / `cxsast` / `sca`) + Lockfile Mapping:** Read-only scan results pagination, map SCA findings (ecosystem, package, installed vs fixed version) to local lockfiles (`package-lock.json`, `Cargo.lock`, `pom.xml`), dedup with SARIF | **Implemented** connector editions, SCA lockfile matching, SARIF deduplication, and structured findings in Investigate. | Verify the actual Checkmarx edition, authentication, and sanitized findings on staging. |
| **FR-ENT-03** | `#23` | **Confluent Metadata (`Cloud` / `Platform`):** Read-only topics, partition count, consumer group lag summary, Schema Registry subjects & versions (zero message payload consumption), linkable to `Evidence Case` | **Implemented** metadata tabs and case snapshots. A snapshot stays tied to the selected connector and unavailable lag is shown explicitly. | Verify Cloud or Platform metadata access and Schema Registry permissions on staging. |
| **FR-ENT-04** | `#24` | **Read-Only MCP Client:** Manage Streamable HTTP (and optional `stdio` per flag), probe `tools/list`, **human-in-the-loop confirmation modal showing server/tool/arguments**, execute `tools/call` with `redact_for_user` | **Implemented** manual confirmation and a per-tool execution gate for probed read-only declarations. Text and structured output are redacted. | Verify trusted MCP server credentials with read-only permissions in the pilot. The server enforces upstream permissions. |
| **FR-AI-01** | `#20`, AI Research | Per-user isolated AI settings/connections (`user_id`), org custom redaction regexes enforced everywhere, multi-instance profiles, Codex/Claude auth status clarity | **Implemented** per-user AI settings and connections, migrated from the historical global settings. Board provider profiles remain account-scoped. CLI providers (`codex`, `kiro`, `antigravity`) are rejected with `Allow All` in Chat, in Board role save/update and in Board runs (`settings::reject_cli_allow_all`). See the [permission table](agent-chat-panel.md#permission-modes). | Verify the pilot-approved provider and payload before sending real evidence. |
| **FR-WRKB-01** | Beyond `#24` (`.figcraft` Page 16) | **Work Board (`/board`):** Multi-role Kanban workflow binding stages -> roles -> `ai_provider_profiles` -> isolated git worktree execution with approval gate. Role permission is `read-only`, `ask` or `allow-all`; a role with a CLI provider and `allow-all` fails to save and to run (`403`), and `BoardRolesModal.tsx` shows the error. | **Implemented** in `board/*`, `Board.tsx`, `BoardRolesModal.tsx`, `BoardSettingsModals.tsx` | Ensure integration/traceability with `Evidence Case` (`linkedCaseId`) & QA E2E smoke coverage (`QA-TECH-05`) |

---

## 3. Non-Functional Requirements (NFRs)

1. **Security (OWASP API 2023 / LLM 2025 / Tauri v2):**
   - Zero `unsafe_code` in Rust; strict `Host`/`Origin`, `Content-Security-Policy`, `HttpOnly; SameSite=Lax`, CSRF, `capabilities: []` on Tauri WebView.
   - URL validators (`valid_url` + DNS pre-connect private/link-local guard) on every outbound HTTP connector/MCP request (`BE-TECH-02`).
   - All stored secrets encrypted via AES-256-GCM; zero secrets returned to FE (`hasToken`, `hasKey`, `apiKeyHint`).
2. **Reliability & Bounded Execution:**
   - All HTTP responses bounded (`body_limited`, 1–2 MB), command timeouts (`15s` MCP, `60s` worktree tests, bounded AI run timeout), explicit failure taxonomy (`denied`, `timeout`, `unknown`).
3. **Accessibility & Viewport Parity:**
   - Zero critical/serious `axe-core` (run through `playwright-core`) violations (WCAG 2.2 AA) across `375px`, `768px`, and `1440px` viewports (`QA-TECH-02`, `DES-TECH-04`).
4. **Local-First Offline Behavior:**
   - Cached cases, artifacts, drafts, work boards, and Toolbox remain readable & usable offline without VPN; stale/offline indicators clearly differentiated from live refreshes.
