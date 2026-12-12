# API Specification & Contract — Multiplexity (`0.3.0`)

> **Transport & Security Baseline (`rust/app/src/lib.rs`, `auth.rs`):**  
> - **Bind:** `127.0.0.1:PORT` loopback HTTP + Socket.IO (`/api/socketio`)  
> - **AuthN:** Cookie `HttpOnly; SameSite=Lax; Max-Age=28800`, strict `Host` & `Origin` middleware (`check_origin`), constant-time CSRF (`ct_eq`) on `/api/auth/*`, `DefaultBodyLimit` = `12 MB`.  
> - **Error Taxonomy (Current + RFC 9457 Target Alignment):**  
>   - Current Rust `AppError` returns `{"error": "<sanitized message>"}` with semantic HTTP status (`400`, `401`, `403`, `404`, `409`, `410`, `412`, `428`, `429`, `500`).  
>   - Evidence writes redact free-text content, source values, and structured metadata using the account policy. Case reads also filter text values in existing rows.
> - **Rule for New/Updated Endpoints (`BE-TECH-01..07`):** Preserve `"error"` string for backward compatibility while optionally adding RFC 9457 fields (`status`, `title`, `detail`, `code`) without leaking internal SQL/tokens.

---

## 1. Existing Implemented Endpoint Inventory (`rust/app/src/`)

| Domain | Router Module | Endpoints | Auth & Guardrails |
| :--- | :--- | :--- | :--- |
| **Auth & Health** | `auth.rs`, `lib.rs` | `GET /api/health`, `GET /api/auth/csrf`, `POST /api/auth/callback/credentials`, `ANY /api/auth/{action}` (`session`, `login`, `setup`, `desktop-setup`, `signout`, `hello` -> `410`) | Rate limit `20/900s`, Hello blocked `410` |
| **Account, Prefs, Workspace** | `core.rs` | `GET/POST /api/account`, `GET/PUT /api/preferences`, `GET/PUT /api/appearance`, `GET/POST/DELETE /api/snippets`, `GET/POST /api/artifacts`, `POST /api/external/open` | `core.rs` scope allowlist, artifact symlink/path check, external URL IP/scheme guard |
| **AI Chat & Settings** | `ai.rs` | `GET/POST/PATCH/DELETE /api/ai/settings`, `POST /api/ai/detect\|probe\|connect`, `GET /api/ai/models`, `GET/POST/PATCH/DELETE /api/ai/projects`, `GET /api/ai/projects/folders`, `GET/POST/PATCH/DELETE /api/ai/conversations`, `POST /api/ai/conversations/fork`, `GET/POST/DELETE /api/ai/chat`, `POST /api/ai/chat/cancel`, `POST /api/ai/analyze`, `POST /api/ai/preview` | SSE streaming, `redact_for_user`, `Operation` lock; **Delta (`BE-TECH-01`):** add `user_id` scoping on `ai_connections`/`ai_settings` |
| **VMs & SSH** | `machines.rs`, `sockets.rs` | CRUD `/api/vms`, `/status`, `/resources`, `/services`, `/services/logs`, `/services/test-port`, `/services/git`, `/files/list\|read` (service actions, config saves and `git pull` go through `POST /api/ops/execute`, see 2.F), `/projects`, `/logs/{project}`, `/logs/{project}/search\|{file}`; Socket.IO PTY | `user_id` scoped, TOFU SHA-256 host key pinning, optional key/passphrase auth. A change of VM `environment` is written to Activity as `env_relabel` |
| **Databases** | `databases.rs`, `tunnel.rs` | CRUD `/api/databases`, `/connect\|disconnect\|status`, `POST /query`, `GET /history`, `POST /export`, `GET /schema`, `GET /schema/{database}`, `GET /schema/{database}/{table}` | Per-connection stored `readOnly` (default `true`) and `environment` (see 2.G), `single_statement` guard, `1000` rows max; **Delta (`BE-TECH-06`):** non-`public` PG schemas |
| **Infra (Kong / OpenShift)** | `integrations.rs` | `GET/PUT /api/konga`, `GET/PUT/DELETE /api/openshift` (+ `entity=clusters\|events\|pods\|deployments\|configmaps\|services\|routes`), Pod Exec WS `ocp:exec:*`. Kong and OpenShift mutations are not served here; they use `POST /api/ops/*` (2.F) | `valid_url` SSRF check, default `insecureTls = false`; pod exec needs a non-production `environment` on the cluster and writes one `ocp_exec` receipt per session |
| **SCM Review** | `scm/mod.rs` | `GET /api/scm/profile`, `POST /api/scm/resolve`, `GET /api/scm/queue`, `GET /api/scm/pulls/{owner}/{repo}/{number}/{section}`, `POST .../open\|workspace`, `POST /api/scm/review/preview\|analyze` | GHES + Bitbucket DC read-only + CA PEM |
| **Work Board** | `board/mod.rs` | `GET/POST /api/ai/profiles`, `DELETE /api/ai/profiles/{id}`, `GET/POST/PATCH/DELETE /api/board-roles`, `/api/boards`, `PUT /api/boards/{id}/stages`, `GET/POST /api/boards/{id}/cards`, `PATCH/DELETE /api/board-cards/{id}`, `POST /api/board-cards/{id}/transition\|run`, `POST /api/board-runs/{run_id}/approve\|cancel` | `user_id` scoped, stage delete `409`, `linkedCaseId` ownership check, isolated git worktree runs |
| **Pilot Ops, Git, Cases, Policies** | `pilot/mod.rs` | `/api/cases*` (incl. `POST /api/cases/{id}/restart/preview\|execute`, `DELETE /api/cases/{id}/evidence/{item_id}`), `/api/ops/preview\|execute`, `/api/activity`, `/api/workspace/git/*` (incl. `apply-diff`), `/api/connectors*` (incl. `GET /api/connectors/{id}/jira/issue/{key}`), `/api/policies`, `/api/mcp*` | `WorktreeGuard`, symlink `120000` rejection, `60s` timeout, non-prod policy check, SSRF `valid_url` |
| **Library & Skills** | `library/mod.rs` | `GET /api/library/apps`, `PATCH /api/library/apps/{id}`, `GET/PATCH /api/library/skill*` | Account-scoped app & skill visibility; skills at `GET /api/library/skills` |

