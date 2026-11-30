# Database Design & Data Lifecycle — Multiplexity (`0.3.0`)

> **Storage Engine:** SQLite 3 (WAL mode, `PRAGMA foreign_keys = ON`) + AES-256-GCM field-level encryption (master key in Windows Credential Manager via `keyring-id`)  
> **Primary Sources:** [`rust/app/src/schema.sql`](../../rust/app/src/schema.sql), [`rust/app/src/store.rs`](../../rust/app/src/store.rs), [`rust/app/src/databases.rs`](../../rust/app/src/databases.rs)

---

## 1. Entity-Relationship Diagram (SQLite Domain Model)

```mermaid
erDiagram
    users ||--o{ rust_sessions : owns
    users ||--o{ vms : owns
    users ||--o{ database_connections : owns
    users ||--o{ kong_connections : owns
    users ||--o{ openshift_clusters : owns
    users ||--o{ snippets : owns
    users ||--o{ ui_preferences : configures
    users ||--o{ ai_projects : owns
    users ||--o{ ai_conversations : owns
    users ||--o{ artifact_versions : saves
    users ||--|| user_policies : enforces
    users ||--o{ pilot_connectors : configures
    users ||--o{ mcp_servers : registers
    users ||--o{ evidence_cases : investigates
    users ||--o{ operation_receipts : audits
    users ||--o{ ai_provider_profiles : owns
    users ||--o{ board_roles : defines
    users ||--o{ boards : manages

    vms ||--o| vm_status : tracks
    vms ||--o{ database_connections : tunnels
    database_connections ||--o{ query_history : logs
    ai_conversations ||--o{ ai_chat_messages : contains
    evidence_cases ||--o{ evidence_items : collects
    evidence_cases ||--o{ jira_drafts : produces
    boards ||--o{ board_stages : orders
    board_roles ||--o{ board_stages : assigns
    boards ||--o{ board_cards : contains
    board_stages ||--o{ board_cards : holds
    board_cards ||--o{ board_card_runs : executes
```

---

## 2. Table Ownership, Constraints & Encryption Controls

### A. Core Auth, Secrets & User Workspace

