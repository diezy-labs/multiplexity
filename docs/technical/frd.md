# Functional Requirements Document (FRD) — Multiplexity (`0.3.0`)

> **Derived From:** [`docs/product/local-first-roadmap.md`](../product/local-first-roadmap.md) & [`docs/product/tickets.md`](../product/tickets.md) (`#1`–`#24`)  
> **Codebase Crosscheck Baseline:** `feat/work-board` @ `cc3032d`  
> **Target Audience:** Product, Engineering (BE/FE/Design/QA), Pilot Operators

---

## 1. Product Positioning, Goals & Success Metrics

Multiplexity is an **on-prem developer investigation workbench** running identically on localhost Web (`Vite + React 18` proxied to Rust) and Desktop (`Tauri v2` WebView2 over loopback Rust Axum).

| Goal | Target Outcome | Baseline Pilot Metric |
| :--- | :--- | :--- |
| **G1: Evidence-First Investigation** | Connect OpenShift logs, SARIF reports, CI runs, and local Git checkouts inside scoped `Evidence Case` records | Median time to evidence-backed diagnosis (`-25%` target hipotesis in pilot, tracked against pre-pilot baseline) |
| **G2: Safe AI & Local Patch Loop** | Guarantee redacted AI previews (`default + customRegex`), reviewed unified diffs via `git worktree`, and offline dev utilities | `%` diagnoses with explicit `source + revision`, zero unauthorized secret transfer, zero unreviewed repo edits |
| **G3: Controlled Non-Prod Ops & Audit** | Every remote operational mutation passes preview, non-prod environment policy, and records a sanitized `OperationReceipt` | `100%` of OpenShift/VM/Kong mutations audited in `/activity` with unambiguous `success | denied | timeout | unknown` status |
| **G4: Enterprise Delivery & Read-Only MCP** | Read-only trace across Jira, Bitbucket/GHES, Bamboo, SonarQube, Checkmarx, Confluent metadata, and HITL MCP tools | End-to-end `Ticket -> PR -> Build/Quality -> Local Fix` trace in pilot team |

---

## 2. Functional Requirements Matrix (PRD + Backlog `#1`–`#24` + Work Board)

### Domain A — Investigation & Evidence Cases (`#1`, `#2`, `#4`, `#8`, `#13`, `#15`, `#16`)

| Req ID | Backlog | Requirement | Current Codebase Status | Remaining Functional Gap |
| :--- | :--- | :--- | :--- | :--- |
| **FR-INV-01** | `#1`, `#8` | Persist `Evidence Case` (service, environment, namespace, workload, repo, revision) & save redacted OpenShift pod logs across restarts with `/investigate?case=...` deep link | **Implemented** in `pilot/cases.rs`, `Investigate.tsx`, `OpenshiftLogsModal.tsx` | `add_evidence` (`cases.rs:165`) uses built-in `redact()` instead of org `redact_for_user()` (`BE-TECH-02`) |
| **FR-INV-02** | `#2`, `#15` | Multi-step **AI Send Preview** (`/api/ai/preview`) showing redacted payload, provider/model, char limit before sending `/api/ai/chat` or `/api/ai/analyze`; cancel performs 0 network sends | **Implemented** in `cases.rs`, `ai.rs`, `Investigate.tsx`, `AIAnalyzeModal.tsx` | Complete (verified in `smoke.cjs` & `presentation.test.tsx`) |
| **FR-INV-03** | `#4` | Import SARIF 2.1.0 locally (<= 2 MB), record rule/severity/file/line/revision, recognize duplicates without remote scan | **Implemented** in `cases.rs:222` (`import_sarif`) & `Investigate.tsx` | None for basic SARIF; shares dedup registry gap with Checkmarx API findings (`FR-ENT-02`) |
| **FR-INV-04** | `#5`, `#16` | Structured CI/Quality intake into `Evidence Item` for Bamboo (`state`, `branch`, `commit`, failed job log) & SonarQube (`qualityGate`, failing metrics, severity summary), distinguishing partial logs & permission errors | **Implemented** in `connectors.rs:579-586` (`format_bamboo_summary`, `format_sonarqube_summary`) | `fetch_ci_run` (`connectors.rs:588`) calls `redact()` rather than `redact_for_user()` (`BE-TECH-02`) |
| **FR-INV-05** | `#13` | Hand off AI proposal diff from `Investigate` directly to `Workspace -> Changes` prefill without `allow-all` bypass | **Implemented** in `Investigate.tsx` & `Workspace.tsx` (`sessionStorage` / router transfer) | None |