### Chat workspace tools

| Operation | Implemented request and response | Scope and errors |
| :--- | :--- | :--- |
| Changes summary | `GET /api/ai/conversations/{id}/changes` with optional `scope=staged` or `scope=unstaged` (default). Returns `revision`, `project`, `branch`, `head`, `files`, and `truncated`. | The server resolves the owned conversation's saved local project, requires local runtime eligibility, and checks the checkout against configured Git workspace roots. Up to 200 tracked files and a 4 MiB capture. An ineligible or disallowed checkout returns an error. |
| Changes patch page | The same `GET` takes `scope`, a zero-based `file` index from `files`, the summary's `revision`, and optional byte `offset`. Returns `revision`, `path`, a redacted `patch`, and nullable `nextOffset`. | Pages read up to 48 KiB from the captured patch. `409` signals a stale revision or clipped capture. `404` signals a missing or unavailable file patch. |
| Side chat | `GET /api/ai/conversations/{id}/side-chat` returns `parentTitle`, `conversation` (nullable), and `messages`, with `excerpt` when a child exists. `POST` idempotently creates the child and returns the same detail. It accepts `{}` or `{"excerpt":{"messageId":123,"text":"Selected text"}}`. | The parent must be an owned, unarchived primary conversation. The child inherits project and runtime. Any excerpt must match a parent message, is limited to 4,000 characters, and is redacted before storage. Send uses the child `conversationId` on `POST /api/ai/chat`. |
| Chat cancellation | `POST /api/ai/chat/cancel?conversation={id}` returns `success` and `cancelled`. | The caller's active turn must match the requested conversation. Cancelling a Side chat requires its ID. Untargeted legacy cancellation applies to primary turns. |
| Artifact preview | `GET /api/artifacts?name={name}&conversation={id}` reads the output. Add `download=1` to download it. | The output must be referenced in assistant metadata on the owned conversation. Existing workspace artifact requests may omit `conversation`. |
| Terminal SSH | The authenticated `/api/socketio` client sends `terminal:open` on Connect. The server emits `terminal:ready` after PTY setup. Input, output, and close use the existing terminal events. | The connection uses the caller's saved VM and the existing SSH host-key checks. The embedded client closes its session when the pane is hidden, switched away, or unmounted. |

