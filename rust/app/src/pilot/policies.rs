use crate::{ApiResult, AppError, AppState, User, ai::context::redact};
use axum::{Extension, Json, extract::State};
use regex::Regex;
use serde_json::{Value, json};

const DEFAULT_ENVS: &[&str] = &[
    "dev",
    "development",
    "sit",
    "uat",
    "staging",
    "qa",
    "nonprod",
    "sandbox",
];

pub fn load_policy(state: &AppState, user_id: &str) -> Result<Value, AppError> {
    let row = state.db.one(
        "SELECT * FROM user_policies WHERE user_id=?",
        &[json!(user_id)],
    )?;
    if let Some(row) = row {
        let envs: Value = serde_json::from_str(
            row["allowed_nonprod_envs"].as_str().unwrap_or("[]"),
        )
        .unwrap_or_else(|_| json!(DEFAULT_ENVS));
        let patterns: Value = serde_json::from_str(
            row["custom_redaction_patterns"].as_str().unwrap_or("[]"),
        )
        .unwrap_or_else(|_| json!([]));
        let commands: Value = serde_json::from_str(
            row["allowed_test_commands"].as_str().unwrap_or("[]"),
        )
        .unwrap_or_else(|_| json!([]));
        let repo_roots: Value = serde_json::from_str(
            row["allowed_repo_roots"].as_str().unwrap_or("[]"),
        )
        .unwrap_or_else(|_| json!([]));
        return Ok(json!({
            "allowedNonprodEnvs": envs,
            "customRedactionPatterns": patterns,
            "maxAiPayloadChars": row["max_ai_payload_chars"].as_i64().unwrap_or(32_000),
            "allowedTestCommands": commands,
            "allowedRepoRoots": repo_roots,
        }));
    }
    Ok(json!({
        "allowedNonprodEnvs": DEFAULT_ENVS,
        "customRedactionPatterns": [],
        "maxAiPayloadChars": 32_000,
        "allowedTestCommands": [],
        "allowedRepoRoots": [],
    }))
}

fn normalize_policy_path(raw: &str) -> std::path::PathBuf {
    let trimmed = raw.trim();
    let candidate = std::path::Path::new(trimmed);
    let resolved = if candidate.exists() {
        candidate.canonicalize().unwrap_or_else(|_| candidate.to_path_buf())
    } else {
        let mut out = std::path::PathBuf::new();
        for comp in candidate.components() {
            match comp {
                std::path::Component::CurDir => {}
                std::path::Component::ParentDir => {
                    out.pop();
                }
                other => out.push(other),
            }
        }
        out
    };
    let text = resolved.to_string_lossy();
    #[cfg(windows)]
    {
        if let Some(stripped) = text.strip_prefix(r"\\?\") {
            return std::path::PathBuf::from(stripped);
        }
    }
    std::path::PathBuf::from(text.into_owned())
}

fn path_within_root(target: &std::path::Path, root: &std::path::Path) -> bool {
    #[cfg(windows)]
    {
        let norm = |p: &std::path::Path| -> Vec<String> {
            p.components()
                .map(|c| c.as_os_str().to_string_lossy().to_ascii_lowercase())
                .collect()
        };
        let t_parts = norm(target);
        let r_parts = norm(root);
        !r_parts.is_empty() && t_parts.len() >= r_parts.len() && t_parts[..r_parts.len()] == r_parts[..]
    }
    #[cfg(not(windows))]
    {
        target.starts_with(root)
    }
}