### Domain B — Workspace, Git Apply & Offline Toolbox (`#3`, `#9`, `#14`, `#19`)

| Req ID | Backlog | Requirement | Current Codebase Status | Remaining Functional Gap |
| :--- | :--- | :--- | :--- | :--- |
| **FR-WRK-01** | `#3`, `#14` | Link Git repo checkout, run isolated `git worktree add` + `git apply --check`, run policy-approved test command (`60s` timeout), allow explicit Apply & Undo without auto commit/push | **Implemented** in `git_apply.rs`, `Workspace.tsx` (incl. `WorktreeGuard`, symlink `120000` & quoted/rename checks) | Optional `allowed_repo_roots` policy enforcement not yet present in `policies.rs` (`BE-TECH-07`) |
| **FR-WRK-02** | `#9` | Unified `/workspace` (`Changes`, `Artifacts`, `Toolbox`) preserving `/artifacts?name=...` deep links and explaining offline/missing repo errors gracefully | **Implemented** in `Workspace.tsx` & `main.tsx` | None |
| **FR-WRK-03** | `#19` | 100% Offline Toolbox: JSON/Nested-JSON beautifier shared with `PrettifyModal` & `OpenshiftLogsModal`, JWT/Base64 decoder, Regex/Redaction tester, Local Diff, Epoch & URL converters | **Implemented** in `src/lib/toolbox/`, `ToolboxPanel.tsx`, `PrettifyModal.tsx` (XSS-safe JSX) | None |

### Domain C — Operational Guardrails, Activity & Infrastructure (`#7`, `#10`, `#12`, `#17`, `#18`, `#23`)

| Req ID | Backlog | Requirement | Current Codebase Status | Remaining Functional Gap |
| :--- | :--- | :--- | :--- | :--- |
| **FR-OPS-01** | `#7`, `#17`, `#18` | OpenShift `rollout-restart` & ConfigMap save, VM `service_action` & `save_file`, Kong CRUD pass Preview -> Non-Prod Policy Check -> Confirm -> `OperationReceipt` (`success|denied|timeout|unknown`); reject `prod` (`403`) & ignore client `simulatedOutcome` | **Implemented** in `ops.rs`, `OpsPreviewDialog.tsx`, `Openshift.tsx`, `Konga.tsx`, `ServicesModal.tsx`, `FileEditorModal.tsx`, `Activity.tsx` | Complete (verified in `track-c-design.test.tsx` & `smoke.cjs`) |
| **FR-OPS-02** | `#10`, `#12` | Keep navigation anchored cleanly; search/filter `/activity` receipts by env, target, status without auto-rerun button; open external URLs safely across Web & Tauri (`/api/external/open`) | **Implemented** in `DashboardLayout.tsx`, `Activity.tsx`, `core.rs`, `src-tauri/src/main.rs` | Legacy `http://172.18.136.92/` reference cleanup verification (`docs/rust-migration.md:53`) |
| **FR-INF-01** | `#23`, SRE | PostgreSQL non-`public` schema introspection + read-only DB mode + SSL mode + OpenShift K8s Events + SSH private key/agent auth | **Partially Implemented**: Read-only PG/MySQL, SSL mode, OCP Events, SSH key auth are implemented; **PG schema query still hardcodes `'public'`** | Fix PG `tables`/`columns` non-`public` schemas in `databases.rs` + schema picker in `Databases.tsx` (`BE-TECH-06`, `FE-TECH-05`) |

### Domain D — Enterprise Connectors, Policies, MCP & AI Providers (`#6`, `#11`, `#20`, `#21`, `#22`, `#23`, `#24`)