Implementation and verification are recorded in the [Chat workspace tabs delivery document](chat-workspace-tabs.md#10-cross-phase-verification).

---

## 2. Contract-First Specifications for Open Backlog & Audit Deltas

### A. Checkmarx Connector & Lockfile Mapping (`#22` -> `BE-TECH-03`, `FE-TECH-03`)

Verified external upstream documentation ([`checkmarx.stoplight.io`](https://checkmarx.stoplight.io/docs/checkmarx-one-api-reference-guide/r7c7qx4hojho2-checkmarx-one-api-endpoints-summary) linked from `docs.checkmarx.com`):
- **Checkmarx One Regional AST URLs:** `https://ast.checkmarx.net` (US), `us.ast.checkmarx.net`, `eu.ast.checkmarx.net`, `eu-2.ast.checkmarx.net`, `deu.ast.checkmarx.net`, `anz.ast.checkmarx.net`, `ind.ast.checkmarx.net`, `sng.ast.checkmarx.net`, `mea.ast.checkmarx.net`, `gov-il.ast.checkmarx.net`.
- **Checkmarx One IAM Token Endpoint (OAuth Client Flow):** `POST {IAM_Base_URL}/auth/realms/{tenant_account_name}/protocol/openid-connect/token` (`us`/`eu`/`eu-2`/`deu`/`anz`/`ind`/`sng`/`mea.iam.checkmarx.net`).
- **Read-Only Upstream Paths:**
  - Scans: `GET /api/scans`, `GET /api/scans/{id}`
  - Results: `GET /api/results/?scan-id={id}&limit=100&offset=0`, `GET /api/sast-results`, `GET /api/scan-summary`
  - SCA Export (when needed): `POST /api/sca/export/requests` (`202` + `exportId`), `GET /api/sca/export/requests?exportId=...`, `GET /api/sca/export/requests/{exportId}/download`

#### `POST /api/connectors` (`kind: "checkmarx"`) Request Extension
```json
{
  "kind": "checkmarx",
  "label": "Checkmarx Prod AST",
  "baseUrl": "https://sng.ast.checkmarx.net",
  "authType": "bearer",
  "token": "<PAT or OAuth client_id:client_secret>",
  "caPem": "<optional PEM>",
  "insecureTls": false,
  "configJson": {
    "edition": "cxone",
    "projectId": "optional-project-uuid",
    "authFlow": "bearer",
    "iamTokenUrl": "https://sng.iam.checkmarx.net/auth/realms/<tenant>/protocol/openid-connect/token"
  }
}
```
- **Validation:** Reject unsupported `edition` (must be `"cxone" | "cxsast" | "sca"`), validate `baseUrl` & `iamTokenUrl` with SSRF guard (`valid_url` + DNS check), never execute `POST /api/scans` (strictly read-only).

#### `lockfileMatch` enum (one definition for API, UI and this document)

| Value | Meaning | UI pill |
| :--- | :--- | :--- |
| `matched` | The case repo's lockfile has the package at the installed version. | success, check icon, `Matched (<lockfilePath>)` |
| `version_mismatch` | The package is in the lockfile at another version. | warning, warning icon, `Version mismatch (<lockfilePath>)` |
| `not_found` | A lockfile exists but does not list the package. | warning, warning icon, `Not in lockfile` |
| `null` | No local repo is linked or no lockfile was read. | neutral, info icon, `No Local Repo Linked` |

#### `POST /api/cases/{caseId}/ci-run` (`kind: "checkmarx"`) Response Schema
```json
{
  "itemId": "uuid",
  "sourceUrl": "https://sng.ast.checkmarx.net/api/results/?scan-id=scan-123&limit=100&offset=0",
  "duplicatesSkipped": 2,
  "metadata": {
    "kind": "checkmarx",
    "edition": "cxone",
    "runKey": "scan-123",
    "commitSha": "9f86d08",
    "summary": { "critical": 0, "high": 2, "medium": 5, "low": 1 },
    "findings": [
      {
        "findingId": "cx-sca-1",
        "scanner": "sca",
        "severity": "high",
        "ruleId": "CVE-2021-23337",
        "ecosystem": "npm",
        "packageName": "lodash",
        "installedVersion": "4.17.20",
        "fixedVersion": "4.17.21",
        "lockfileMatch": "matched",
        "lockfilePath": "package-lock.json",
        "dedupKey": "sha256:...",
        "sarifMatchItemId": null
      }
    ]
  }
}
```

---

### B. Confluent Metadata Extension (`#23` -> `BE-TECH-04`, `FE-TECH-02`)

#### `POST /api/connectors` (`kind: "confluent"`) Extension
```json
{
  "kind": "confluent",
  "label": "Payments Kafka",
  "baseUrl": "https://pkc-xxxx.ap-southeast-1.aws.confluent.cloud",
  "authType": "basic",
  "token": "<api_key:api_secret or bearer>",
  "configJson": {
    "mode": "cloud",
    "clusterId": "lkc-12345",
    "schemaRegistryUrl": "https://psrc-xxxx.ap-southeast-1.aws.confluent.cloud",
    "consoleUrl": "https://confluent.cloud/environments/..."
  }
}
```

#### `GET /api/connectors/{id}/confluent-metadata` Response Schema
```json
{
  "connectorId": "uuid",
  "mode": "cloud",
  "readOnly": true,
  "topics": [
    { "name": "orders.created", "partitionsCount": 12 }
  ],
  "consumerGroups": [
    {
      "groupId": "billing-consumer",
      "state": "STABLE",
      "totalLag": 1420,
      "maxLag": 950
    }
  ],
  "schemas": [
    {
      "subject": "orders.created-value",
      "latestVersion": 4,
      "schemaType": "AVRO",
      "compatibility": "BACKWARD"
    }
  ],
  "partialErrors": {
    "topics": null,
    "consumerGroups": null,
    "schemas": "HTTP 403 from Schema Registry (topics and lag loaded cleanly)"
  }
}
```
- **Unavailable lag:** A missing or invalid group metric is returned as `null`. The endpoint reports `partialErrors.consumerGroups` and retains the group and available metadata.
- **Invariant:** Zero calls to `/consumers/*/records` or any message payload consumption API. Partial upstream failures populate `partialErrors.<section>` instead of failing the whole request if `topics` succeeds.

---

### C. MCP Read-Only Tool Execution Contract (`#24` -> `FE-TECH-01`, `BE-TECH-07`)

Verified external specification (`https://modelcontextprotocol.io/specification/2025-11-25/server/tools`):
- **Capabilities:** `initialize` + `notifications/initialized`, headers `Accept: application/json, text/event-stream`, `MCP-Protocol-Version: 2025-11-25`, `MCP-Session-Id`.
- **`tools/list` Pagination (`BE-TECH-07`):** Loop `params.cursor` -> `result.nextCursor` (bounded to max `10` pages / `200` tools) during `POST /api/mcp/{id}/probe`.
- **`POST /api/mcp/{id}/call` Request & Response (`call_mcp_tool` in `pilot/mcp.rs`):**
```json
// Request
{
  "tool": "smoke_inspect",
  "arguments": { "service": "checkout", "env": "staging" },
  "confirmed": true
}

// Response 200 OK
{
  "tool": "smoke_inspect",
  "isError": false,
  "output": "<redact_for_user text content>",
  "structuredContent": null,
  "truncated": false,
  "readOnly": true
}
```
- **Read-only eligibility:** Listed tools expose an application-computed `readOnly` flag. Execution requires a uniquely named probed tool with `annotations.readOnlyHint: true` and no conflicting destructive hint. Re-probe existing servers to refresh annotations. The caller confirms that the configured server is trusted and its upstream credentials are read-only. The upstream server enforces those credentials.
- **Error Responses:**
  - `403 Forbidden` for a probed tool with missing, conflicting, or ambiguous read-only metadata.
  - `428 Precondition Required` if `confirmed !== true`.
  - `400 Bad Request` if `tool` is not in probed `tools_json`, server disabled, `transport != "http"` (unless opt-in `stdio`), or HTTP protocol error.
  - `200 OK` with `"isError": true` when the MCP server returns a tool-level error (`result.isError: true`), scrubbed via `redact_for_user`.
- **Receipt:** every executed call writes one Activity receipt: `action_type: "mcp_call"`, `cluster_id` = server id, `cluster_label` = server label, `workload_name` = tool, `workload_kind: "MCP read-only"`, `status` `success` or `unknown` (tool error). Arguments and output are not stored.

---

### D. Jira Read & SCM Investigation (`#21` -> `BE-TECH-05`, `FE-TECH-04`)

- `POST /api/connectors/{id}/jira/search` (`{"jql": "...", "issueKey": "PAY-412"}`):
  - Queries `{baseUrl}/rest/api/2/issue/{key}` (or `/rest/api/2/search` capped `maxResults <= 20`).
  - Returns normalized `{ issues: [{ key, summary, status, assignee, priority, updatedAt, url }] }`, sanitized & scrubbed via `redact_for_user`.
- `POST /api/cases/{caseId}/ci-run` (`kind: "bitbucket" | "ghes"`):
  - Returns parsed `{ prNumber, title, state, sourceBranch, targetBranch, commitSha, author, url }` inside `metadata` + readable redacted excerpt instead of raw JSON dump.

---

### E. PostgreSQL Multi-Schema Introspection (`BE-TECH-06`, `FE-TECH-05`)

- `GET /api/databases/{id}/schema/{database}?schema=<optional>`:
  - PostgreSQL returns `{ "tables": [{ "schema": "billing", "name": "invoices" }, ...] }` excluding `pg_catalog` and `information_schema` (`MySQL`/`MariaDB` continue returning schema/database-scoped tables cleanly with optional `"schema"` field).
- `GET /api/databases/{id}/schema/{database}/{table}?schema=<optional>`:
  - Uses explicit `table_schema = $1 AND table_name = $2` (defaulting to `'public'` when omitted for PG backward compatibility).

---

### F. Controlled Operations: preview, execute, restart, receipts (`FR-OPS-01`)

All mutations of a VM, Kong or OpenShift target go through these endpoints. There is no other mutation route: `POST/PATCH/DELETE /api/konga`, `POST /api/openshift` and `POST /api/vms/{id}/services/git-pull` were removed (`405`/`404`).

**Environment source.** The API reads `environment` from the stored target row (`vms`, `openshift_clusters`, `kong_connections`). A client-sent `environment` is ignored. The label is advisory, because the same user can edit it. Each change is written to Activity as `env_relabel` with the old and new value.

**Policy.** A target is allowed only when its stored environment is non-empty, is not production (`is_prod_env`), and is in `allowedNonprodEnvs` (Settings → Policies). `is_prod_env` splits the value on non-alphanumerics and matches whole tokens `prod`, `production`, `prd`, `live`, with an optional `pre` prefix and trailing digits (`preprod`, `prod-1`). `nonprod` and `product` are not production; `non-prod` and `nonprod-prod` are, on purpose. Denials return `403` with a reason that tells the cases apart:

| Case | Reason starts with |
| :--- | :--- |
| Empty or whitespace environment | `This target has no Environment label. Set Environment on the target ...` |
| Production | `Production target (<env>) is blocked.` |
| Not in allowed list | `Environment "<env>" is not in the allowed list in Settings → Policies.` |

#### `POST /api/ops/preview`
Request: `{ opType, target, vmId?, clusterId?, clusterLabel?, namespace?, kind?, method?, action?, payload?, summary?, diffPreview? }`. `opType` is one of `vm_service`, `vm_config`, `vm_git_pull`, `kong_mutate`, `ocp_rollout`, `ocp_configmap`. `vmId` is required for `vm_*`, `clusterId` for `ocp_*` (`400` otherwise).
Response `200`:
```json
{
  "previewToken": "<single-use, 300 s>",
  "preview": {
    "opType": "ocp_rollout", "clusterId": "c1", "clusterLabel": "stored label", "namespace": "orders",
    "kind": "Deployment", "target": "api", "environment": "staging", "action": "update",
    "isProd": false, "policyAllowed": true, "impact": "..."
  }
}
```
A blocked target never gets a `200` preview: the API answers `403` `{ "error": reason }` first. `isProd` and `policyAllowed` are classifications from the API; the UI must not derive them. `clusterLabel` always comes from storage (`Kong` for Kong).

#### `POST /api/ops/execute`
Request: the same body as the preview plus `previewToken` (and optional `caseId`). The token is single-use, expires after 300 s and is bound to the user, `opType`, `target`, the stored environment, and a SHA-256 of the normalized request: `target`, `vmId`, `clusterId`, `namespace`, `kind`, `method` (default `PATCH` for Kong) and `payload` (keys sorted). Labels, `summary` and `diffPreview` are not part of the hash. Changing any bound field after the preview returns `403 A valid preview is required before execute.`
Responses:
- `200` `{ "receipt": {...}, "result": {...}, "success": true|false }`.
- `403` policy denial `{ "error": reason, "reason": reason, "status": "denied", "receiptId": "<uuid>" }`. A denied receipt is stored.
- `403` `{ "error": "A valid preview is required before execute." }` for a missing, expired, reused or mismatched token. No receipt.
- `400` unknown `opType` or missing target fields.

`vm_git_pull` request: `{ opType: "vm_git_pull", vmId, target: "<path>", payload: { path: "<path>" } }`; it runs `git pull --ff-only` in `path`.

#### `POST /api/cases/{id}/restart/preview` and `/restart/execute`
Preview request: `{ clusterId, namespace, workload, kind?: "Deployment" | "DeploymentConfig", clusterLabel? }`. `clusterId` is required (`400` when empty); the environment is read from that cluster. Response: `{ previewToken, preview: { caseId, clusterId, cluster, namespace, workload, kind, environment, isProd, policyAllowed, impact } }`.
Execute request: the same fields plus `previewToken`. The token is bound to case, cluster, namespace, workload and kind. Responses: `200 { receipt }`, `403` denial with `receiptId`, `403` for an invalid token. The FE does not send `environment`.

#### Receipt (`operation_receipts`, `GET /api/activity`)
`id, case_id, actor, action_type, cluster_id, cluster_label, namespace_name, workload_name, workload_kind, environment, status (success|denied|timeout|unknown), summary, post_check, created_at`. `cluster_label` is the stored label of the target and `environment` is the stored environment. `namespace_name` holds a real namespace only (empty for VM and Kong). `GET /api/activity?target=` searches `workload_name`, `namespace_name`, `action_type` and `cluster_label`.

| `action_type` | Written when |
| :--- | :--- |
| `vm_service`, `vm_config`, `vm_git_pull`, `kong_mutate`, `ocp_rollout`, `ocp_configmap`, `rollout-restart` | an ops or restart execute ran, or was denied by policy |
| `ocp_exec` | a pod exec session is opened (one per session, not per command), or denied |
| `db_write`, `db_query` | a statement that looks like a write ran on a writable DB connection (`db_write`), or a writable connection was blocked by policy (`db_query`, `denied`) |
| `mcp_call` | a read-only MCP tool call completed |
| `env_relabel` | the `environment` of a VM, OpenShift cluster or Kong connection changed |

#### Pod exec (`ocp:exec:open`, Socket.IO)
The cluster's stored environment must pass the policy above. A denial emits `ocp:exec:error` with the reason and writes a denied `ocp_exec` receipt. Clusters saved before the `environment` column existed have an empty value and are denied until the owner sets it.

---

### G. Database connection write guard (`FR-INF-01`)

`POST /api/databases` and `PUT /api/databases/{id}` accept `readOnly` (boolean, default `true`) and `environment` (string, 64 chars max). Responses include both. Rules:
- A connection with `readOnly: true` rejects writes and DDL with `403` (keyword guard plus a read-only transaction). A client `readOnly: true` in the query body can only make a query stricter; `readOnly: false` never overrides a stored `true`.
- `readOnly: false` is accepted only when the environment passes the policy in 2.F. Create or update with an empty or production environment returns `403`.
- A query on a writable connection re-checks the stored environment. A blocked environment returns `403` and a denied `db_query` receipt; a statement that looks like a write writes a `db_write` receipt (best-effort keyword scan, so some read statements may also be recorded).
- Existing rows migrate with `read_only = 1` and `environment = ''`.

---

### H. Notifications (`rust/app/src/notifications/`)

All routes sit behind `require_user`. Every row is scoped to the session user; the client never sends a `user_id`. Errors use `{"error":"..."}`: `400` for a bad parameter, `401` without a session, `404` for an id that is not the caller's.

| Method + path | Request | Response |
| :--- | :--- | :--- |
| `GET /api/notifications` | Query: `unread=1`, `category`, `severity`, `cursor` (last `seq`, descending), `limit` (1-100, default 30) | `200 {"notifications":[N],"nextCursor":<int>\|null,"unreadCount":<int>}` |
| `GET /api/notifications/unread-count` | | `200 {"unreadCount":n}` |
| `PATCH /api/notifications/{id}` | `{"read"?,"done"?,"saved"?}` booleans, at least one | `200 {"notification":N}`; `404` if not owned |
| `POST /api/notifications/read-all` | `{"category"?}` (body optional) | `200 {"updated":n}` |
| `GET /api/notifications/prefs` | | `200 {"prefs":[{category,toast,inbox,os,minSeverity}],"settings":{dndUntil,toastDurationMs,osOnlyWhenUnfocused,osContentLevel},"osAvailable":bool}` |
| `PUT /api/notifications/prefs` | `{"prefs"?:[{category,toast,inbox,os,minSeverity}],"settings"?:{dndUntil?,toastDurationMs?,osOnlyWhenUnfocused?,osContentLevel?}}`, body max 16 KB (`413` above it) | Same as GET (including `osAvailable`), after saving. `400` writes nothing. See "Preferences" below. |
| `GET /api/notifications/stream` | Optional `Last-Event-ID` (integer `seq`) | `text/event-stream` |

`N` (camelCase): `id, seq, category, eventType, severity, title, body, sourceType, sourceId, targetUrl, caseId, environment, groupKey, occurrences, createdAt, readAt, doneAt, saved`. `unreadCount`, `unread=1` and `read-all` skip rows with `doneAt` set.

`category` is one of `ops, guard, agent, board, job, connection, system`; `severity` is one of `info, success, warning, critical`.

**Preferences (Phase 2).** `GET` always returns the seven categories in the order above; a category with no stored row shows the defaults (`toast` on, `inbox` on, `os` off, `minSeverity` `info`). `PUT` validates the whole body first. `prefs` rows are upserted per category and each row needs all five fields; `settings` fields that are absent keep their stored value.

| Field | Rule |
| :--- | :--- |
| `prefs[].category` | One of the seven categories, no duplicates, at most 7 rows |
| `prefs[].minSeverity` | `info`, `success`, `warning` or `critical` |
| `prefs[].toast` | `true` needs `inbox` `true`, otherwise `400 toast requires inbox.` |
| `settings.dndUntil` | `null` or an RFC 3339 time, at most 64 characters. A time in the past means off. More than 7 days ahead is `400` |
| `settings.toastDurationMs` | `null` (Snackbar default) or an integer 1000-60000 |
| `settings.osContentLevel` | Only `generic`. `detailed` is rejected until the OS channel (Phase 3) exists |

What the preferences do when a notification is published, per category row:

- `inbox` off: nothing is stored and no event is sent.
- The inbox row is always stored when `inbox` is on, whatever `minSeverity` or do-not-disturb say.
- `minSeverity` and an active `dndUntil` only turn `delivery.toast` and `delivery.os` off. Severity order is `info` < `success` < `warning` < `critical`.
- `delivery.toast` is also off when `inbox` is off in the stored row.
- `settings.schedule_json` is not used in Phase 2; there is no schedule API. `osAvailable` is `true` only when the desktop shell registered a host notify hook; the web server returns `false`.

**OS delivery (Phase 3a).** When a host hook is set, one background task listens to the same event bus and calls the hook when `delivery.os` is `true` and the row's `occurrences` is `1`. A merged row (`occurrences` > 1) never calls it again. The hook gets only the generic title and category for the event type, the severity, and the user's `osOnlyWhenUnfocused`; the host decides with its window focus. It never gets the stored title, body, target URL, environment or source id. The text is English. The task ends on shutdown. There is no click action.

**Retention.** After each stored notification the server runs one `DELETE` for that user: rows whose `updated_at` is older than 30 days, and rows older than the newest 2000 rows. Rows with `saved=1` are never deleted (they still count toward the 2000). No event is sent for a deleted row; a client sees the change on its next list load.

**SSE.** First event `event: ready` with `{"unreadCount":n}`. Then `id: <seq>`, `event: notification`, `data: <N>` plus `delivery`: `{"toast":bool,"os":bool}`, set by the server from the user's preferences and do-not-disturb time. Replayed rows and `GET` list rows carry no `delivery`; the client never toasts a row without it. With `Last-Event-ID`, rows with a higher `seq` for the same user (max 100) are replayed before live events. If more than 100 are missing, or the client falls behind the 256-event buffer, the server sends `event: resync` and closes; the client calls `GET /api/notifications` and reconnects. Keep-alive `: ping` every 15 s. The server closes the stream after 30 minutes and on shutdown. Each event is filtered by the session user before it is sent. A row closed by the server (a VM back online closes its offline/unreachable rows) is sent again as a normal `notification` event with `doneAt` set, a fresh `seq` and `delivery` `{"toast":false,"os":false}`; the client removes that row from its list, lowers its unread count if the row was unread, and never toasts it. Replay and list carry the same row with `doneAt`.

**Sources.** A receipt notifies only when its status is not `success`: `denied` -> `guard`/`critical`, `timeout` and `unknown` -> `ops`/`warning`, with `targetUrl=/activity?id=<receiptId>`. The publish step runs after the receipt row is saved; a publish failure is logged and never fails the receipt write.

**Events.** `title` and `body` are fixed generic text; they never carry answer text, prompt text, the conversation title, run output or an error message. `dedupe_key` is empty for all rows below.

| `eventType` | `category` / `severity` | `sourceType` / `sourceId` | `targetUrl` | When |
| :--- | :--- | :--- | :--- | :--- |
| `receipt.denied` | `guard` / `critical` | `operation_receipt` / receipt id | `/activity?id=<receiptId>` | Receipt saved as `denied` |
| `receipt.timeout`, `receipt.unknown` | `ops` / `warning` | `operation_receipt` / receipt id | `/activity?id=<receiptId>` | Receipt saved as `timeout` or `unknown` |
| `agent.turn.completed` | `agent` / `success` | `conversation` / conversation id | `/chat?conversation=<id>` | `POST /api/ai/chat` turn finished (streaming or not) |
| `agent.turn.failed` | `agent` / `critical` | `conversation` / conversation id | `/chat?conversation=<id>` | Turn failed or hit the 180 s timeout |
| `board.run.waiting_approval` | `board` / `warning` | `board_run` / run id | `/board?card=<cardId>&run=<runId>` | Role run finished and the stage requires approval |
| `board.run.completed` | `board` / `success` | `board_run` / run id | `/board?card=<cardId>&run=<runId>` | Role run finished and the stage needs no approval |
| `board.run.failed` | `board` / `critical` | `board_run` / run id | `/board?card=<cardId>&run=<runId>` | Role run failed or hit its run timeout |

Not published: a user cancel or a dropped chat stream (`Request cancelled.`), a cancelled board run, `POST /api/board-runs/{id}/approve` and `.../cancel`.

**Content safety.** `title` (200 chars) and `body` (500 chars) pass the account redaction policy before storage. `targetUrl` must be an internal path: one leading `/`, an allowlisted path (`/activity`, `/chat`, `/board`, `/settings`, `/investigate`, `/openshift`, `/konga`, `/`), and only the query keys `id, c, conversation, card, run, section, caseId` with values `[A-Za-z0-9_-]{1,64}`. An invalid value is stored as an empty string.