| Table | PK & Scoping | Encrypted / Sensitive Fields | Constraints / Invariants | Source Reference |
| :--- | :--- | :--- | :--- | :--- |
| `users` | `id`, `username UNIQUE` | `password_hash` (bcrypt cost 12) | `auth_version` added via migration (`0`) | [`schema.sql`](../../rust/app/src/schema.sql#L24-L30), [`store.rs`](../../rust/app/src/store.rs#L57) |
| `rust_sessions` | `token_hash` (SHA-256), `user_id` FK | Session token never stored in plaintext | `expires`, `INDEX rust_session_expiry(expires)` | [`store.rs`](../../rust/app/src/store.rs#L94) |
| `snippets` | `id`, `user_id` | `ciphertext`, `iv`, `auth_tag` (AES-256-GCM) | `kind IN ('credential','path','script')` | [`schema.sql`](../../rust/app/src/schema.sql#L2-L11) |
| `ui_preferences` | `(user_id, scope)` | `value` JSON | `core.rs` allowlists known scopes (`vm-cards`, `service-cards:*`, `infra-nav`) | [`schema.sql`](../../rust/app/src/schema.sql#L17-L22), [`core.rs`](../../rust/app/src/core.rs) |
| `artifact_versions` | `id`, `user_id` | `content`, `hash` | `INDEX (user_id, name, created_at)` | [`schema.sql`](../../rust/app/src/schema.sql#L106-L114) |

### B. Infrastructure & Connections

| Table | PK & Scoping | Encrypted / Sensitive Fields | Constraints / Notes | Source Reference |
| :--- | :--- | :--- | :--- | :--- |
| `vms` | `id`, `user_id` (migrated) | `encrypted_password`, `private_key_encrypted`, `passphrase_encrypted` (+ IV/tag) | `auth_type` default `'password'`; TOFU SHA-256 host keys stored in separate file/table flow | [`schema.sql`](../../rust/app/src/schema.sql#L33-L44), [`store.rs`](../../rust/app/src/store.rs#L60-L67) |
| `database_connections` | `id`, `user_id` (migrated) | `encrypted_password` (+ IV/tag) | `db_type IN ('mysql','postgresql','mariadb')`, `ssl_mode` migrated | [`schema.sql`](../../rust/app/src/schema.sql#L141-L154), [`store.rs`](../../rust/app/src/store.rs#L69-L73) |
| `query_history` | `id`, `connection_id` FK | `query_text` (redacted before insert) | `status IN ('success','error')`, `INDEX idx_query_history_connection(connection_id, executed_at DESC)` | [`schema.sql`](../../rust/app/src/schema.sql#L157-L171) |
| `openshift_clusters` | `id`, `user_id` | `token_encrypted` (+ IV/tag), `ca_pem` | `auth_type IN ('oauth_password','token')`, `insecure_tls` default `1` in legacy DDL (API defaults `false`) | [`schema.sql`](../../rust/app/src/schema.sql#L184-L202), [`store.rs`](../../rust/app/src/store.rs#L74) |
| `kong_connections` | `user_id` PK | `token_encrypted` (+ IV/tag) | One record per user | [`schema.sql`](../../rust/app/src/schema.sql#L75-L81) |

### C. Pilot Investigation, Policy, MCP & Work Board

| Table | PK & Scoping | Constraints & Indexes | Known Gap / Required Change | Source Reference |
| :--- | :--- | :--- | :--- | :--- |
| `evidence_cases` | `id`, `user_id` | `INDEX (user_id, updated_at DESC)` | Complete | [`store.rs`](../../rust/app/src/store.rs#L96-L109) |
| `evidence_items` | `id`, `case_id` FK, `user_id` | `source_type IN ('openshift_log','sarif','ci_run','note')`, `INDEX (case_id, user_id, created_at DESC)` | Add unique/indexed `(case_id, user_id, dedup_key)` lookup for fast Checkmarx/SARIF cross-source dedup (`BE-TECH-03`) | [`store.rs`](../../rust/app/src/store.rs#L110-L126) |
| `pilot_connectors` | `id`, `user_id` | `kind IN ('bamboo','sonarqube','jira','bitbucket','ghes','checkmarx','confluent')`, `ghes_ca_pem` | Add `secondary_url` / `config_json` for Checkmarx edition (`cxone`/`cxsast`/`sca`) & Confluent Schema Registry URL (`BE-TECH-03`, `BE-TECH-04`) | [`store.rs`](../../rust/app/src/store.rs#L127-L144) |
| `mcp_servers` | `id`, `user_id` | `transport IN ('stdio','http')`, `ca_pem`, `tools_json` | `save_mcp` restricts runtime to `'http'` unless opt-in `stdio` sandbox enabled | [`store.rs`](../../rust/app/src/store.rs#L153-L168) |
| `user_policies` | `user_id` PK | `allowed_nonprod_envs`, `custom_redaction_patterns`, `max_ai_payload_chars`, `allowed_test_commands` | Optional `allowed_repo_roots` column for workspace git allowlist (`BE-TECH-07`) | [`store.rs`](../../rust/app/src/store.rs#L145-L152) |
| `jira_drafts` | `id`, `case_id` FK, `user_id` | `idempotency_key`, `status`, `issue_key` | Complete | [`store.rs`](../../rust/app/src/store.rs#L169-L182) |
| `operation_receipts` | `id`, `user_id` | `status IN ('success','denied','timeout','unknown')`, `INDEX (user_id, created_at DESC)` | Add index on `(user_id, environment, status, created_at DESC)` if activity volume grows | [`store.rs`](../../rust/app/src/store.rs#L183-L200) |
| `ai_provider_profiles`, `board_roles`, `boards`, `board_stages`, `board_cards`, `board_card_runs` | `user_id` scoped | `UNIQUE(board_id, issue_key)`, `priority IN ('low','medium','high','urgent')`, run `status` CHECK constraint | Complete in `store.rs` | [`store.rs`](../../rust/app/src/store.rs) |
| **`ai_connections` / `ai_settings`** | **GLOBAL PK (`provider` / `'default'`)** | **NO `user_id` COLUMN** | **CRITICAL GAP (`S2-3`):** Shared across local accounts; requires expand-and-contract migration to per-user scoping (`BE-TECH-01`) | [`schema.sql`](../../rust/app/src/schema.sql#L64-L72), [`schema.sql`](../../rust/app/src/schema.sql#L126-L136) |

---

## 3. Required Schema & Query Fixes (Expand-and-Contract Plan)

### Migration 1 — `ai_connections` User Isolation (`BE-TECH-01`)
1. **Expand:** Create `ai_connections_v2(user_id TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL DEFAULT '', api_key_encrypted TEXT NOT NULL DEFAULT '', api_key_iv TEXT NOT NULL DEFAULT '', api_key_auth_tag TEXT NOT NULL DEFAULT '', cli_path TEXT NOT NULL DEFAULT '', endpoint TEXT NOT NULL DEFAULT '', profile_json TEXT NOT NULL DEFAULT '{}', updated_at DATETIME DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (user_id, provider))`.
2. **Backfill:** On first migration, copy existing global rows to every existing row in `users` (or single existing owner if `users` has 1 row) so zero single-user workspaces break on upgrade.
3. **Contract:** Switch `ai/settings.rs` queries to filter `WHERE user_id=?`, remove global fallback reads from `ai_settings`, and drop `ai_connections_old` only after verification.

### Migration 2 — Connector Extension Metadata (`BE-TECH-03`, `BE-TECH-04`)
- Add `config_json TEXT NOT NULL DEFAULT '{}'` to `pilot_connectors` (via `PRAGMA table_info('pilot_connectors')` idempotent guard):
  - **Checkmarx:** `{"edition":"cxone"|"cxsast"|"sca","projectId":"...","authFlow":"bearer"|"oauth_client","tokenUrl":"..."}`
  - **Confluent:** `{"mode":"cloud"|"platform","clusterId":"...","schemaRegistryUrl":"https://...","consoleUrl":"https://..."}`
- Avoid breaking existing `pilot_connectors` callers (`config_json` defaults to `'{}'`).

### Migration 3 — PostgreSQL Non-`public` Schema Introspection (`BE-TECH-06`)
- Currently [`rust/app/src/databases.rs`](../../rust/app/src/databases.rs#L606) hardcodes `table_schema = 'public'` in `information_schema.tables` and `information_schema.columns`.
- Update queries to accept optional `schema` filter or return non-system schemas (`table_schema NOT IN ('pg_catalog', 'information_schema')`) with `schema.table` qualification (`SELECT table_schema, table_name ...`) so PostgreSQL teams working in microservice schemas (`orders`, `billing`, etc.) see their tables and columns.