pub fn check_repo_root_allowed(
    state: &AppState,
    user_id: &str,
    raw_path: &str,
) -> Result<(), AppError> {
    let policy = load_policy(state, user_id)?;
    let Some(roots) = policy["allowedRepoRoots"].as_array() else {
        return Ok(());
    };
    let configured: Vec<&str> = roots
        .iter()
        .filter_map(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if configured.is_empty() {
        return Ok(());
    }
    let target = normalize_policy_path(raw_path);
    let allowed = configured
        .iter()
        .any(|root| path_within_root(&target, &normalize_policy_path(root)));
    if !allowed {
        return Err(AppError::forbidden(
            "Repository path is outside configured allowedRepoRoots policy.",
        ));
    }
    Ok(())
}

pub struct UserRedactor {
    custom: Vec<Regex>,
}

impl UserRedactor {
    pub fn redact(&self, input: &str) -> String {
        let mut output = redact(input);
        for re in &self.custom {
            output = re.replace_all(&output, "[REDACTED]").into_owned();
        }
        output
    }

    pub(super) fn redact_json(&self, value: &mut Value, redact_keys: bool) -> bool {
        match value {
            Value::String(text) => {
                let redacted = self.redact(text);
                let changed = redacted != *text;
                *text = redacted;
                changed
            }
            Value::Array(values) => {
                let mut changed = false;
                for value in values {
                    changed |= self.redact_json(value, redact_keys);
                }
                changed
            }
            Value::Object(fields) => {
                let mut changed = false;
                for (key, value) in fields.iter_mut() {
                    let credential_field = matches!(
                        key.to_ascii_lowercase().replace(['_', '-'], "").as_str(),
                        "apikey" | "password" | "passwd" | "accesstoken" | "refreshtoken"
                            | "token" | "secret" | "clientsecret" | "privatekey"
                            | "authorization" | "cookie" | "setcookie"
                    );
                    if credential_field && !value.is_null() {
                        changed |= value.as_str() != Some("[REDACTED]");
                        *value = json!("[REDACTED]");
                    } else {
                        changed |= self.redact_json(value, redact_keys);
                    }
                }
                if redact_keys {
                    let keys: Vec<_> = fields.keys().filter_map(|key| {
                        let redacted = self.redact(key);
                        (redacted != *key).then(|| (key.clone(), redacted))
                    }).collect();
                    let mut suffix = 0;
                    for (key, safe_key) in keys {
                        let Some(value) = fields.shift_remove(&key) else { continue };
                        let mut unique_key = safe_key.clone();
                        while fields.contains_key(&unique_key) {
                            suffix += 1;
                            unique_key = format!("{safe_key} ({suffix})");
                        }
                        fields.insert(unique_key, value);
                        changed = true;
                    }
                }
                changed
            }
            _ => false,
        }
    }
}

pub fn redactor(state: &AppState, user_id: &str) -> UserRedactor {
    let mut custom = Vec::new();
    if let Ok(policy) = load_policy(state, user_id)
        && let Some(patterns) = policy["customRedactionPatterns"].as_array()
    {
        for pat in patterns.iter().filter_map(Value::as_str).take(20) {
            if let Ok(re) = Regex::new(pat) {
                custom.push(re);
            }
        }
    }
    UserRedactor { custom }
}

pub fn redact_for_user(state: &AppState, user_id: &str, input: &str) -> String {
    redactor(state, user_id).redact(input)
}

// Canonical production rule; the UI renders the classification returned by the API.
// Matches tokens (split on non-alphanumerics), so "nonprod" and "product" are not prod.
pub fn is_prod_env(env: &str) -> bool {
    env.trim()
        .to_ascii_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(is_prod_token)
}

// "pre" stays blocked on purpose: preprod usually shares prod data paths.
// Glued labels (prodeu, prodcluster, euprod) count too; "non*" and "product*" (not "production*") do not.
fn is_prod_token(token: &str) -> bool {
    let word = token.strip_prefix("pre").unwrap_or(token).trim_end_matches(|c: char| c.is_ascii_digit());
    if word == "live" {
        return true;
    }
    if word.starts_with("non") || (word.starts_with("product") && !word.starts_with("production")) {
        return false;
    }
    ["prod", "prd"].iter().any(|p| word.starts_with(p) || word.ends_with(p))
}

fn is_blocked_prod_env(env: &str) -> bool {
    env.trim().is_empty() || is_prod_env(env)
}

// Why an environment is refused, or None when allowed; empty env gets its own hint.
pub fn env_denial(state: &AppState, user_id: &str, env: &str) -> Option<String> {
    let lower = env.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return Some("This target has no Environment label. Set Environment on the target (VM, OpenShift cluster or Kong connection) to a non-production value.".to_owned());
    }
    if is_prod_env(&lower) {
        return Some(format!("Production target ({env}) is blocked."));
    }
    let allowed = match load_policy(state, user_id)
        .ok()
        .and_then(|policy| policy["allowedNonprodEnvs"].as_array().cloned())
    {
        Some(list) => list.iter().filter_map(Value::as_str).any(|item| item.trim().eq_ignore_ascii_case(&lower)),
        None => DEFAULT_ENVS.iter().any(|item| item.eq_ignore_ascii_case(&lower)),
    };
    (!allowed).then(|| format!("Environment \"{env}\" is not in the allowed list in Settings → Policies."))
}

