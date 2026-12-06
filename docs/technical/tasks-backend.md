# Backend Team Tasks — Rust (`rust/app`) (`0.3.0`)

> **Owner Role:** Backend (`Rust / Axum / SQLite / SQLx / Tauri`)  
> **Architecture & Contracts:** [`architecture-c4.md`](architecture-c4.md), [`api-contract.md`](api-contract.md), [`database-design.md`](database-design.md)  
> **Rust Coding Standards:** Zero `unsafe_code`, zero `.unwrap()`/`.expect()` outside tests, explicit `user_id` scoping on all queries, zero SQLite mutex locks held across `.await`.

---

## Phase 0 — Security & Schema Enablers (Unblock Parallel FE & QA)

- [x] **`BE-TECH-01` `[P0]` Migrate `ai_connections` & `ai_settings` to Per-User (`user_id`) Scoping**
  - **Dependencies:** ADR-004 ([`database-design.md`](database-design.md#migration-1--ai_connections-user-isolation-be-tech-01))
  - **Target Files:** [`rust/app/src/schema.sql`](../../rust/app/src/schema.sql#L64-L72), [`rust/app/src/store.rs`](../../rust/app/src/store.rs), [`rust/app/src/ai/settings.rs`](../../rust/app/src/ai/settings.rs), [`rust/app/src/ai.rs`](../../rust/app/src/ai.rs), [`rust/app/src/ai/tests.rs`](../../rust/app/src/ai/tests.rs)
  - **Technical Scope:**
    - Perform expand-and-contract migration creating `ai_connections_v2(user_id, provider, ...)` with `PRIMARY KEY (user_id, provider)` and backfilling existing global keys/configs safely without breaking single-user installations.
    - Pass `&user.id` into `settings::connection(state, &user_id, provider)`, `settings::list(state, &user_id)`, `save_settings`, `toggle_settings`, `delete_settings`, `probe_settings`, and `connect`.
    - Enforce `BOLA` isolation so Account A never reads, probes, uses, or overwrites Account B's AI keys/CLI paths.
  - **Acceptance Criteria (Given / When / Then):**
    - **Given** Account A saves an OpenAI API key in `/api/ai/settings`, **When** Account B calls `GET /api/ai/settings` or `POST /api/ai/chat` with `provider: "openai"`, **Then** Account B sees `configured: false` and receives `400`/`403` without consuming Account A's key.
  - **DoD:** Migration test (legacy -> `v2` backfill) + BOLA multi-user regression test pass in `cargo test`; `cargo clippy --all-targets -- -D warnings` = `0`.

- [x] **`BE-TECH-02` `[P0]` Enforce `redact_for_user` Across Evidence/CI/Jira Persistence + Pre-Connect DNS SSRF Guard**
  - **Dependencies:** None (immediate security hardening)
  - **Target Files:** [`rust/app/src/pilot/cases.rs`](../../rust/app/src/pilot/cases.rs#L165), [`rust/app/src/pilot/connectors.rs`](../../rust/app/src/pilot/connectors.rs#L87), [`rust/app/src/integrations.rs`](../../rust/app/src/integrations.rs#L51)
  - **Technical Scope:**
    - Apply account-specific redaction to evidence content, source fields, and structured metadata before writing it. Filter older text values when reading a case.
    - Replace bare `redact(...)` calls in `cases::add_evidence` (`cases.rs:165`), `connectors::fetch_ci_run` (`connectors.rs:588`), and `connectors::save_jira_draft` (`connectors.rs:705`) with `crate::pilot::policies::redact_for_user(&state, &user.id, ...)`.
    - Enhance outbound SSRF validation for connector & MCP probes (`resolve` / connect guard) to reject hostnames resolving to link-local (`169.254.0.0/16`, `fe80::/10`), CGNAT/metadata (`100.64.0.0/10`), and unspecified (`0.0.0.0`, `::`) IPs while respecting explicit internal host policy for office MCP/HTTP instances.
  - **Acceptance Criteria (Given / When / Then):**
    - **Given** a user saves custom regex `CORP-[0-9]{4}` in `user_policies`, **When** they save a pod log or Bamboo/Sonar log into `Evidence Case` or draft a Jira body, **Then** matching strings are persisted as `[REDACTED]`.
    - **Given** a connector URL uses a hostname resolving to `169.254.169.254`, **When** `test_connector` or `probe_mcp` executes, **Then** the request is blocked before connecting and returns `400`.
  - **DoD:** Regression unit tests in `pilot/tests.rs` cover custom redaction on `add_evidence`/`fetch_ci_run`/`save_jira_draft` and resolved metadata IP rejection.

---

## Phase 1 — Backlog `#21`, `#22`, `#23`, `#24` & SRE Parity Vertical Slices

- [x] **`BE-TECH-03` `[P1]` Checkmarx Editions (`cxone` / `cxsast` / `sca`), Structured Findings, Lockfile Matching & SARIF Dedup (`#22`)**
  - **Dependencies:** `BE-TECH-02`
  - **Target Files:** [`rust/app/src/store.rs`](../../rust/app/src/store.rs), [`rust/app/src/pilot/connectors.rs`](../../rust/app/src/pilot/connectors.rs#L329), [`rust/app/src/pilot/cases.rs`](../../rust/app/src/pilot/cases.rs), [`rust/app/src/pilot/tests.rs`](../../rust/app/src/pilot/tests.rs)
  - **Technical Scope:**
    - Add `config_json` to `pilot_connectors` to store Checkmarx `edition` (`cxone` | `cxsast` | `sca`), optional `projectId`, `iamTokenUrl`, and `authFlow` (`bearer` | `oauth_client` calling `{IAM_Base_URL}/auth/realms/{tenant}/protocol/openid-connect/token` with credentials scrubbed).
    - Update `test_connector` & `fetch_ci_run` (`checkmarx`) to probe & fetch read-only results per edition (`GET /api/scans`, `GET /api/results/?scan-id=...&limit=100&offset=0`, `GET /api/sast-results`, or bounded `POST /api/sca/export/requests` + status poll + download) with bounded pagination (<= 100 findings, `body_limited` <= 2 MB) without triggering `POST /api/scans`.
    - Parse SAST & SCA fields into structured `metadata_json`: `ecosystem`, `packageName`, `installedVersion`, `fixedVersion`, `ruleId`, `severity`, `filePath`, `line`, `commitSha`.
    - Match SCA packages against local repo manifests (`package-lock.json`, `Cargo.lock`, `pom.xml`) when `case.repo_path` is set (`validate_repo_root`), flagging `matched` vs `version_mismatch` vs `not_found`.
    - Compute canonical `dedup_key` compatible with `import_sarif` so cross-source duplicates between Checkmarx API & imported SARIF 2.1.0 are linked/flagged cleanly.
  - **Acceptance Criteria (Given / When / Then):**
    - **Given** a `checkmarx` connector (`edition: "cxone"`) and mock server returning paginated SCA results for `lodash@4.17.20`, **When** `POST /api/cases/{id}/ci-run` executes against a case linked to a local repo with `package-lock.json`, **Then** `Evidence Item` stores structured `installedVersion`, `fixedVersion`, `lockfileMatch`, and skips duplicate re-insertion if the same `dedup_key` already arrived via SARIF.
  - **DoD:** Mock HTTP fixture tests for Checkmarx One, CxSAST, SCA lockfile match, and SARIF dedup pass in `cargo test`.

- [x] **`BE-TECH-04` `[P1]` Confluent Consumer Lag Summary, Schema Registry Subjects & Config Split (`#23`)**
  - **Dependencies:** `BE-TECH-02`
  - **Target Files:** [`rust/app/src/pilot/connectors.rs`](../../rust/app/src/pilot/connectors.rs#L609-L645), [`rust/app/src/store.rs`](../../rust/app/src/store.rs), [`rust/app/src/pilot/tests.rs`](../../rust/app/src/pilot/tests.rs)
  - **Technical Scope:**
    - Parse `config_json` for `confluent`: `mode` (`cloud` | `platform`), `clusterId`, `schemaRegistryUrl` (validated with `valid_url`), and optional `consoleUrl`.
    - Extend `GET /api/connectors/{id}/confluent-metadata` (read-only metadata only; zero record consumption endpoints) to return:
      1. `topics`: normalized name & partition count.
      2. `consumerGroups`: group ID, state, total/max lag (from Kafka REST v3 lag summary when `clusterId` provided, or graceful `partialStatus` if forbidden/unsupported).
      3. `schemas`: subjects & latest versions + compatibility from Schema Registry REST (`/subjects`, `/subjects/{sub}/versions/latest`) when `schemaRegistryUrl` is set.
    - Support optional `auth_type = "basic"` (`API Key:Secret`) alongside `bearer` via existing `apply_auth` + `ca_pem`.
  - **Acceptance Criteria (Given / When / Then):**
    - **Given** a Confluent connector with `baseUrl`, `clusterId`, and `schemaRegistryUrl`, **When** `GET /api/connectors/{id}/confluent-metadata` is called, **Then** it returns normalized `{ topics, consumerGroups, schemas, partialErrors }` without calling any message-consume API; **When** Schema Registry returns `403`, **Then** `topics` still returns `200` with `partialErrors.schemas` explaining the denial.
  - **DoD:** Mock server tests for Cloud & Platform metadata + partial failure pass in `cargo test`.

- [x] **`BE-TECH-05` `[P1]` Unified Jira Issue/JQL Read & Bitbucket/GHES Investigation Intake (`#21`)**
  - **Dependencies:** `BE-TECH-02`
  - **Target Files:** [`rust/app/src/pilot/mod.rs`](../../rust/app/src/pilot/mod.rs), [`rust/app/src/pilot/connectors.rs`](../../rust/app/src/pilot/connectors.rs#L510-L590), [`rust/app/src/scm/mod.rs`](../../rust/app/src/scm/mod.rs)
  - **Technical Scope:**
    - Add read-only Jira intake in `connectors::fetch_ci_run` (or dedicated `GET /api/connectors/{id}/jira/issue/{key}` & `POST /api/connectors/{id}/jira/search`) supporting `/rest/api/2/issue/{key}` and bounded JQL search (`maxResults <= 20`, fields allowlisted: `summary`, `status`, `assignee`, `priority`, `updated`).
    - Upgrade `bitbucket` and `ghes` handling inside `connectors::fetch_ci_run` (`connectors.rs:540-585`) from raw JSON text slice to structured PR/commit/branch summaries with `redact_for_user` + `scm::probe` consistency.
  - **Acceptance Criteria (Given / When / Then):**
    - **Given** a Jira DC connector (`authType: "bearer"` or `"basic"`), **When** fetching issue `PAY-412`, **Then** `Evidence Item` stores summary, status, assignee, issue URL, and redacted excerpt (no raw token leakage).
  - **DoD:** Regression tests in `pilot/tests.rs` pass for Jira issue fetch, Bitbucket PR intake, and GHES PR intake.

- [x] **`BE-TECH-06` `[P2]` Fix PostgreSQL Multi-Schema Introspection (`databases.rs`)**
  - **Dependencies:** None
  - **Target Files:** [`rust/app/src/databases.rs`](../../rust/app/src/databases.rs#L585-L700), [`rust/app/src/tests.rs`](../../rust/app/src/tests.rs)
  - **Technical Scope:**
    - Replace hardcoded `table_schema = 'public'` in PostgreSQL table & column queries with `table_schema NOT IN ('pg_catalog', 'information_schema')` and return `{ schema, name }` (plus optional `?schema=...` filter) so non-`public` schemas appear accurately in DB explorer & autocomplete.
    - Keep `single_statement` guard, `1000`-row cap, `BEGIN READ ONLY` enforcement when `readOnly: true`, and `redact()` on `query_history`.
  - **Acceptance Criteria (Given / When / Then):**
    - **Given** a PostgreSQL connection containing tables in schema `billing`, **When** `GET /api/databases/{id}/schema/{database}` is requested, **Then** tables in `billing` and `public` are returned with explicit `schema` metadata and columns resolve for `billing.invoices`.
  - **DoD:** Unit/integration tests in `rust/app/src/` verify non-`public` schema query builder & identifier quoting.

- [x] **`BE-TECH-07` `[P2]` MCP `2025-11-25` Cursor/isError Compliance, `allowed_repo_roots` Policy & Guarded `stdio` Decision Gate (`#20`, `#24`)**
  - **Dependencies:** ADR-001, `BE-TECH-02`
  - **Target Files:** [`rust/app/src/pilot/policies.rs`](../../rust/app/src/pilot/policies.rs), [`rust/app/src/pilot/git_apply.rs`](../../rust/app/src/pilot/git_apply.rs), [`rust/app/src/pilot/mcp.rs`](../../rust/app/src/pilot/mcp.rs#L172)
  - **Technical Scope:**
    - Support `params.cursor` / `result.nextCursor` pagination (capped at `10` pages / `200` tools) inside `probe_mcp` (`tools/list`), and parse `result.isError` + `result.content[]` + `result.structuredContent` cleanly in `call_mcp_tool` per MCP `2025-11-25`.
    - Add optional `allowedRepoRoots: string[]` in `user_policies`: when non-empty, `validate_repo_root` and `board` reject any checkout path outside the user's configured workspace roots.
    - Keep `mcp.rs` Streamable HTTP default; only if pilot specifically requires local `stdio` MCP tool bridge, implement behind explicit `MULTIPLEXITY_ALLOW_MCP_STDIO=1` + allowlisted executable path + minimal clean env (`env_clear()` + explicit `PATH`) + strict process timeout (`kill_on_drop(true)`).
  - **Acceptance Criteria (Given / When / Then):**
    - **Given** `allowedRepoRoots: ["C:/Users/dev/repos"]`, **When** `POST /api/workspace/git/inspect` receives `C:/Windows/System32`, **Then** backend rejects with `403`.
  - **DoD:** Policy enforcement unit tests in `pilot/tests.rs` pass + `cargo clippy --all-targets -- -D warnings` clean.

## Phase 2 — Chat Workspace Tabs

- [X] **`BE-TECH-08` `[P1]` Serve read-only local Changes for an eligible Chat project**
  - **Dependencies** — Existing local checkout authorization and the [workspace tabs contract](chat-workspace-tabs.md#4-be--fe-contract-checkpoints).
  - **Target Files** — [Chat router](../../rust/app/src/ai.rs) and [read-only Changes handler](../../rust/app/src/ai/changes.rs).
  - **Technical Scope** — Resolve conversation ownership and a policy-approved project checkout. Add bounded staged/unstaged summaries and revision-bound per-file diffs. Represent binary, renamed, and truncated changes without expanding read scope.
  - **Acceptance Criteria (Given / When / Then)** — **Given** an approved checkout with staged and unstaged edits, **When** the appropriate read endpoint is requested, **Then** it returns only the requested scope. Foreign conversations and unapproved roots are rejected, and a stale revision prompts refresh.
  - **DoD** — Rust tests for owner isolation, policy denial, stable snapshots, bounded data, and unchanged Git state.
  - **Evidence** — `6089888` and the passing Rust case `tracked_changes_are_scoped_read_only_and_revision_bound`. [Phase 2 verification](chat-workspace-tabs.md#7-phase-2-implementation)

- [X] **`BE-TECH-09` `[P2]` Bind a Side chat to an authorized parent conversation**
  - **Dependencies** — Existing runtime-bound Chat history and the [workspace tabs contract](chat-workspace-tabs.md#4-be--fe-contract-checkpoints).
  - **Target Files** — [Chat handlers](../../rust/app/src/ai.rs), [Side chat admission](../../rust/app/src/ai/side_chat.rs), and [SQLite schema](../../rust/app/src/schema.sql).
  - **Technical Scope** — Create an independent child with an authorized parent and optional explicit excerpt metadata. Derive runtime and owner server-side. Preserve the existing per-user active operation limit and reject cancel attempts for another active conversation.
  - **Acceptance Criteria (Given / When / Then)** — **Given** a running parent turn, **When** a user opens Side chat, **Then** they can prepare a separate draft and the backend continues to enforce admission for Send.
  - **DoD** — Rust tests for foreign and archived parents, isolated history, concurrent Send, and targeted cancellation.
  - **Evidence** — `19c74f4` and the passing Rust case `side_chat_inherits_runtime_without_copying_history_or_cancelling_another_turn`. [Phase 3 implementation](chat-workspace-tabs.md#8-phase-3-implementation)