| Req ID | Backlog | Requirement | Current Codebase Status | Remaining Functional Gap |
| :--- | :--- | :--- | :--- | :--- |
| **FR-ENT-01** | `#6`, `#21` | **Jira, Bitbucket DC, GHES:** Browse Jira issue (`/rest/api/2/issue/{key}`) & JQL search; display PRs, branch, commit SHA, CI status in `Investigate` & `/code-review`; save/submit redacted `jira_drafts` with idempotency | **Partial:** `scm/` powers `/code-review`; `jira_drafts` CRUD+submit works; `connectors.rs` fetches raw text for `jira`/`bitbucket`/`ghes` in `fetch_ci_run` & lacks Jira issue read/JQL search endpoint | Structured Jira issue read / JQL search & unified Bitbucket/GHES summary inside `Investigate` (`BE-TECH-05`, `FE-TECH-04`) |
| **FR-ENT-02** | `#22` | **Checkmarx (`cxone` / `cxsast` / `sca`) + Lockfile Mapping:** Read-only scan results pagination, map SCA findings (ecosystem, package, installed vs fixed version) to local lockfiles (`package-lock.json`, `Cargo.lock`, `pom.xml`), dedup with SARIF | **Missing in Backend & FE:** `connectors.rs:329,554` only hits `/api/scans?limit=1` & `/api/results?scan-id=...` with unparsed raw JSON fallback; no edition config (`cxone`/`cxsast`/`sca`), no OAuth client flow, no lockfile matcher, no SARIF dedup | Complete Checkmarx editions + lockfile mapping + Investigate UI (`BE-TECH-03`, `FE-TECH-03`, `DES-TECH-02`) |
| **FR-ENT-03** | `#23` | **Confluent Metadata (`Cloud` / `Platform`):** Read-only topics, partition count, consumer group lag summary, Schema Registry subjects & versions (zero message payload consumption), linkable to `Evidence Case` | **Partial:** `Confluent.tsx` & `confluent_metadata` (`connectors.rs:609`) only list `GET {base}/topics` | Add consumer lag summary, Schema Registry subjects/versions, Cloud vs Platform config, and "Save to Evidence Case" (`BE-TECH-04`, `FE-TECH-02`, `DES-TECH-03`) |
| **FR-ENT-04** | `#24` | **Sandboxed Read-Only MCP Client:** Manage Streamable HTTP (and optional `stdio` per flag), probe `tools/list`, **human-in-the-loop confirmation modal showing server/tool/arguments**, execute `tools/call` with `redact_for_user` | **Partial:** Backend `mcp.rs` implements `2025-11-25` Streamable HTTP + `confirmed: true` precondition + `redact_for_user`; **FE has NO UI modal/caller to execute `POST /api/mcp/{id}/call`**, and `stdio` is blocked | Build HITL MCP Tool Runner UI (`FE-TECH-01`, `DES-TECH-01`), optionally decide/gate `stdio` (`BE-TECH-07`) |
| **FR-AI-01** | `#20`, AI Research | Per-user isolated AI settings/connections (`user_id`), org custom redaction regexes enforced everywhere, multi-instance profiles, Codex/Claude auth status clarity | **Partial:** `ai_provider_profiles` (`Work Board`) is per-user, but `ai_connections`/`ai_settings` remain global (`schema.sql`); `cancel_scope`/`count_scope_prefix` live cleanly once used by `board/` | Migrate `ai_connections`/`ai_settings` to `user_id` scope (`BE-TECH-01`) |
| **FR-WRKB-01** | Beyond `#24` (`.figcraft` Page 16) | **Work Board (`/board`):** Multi-role Kanban workflow binding stages -> roles -> `ai_provider_profiles` -> isolated git worktree execution with approval gate | **Implemented** in `board/*`, `Board.tsx`, `BoardRolesModal.tsx`, `BoardSettingsModals.tsx` | Ensure integration/traceability with `Evidence Case` (`linkedCaseId`) & QA E2E smoke coverage (`QA-TECH-05`) |

---

## 3. Non-Functional Requirements (NFRs)

1. **Security (OWASP API 2023 / LLM 2025 / Tauri v2):**
   - Zero `unsafe_code` in Rust; strict `Host`/`Origin`, `Content-Security-Policy`, `HttpOnly; SameSite=Lax`, CSRF, `capabilities: []` on Tauri WebView.
   - URL validators (`valid_url` + DNS pre-connect private/link-local guard) on every outbound HTTP connector/MCP request (`BE-TECH-02`).
   - All stored secrets encrypted via AES-256-GCM; zero secrets returned to FE (`hasToken`, `hasKey`, `apiKeyHint`).
2. **Reliability & Bounded Execution:**
   - All HTTP responses bounded (`body_limited`, 1–2 MB), command timeouts (`15s` MCP, `60s` worktree tests, bounded AI run timeout), explicit failure taxonomy (`denied`, `timeout`, `unknown`).
3. **Accessibility & Viewport Parity:**
   - Zero critical/serious `@axe-core/playwright` violations (WCAG 2.2 AA) across `375px`, `768px`, and `1440px` viewports (`QA-TECH-02`, `DES-TECH-04`).
4. **Local-First Offline Behavior:**
   - Cached cases, artifacts, drafts, work boards, and Toolbox remain readable & usable offline without VPN; stale/offline indicators clearly differentiated from live refreshes.