pub fn is_env_allowed(state: &AppState, user_id: &str, env: &str) -> bool {
    env_denial(state, user_id, env).is_none()
}

// Environment stored on the target row; empty when the row is missing or unscoped.
pub fn stored_env(state: &AppState, user_id: &str, table: &str, id: &str) -> String {
    let (sql, params) = match table {
        "vms" => (
            "SELECT environment FROM vms WHERE id=? AND user_id=?",
            vec![json!(id), json!(user_id)],
        ),
        "kong_connections" => (
            "SELECT environment FROM kong_connections WHERE user_id=?",
            vec![json!(user_id)],
        ),
        "openshift_clusters" if id.is_empty() => (
            "SELECT environment FROM openshift_clusters WHERE user_id=? ORDER BY updated_at DESC LIMIT 1",
            vec![json!(user_id)],
        ),
        "openshift_clusters" => (
            "SELECT environment FROM openshift_clusters WHERE id=? AND user_id=?",
            vec![json!(id), json!(user_id)],
        ),
        _ => return String::new(),
    };
    state
        .db
        .one(sql, &params)
        .ok()
        .flatten()
        .and_then(|row| row["environment"].as_str().map(|s| s.trim().to_owned()))
        .unwrap_or_default()
}

// Display label stored on the target row; empty when the row is missing or unscoped.
pub fn stored_label(state: &AppState, user_id: &str, table: &str, id: &str) -> String {
    let (sql, params) = match table {
        "kong_connections" => return "Kong".to_owned(),
        "vms" => ("SELECT label FROM vms WHERE id=? AND user_id=?", vec![json!(id), json!(user_id)]),
        "openshift_clusters" if id.is_empty() => (
            "SELECT label FROM openshift_clusters WHERE user_id=? ORDER BY updated_at DESC LIMIT 1",
            vec![json!(user_id)],
        ),
        "openshift_clusters" => (
            "SELECT label FROM openshift_clusters WHERE id=? AND user_id=?",
            vec![json!(id), json!(user_id)],
        ),
        _ => return String::new(),
    };
    state
        .db
        .one(sql, &params)
        .ok()
        .flatten()
        .and_then(|row| row["label"].as_str().map(|s| s.trim().to_owned()))
        .unwrap_or_default()
}

// Resolves the environment of an ops target from storage, ignoring any client-sent value.
pub fn op_env(state: &AppState, user_id: &str, op_type: &str, body: &Value) -> String {
    let field = |key: &str| body.get(key).and_then(Value::as_str).unwrap_or("").trim().to_owned();
    match op_type {
        "vm_service" | "vm_config" | "vm_git_pull" => stored_env(state, user_id, "vms", &field("vmId")),
        "kong_mutate" => stored_env(state, user_id, "kong_connections", ""),
        "ocp_rollout" | "ocp_configmap" => {
            stored_env(state, user_id, "openshift_clusters", &field("clusterId"))
        }
        _ => String::new(),
    }
}

pub async fn get_policies(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
) -> ApiResult {
    let policy = load_policy(&state, &user.id)?;
    Ok(Json(json!({ "policy": policy })))
}

pub async fn save_policies(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Json(body): Json<Value>,
) -> ApiResult {
    let envs: Vec<String> = body
        .get("allowedNonprodEnvs")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !is_blocked_prod_env(s))
                .take(30)
                .collect()
        })
        .unwrap_or_else(|| DEFAULT_ENVS.iter().map(|s| (*s).to_owned()).collect());
    if envs.is_empty() {
        return Err(AppError::bad_request(
            "At least one non-production environment must be allowed.",
        ));
    }

    let patterns: Vec<String> = body
        .get("customRedactionPatterns")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
                .take(20)
                .collect()
        })
        .unwrap_or_default();
    for pat in &patterns {
        if pat.len() > 200 || pat.contains("(.*)+") || pat.contains("(.+)+") {
            return Err(AppError::bad_request(format!(
                "Redaction regex pattern is unsafe or too long: {pat}"
            )));
        }
        Regex::new(pat).map_err(|_| {
            AppError::bad_request(format!("Invalid redaction regex: {pat}"))
        })?;
    }

    let max_chars = body
        .get("maxAiPayloadChars")
        .and_then(Value::as_i64)
        .unwrap_or(32_000)
        .clamp(2_000, 100_000);

    let commands: Vec<String> = body
        .get("allowedTestCommands")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(|s| s.trim().to_owned())
                .filter(|s| {
                    !s.is_empty()
                        && s.len() <= 160
                        && !s.contains("&&")
                        && !s.contains(';')
                        && !s.contains('|')
                        && !s.contains('`')
                        && !s.contains("$(")
                })
                .take(20)
                .collect()
        })
        .unwrap_or_default();

    let repo_roots: Vec<String> = body
        .get("allowedRepoRoots")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
                .take(20)
                .collect()
        })
        .unwrap_or_default();
    for root in &repo_roots {
        let p = std::path::Path::new(root);
        if root.len() > 400
            || root.contains(['\0', '\r', '\n'])
            || !p.is_absolute()
            || p.components()
                .any(|c| matches!(c, std::path::Component::ParentDir))
        {
            return Err(AppError::bad_request(format!(
                "Invalid allowedRepoRoots path: {root}"
            )));
        }
    }

    state.db.execute(
        "INSERT INTO user_policies(user_id,allowed_nonprod_envs,custom_redaction_patterns,max_ai_payload_chars,allowed_test_commands,allowed_repo_roots,updated_at)
         VALUES(?,?,?,?,?,?,CURRENT_TIMESTAMP)
         ON CONFLICT(user_id) DO UPDATE SET
           allowed_nonprod_envs=excluded.allowed_nonprod_envs,
           custom_redaction_patterns=excluded.custom_redaction_patterns,
           max_ai_payload_chars=excluded.max_ai_payload_chars,
           allowed_test_commands=excluded.allowed_test_commands,
           allowed_repo_roots=excluded.allowed_repo_roots,
           updated_at=CURRENT_TIMESTAMP",
        &[
            json!(user.id),
            json!(json!(envs).to_string()),
            json!(json!(patterns).to_string()),
            json!(max_chars),
            json!(json!(commands).to_string()),
            json!(json!(repo_roots).to_string()),
        ],
    )?;
    let saved = load_policy(&state, &user.id)?;
    Ok(Json(json!({ "policy": saved })))
}

#[cfg(test)]
mod prod_rule_tests {
    use super::*;

    // Shared with tests/unit/ops-prod-rule.test.ts: the API, not the UI, owns this table.
    pub(crate) const PROD_RULE_TABLE: &[(&str, bool)] = &[
        ("prod", true),
        ("PRODUCTION", true),
        ("prd", true),
        ("Live", true),
        ("prod-1", true),
        ("preprod", true),
        ("nonprod-prod", true),
        ("non-prod", true),
        ("eu_production", true),
        ("prodeu", true),
        ("prodcluster", true),
        ("euprod", true),
        ("eu-prd", true),
        ("prdeu", true),
        ("nonprod", false),
        ("nonprodeu", false),
        ("product-demo", false),
        ("products", false),
        ("reproduce", false),
        ("staging", false),
        ("uat", false),
        ("", false),
    ];

    #[test]
    fn prod_rule_matches_shared_table() {
        for (env, expected) in PROD_RULE_TABLE {
            assert_eq!(is_prod_env(env), *expected, "env {env:?}");
        }
        assert!(is_blocked_prod_env(""), "empty env stays blocked");
    }
}
