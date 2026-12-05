use crate::{ApiResult, AppError, AppState, User};
use axum::{
    Extension, Json,
    extract::{Path, State},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use uuid::Uuid;

fn sanitize_connector(row: &Value) -> Value {
    let config_json: Value = serde_json::from_str(row["config_json"].as_str().unwrap_or("{}"))
        .unwrap_or_else(|_| json!({}));
    json!({
        "id": row["id"],
        "kind": row["kind"],
        "label": row["label"],
        "baseUrl": row["base_url"],
        "authType": row["auth_type"],
        "insecureTls": row["insecure_tls"].as_i64().unwrap_or(0) != 0,
        "enabled": row["enabled"].as_i64().unwrap_or(1) != 0,
        "hasToken": !row["token_encrypted"].as_str().unwrap_or("").is_empty(),
        "hasCa": !row["ghes_ca_pem"].as_str().unwrap_or("").is_empty(),
        "configJson": config_json,
        "lastStatus": row["last_status"],
        "lastVersion": row["last_version"],
        "lastCheckedAt": row["last_checked_at"],
    })
}

pub(crate) fn http_client_for(row: &Value) -> Result<reqwest::Client, AppError> {
    let insecure = row["insecure_tls"].as_i64().unwrap_or(0) != 0;
    let ca = row["ghes_ca_pem"].as_str().unwrap_or("");
    if ca.trim().is_empty() {
        crate::shared_http_client(insecure)
    } else {
        crate::tls_client(insecure, ca)
    }
}

pub(crate) fn apply_auth(req: reqwest::RequestBuilder, auth_type: &str, token: &str) -> reqwest::RequestBuilder {
    if auth_type == "basic" {
        req.header("Authorization", format!("Basic {}", STANDARD.encode(token)))
    } else {
        req.bearer_auth(token)
    }
}

const PATH_SEGMENT_SET: &percent_encoding::AsciiSet = &percent_encoding::NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'~');

pub(crate) fn encode_segment(value: &str) -> String {
    percent_encoding::utf8_percent_encode(value, PATH_SEGMENT_SET).to_string()
}

pub async fn list_connectors(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
) -> ApiResult {
    let rows = state.db.query(
        "SELECT * FROM pilot_connectors WHERE user_id=? ORDER BY updated_at DESC",
        &[json!(user.id)],
    )?;
    let connectors: Vec<Value> = rows.iter().map(sanitize_connector).collect();
    Ok(Json(json!({ "connectors": connectors })))
}

pub async fn save_connector(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Json(body): Json<Value>,
) -> ApiResult {
    let kind = body.get("kind").and_then(Value::as_str).unwrap_or("");
    if !matches!(
        kind,
        "bamboo" | "sonarqube" | "jira" | "bitbucket" | "ghes" | "checkmarx" | "confluent"
    ) {
        return Err(AppError::bad_request("Unsupported connector type."));
    }
    let label = body
        .get("label")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let base_url = body
        .get("baseUrl")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .trim_end_matches('/');
    if label.is_empty() || base_url.is_empty() {
        return Err(AppError::bad_request("Label and Base URL are required."));
    }
    let base_url = crate::integrations::valid_url(base_url)?;
    let auth_type = body
        .get("authType")
        .and_then(Value::as_str)
        .unwrap_or("bearer");
    let token = body
        .get("token")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let insecure = i64::from(
        body.get("insecureTls")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    );
    let id = body.get("id").and_then(Value::as_str).unwrap_or("").trim();
    let ghes = kind == "ghes";
    let bitbucket = kind == "bitbucket";
    let scm = ghes || bitbucket;
    let ca = body.get("caPem").and_then(Value::as_str).map(str::trim);
    if scm {
        if ghes {
            crate::scm::base_url(&base_url)?;
        } else {
            crate::scm::bitbucket_base_url(&base_url)?;
        }
        if auth_type != "bearer" || insecure != 0 {
            return Err(AppError::bad_request(
                "Koneksi SCM memerlukan token Bearer dan TLS terverifikasi.",
            ));
        }
        if let Some(pem) = ca {
            crate::scm::tls_client(pem)?;
        }
    }

    if let Some(pem) = ca {
        crate::tls_client(insecure != 0, pem)?;
    }
    let validated_config = match kind {
        "checkmarx" => Some(super::checkmarx::validate_config(&body)?),
        "confluent" => Some(super::confluent::validate_config(&body)?),
        _ => body.get("configJson").filter(|v| v.is_object()).cloned(),
    };

    let connector_id = if id.is_empty() {
        if token.is_empty() {
            return Err(AppError::bad_request("Authentication token is required."));
        }
        let config_str = validated_config.unwrap_or_else(|| json!({})).to_string();
        let enc = state.db.encrypt(token)?;
        let new_id = Uuid::new_v4().to_string();
        let inserted = state.db.execute(
            "INSERT INTO pilot_connectors(id,user_id,kind,label,base_url,auth_type,token_encrypted,token_iv,token_auth_tag,insecure_tls,ghes_ca_pem,config_json)
             SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE ? != 'ghes' OR NOT EXISTS
             (SELECT 1 FROM pilot_connectors WHERE user_id=? AND kind='ghes' AND enabled=1)",
            &[
                json!(new_id),
                json!(user.id),
                json!(kind),
                json!(label),
                json!(base_url),
                json!(auth_type),
                json!(enc.ciphertext),
                json!(enc.iv),
                json!(enc.auth_tag),
                json!(insecure),
                json!(ca.unwrap_or("")),
                json!(config_str),
                json!(kind),
                json!(user.id),
            ],
        )?;
        if inserted == 0 {
            return Err(AppError::bad_request(
                "An active GitHub Enterprise profile already exists. Edit or disable that profile.",
            ));
        }
        new_id
    } else {
        let existing = state
            .db
            .one(
                "SELECT * FROM pilot_connectors WHERE id=? AND user_id=?",
                &[json!(id), json!(user.id)],
            )?
            .ok_or_else(|| AppError::not_found("Connector not found."))?;
        if (scm || existing["kind"] == "ghes" || existing["kind"] == "bitbucket")
            && existing["kind"] != kind
        {
            return Err(AppError::bad_request(
                "SCM profile type cannot be changed.",
            ));
        }
        if scm && existing["base_url"] != base_url && token.is_empty() {
            return Err(AppError::bad_request(
                "Enter a new token when changing the SCM base URL.",
            ));
        }
        let ca = ca.unwrap_or_else(|| existing["ghes_ca_pem"].as_str().unwrap_or(""));
        let config_str = if body.get("configJson").is_some() {
            validated_config.unwrap_or_else(|| json!({})).to_string()
        } else {
            existing["config_json"].as_str().unwrap_or("{}").to_owned()
        };
        let (ct, iv, tag) = if token.is_empty() {
            (
                existing["token_encrypted"]
                    .as_str()
                    .unwrap_or("")
                    .to_owned(),
                existing["token_iv"].as_str().unwrap_or("").to_owned(),
                existing["token_auth_tag"].as_str().unwrap_or("").to_owned(),
            )
        } else {
            let enc = state.db.encrypt(token)?;
            (enc.ciphertext, enc.iv, enc.auth_tag)
        };
        state.db.execute(
            "UPDATE pilot_connectors SET kind=?,label=?,base_url=?,auth_type=?,token_encrypted=?,token_iv=?,token_auth_tag=?,insecure_tls=?,ghes_ca_pem=?,config_json=?,
             last_status=CASE WHEN kind IN ('ghes','bitbucket') THEN 'untested' ELSE last_status END,
             last_version=CASE WHEN kind IN ('ghes','bitbucket') THEN '' ELSE last_version END,
             last_checked_at=CASE WHEN kind IN ('ghes','bitbucket') THEN NULL ELSE last_checked_at END,
             updated_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=?",
            &[
                json!(kind),
                json!(label),
                json!(base_url),
                json!(auth_type),
                json!(ct),
                json!(iv),
                json!(tag),
                json!(insecure),
                json!(ca),
                json!(config_str),
                json!(id),
                json!(user.id),
            ],
        )?;
        id.to_owned()
    };
    let saved = state
        .db
        .one(
            "SELECT * FROM pilot_connectors WHERE id=? AND user_id=?",
            &[json!(connector_id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::internal("Failed to save connector."))?;
    Ok(Json(json!({ "connector": sanitize_connector(&saved) })))
}

pub async fn toggle_connector(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult {
    let enabled = body
        .get("enabled")
        .and_then(Value::as_bool)
        .ok_or_else(|| AppError::bad_request("Enabled status is required."))?;
    let updated = state.db.execute(
        "UPDATE pilot_connectors SET enabled=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=? AND
         (?=0 OR kind!='ghes' OR NOT EXISTS
          (SELECT 1 FROM pilot_connectors other WHERE other.user_id=? AND other.id!=? AND other.kind='ghes' AND other.enabled=1))",
        &[json!(i64::from(enabled)), json!(id), json!(user.id), json!(i64::from(enabled)), json!(user.id), json!(id)],
    )?;
    if updated == 0 {
        if state
            .db
            .one(
                "SELECT id FROM pilot_connectors WHERE id=? AND user_id=?",
                &[json!(id), json!(user.id)],
            )?
            .is_some()
        {
            return Err(AppError::bad_request(
                "Disable the other GitHub Enterprise profile first.",
            ));
        }
        return Err(AppError::not_found("Connector not found."));
    }
    let row = state
        .db
        .one(
            "SELECT * FROM pilot_connectors WHERE id=? AND user_id=?",
            &[json!(id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::not_found("Connector not found."))?;
    Ok(Json(json!({ "connector": sanitize_connector(&row) })))
}

pub async fn delete_connector(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
) -> ApiResult {
    let deleted = state.db.execute(
        "DELETE FROM pilot_connectors WHERE id=? AND user_id=?",
        &[json!(id), json!(user.id)],
    )?;
    if deleted == 0 {
        return Err(AppError::not_found("Connector not found."));
    }
    Ok(Json(json!({ "deleted": true })))
}

pub async fn test_connector(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
) -> ApiResult {
    let row = state
        .db
        .one(
            "SELECT * FROM pilot_connectors WHERE id=? AND user_id=?",
            &[json!(id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::not_found("Connector not found."))?;
    if row["enabled"].as_i64().unwrap_or(1) == 0 {
        return Err(AppError::bad_request("Connector is disabled."));
    }
    if row["kind"] == "ghes" || row["kind"] == "bitbucket" {
        let result = if row["kind"] == "ghes" {
            crate::scm::probe(&state, &row).await
        } else {
            crate::scm::probe_bitbucket(&state, &row).await
        };
        let (status, version, message) = match result {
            Ok(version) => ("ok", version, "API version and token identity verified. Repository permissions are checked when a PR is opened.".to_owned()),
            Err(error) => (if error.status == axum::http::StatusCode::FORBIDDEN { "denied" } else { "error" }, String::new(), error.message),
        };
        state.db.execute(
            "UPDATE pilot_connectors SET last_status=?,last_version=?,last_checked_at=CURRENT_TIMESTAMP
             WHERE id=? AND user_id=? AND base_url=? AND token_encrypted=? AND ghes_ca_pem=?",
            &[json!(status), json!(version), json!(id), json!(user.id), row["base_url"].clone(),
              row["token_encrypted"].clone(), row["ghes_ca_pem"].clone()],
        )?;
        return Ok(Json(
            json!({"status":status,"version":version,"message":message}),
        ));
    }
    let token = state.db.decrypt(
        row["token_encrypted"].as_str().unwrap_or(""),
        row["token_iv"].as_str().unwrap_or(""),
        row["token_auth_tag"].as_str().unwrap_or(""),
    )?;
    let kind = row["kind"].as_str().unwrap_or("");
    let base = crate::integrations::check_outbound_dns(row["base_url"].as_str().unwrap_or("")).await?;
    let auth_type = row["auth_type"].as_str().unwrap_or("bearer");
    let client = http_client_for(&row)?;
    let cfg: Value = serde_json::from_str(row["config_json"].as_str().unwrap_or("{}"))
        .unwrap_or_else(|_| json!({}));
    let resp = if kind == "checkmarx" {
        super::checkmarx::probe_checkmarx(&client, &base, &cfg, &token, auth_type).await
    } else if kind == "confluent" {
        let cluster_id = cfg["clusterId"].as_str().unwrap_or("").trim();
        let primary = if cluster_id.is_empty() {
            format!("{base}/topics")
        } else {
            format!(
                "{base}/kafka/v3/clusters/{}/topics",
                encode_segment(cluster_id)
            )
        };
        let r = apply_auth(client.get(&primary), auth_type, &token).send().await;
        match r {
            Ok(resp) if !cluster_id.is_empty() && resp.status().as_u16() == 404 => {
                apply_auth(client.get(format!("{base}/topics")), auth_type, &token)
                    .send()
                    .await
            }
            other => other,
        }
    } else {
        let probe_path = match kind {
            "bamboo" => "/rest/api/latest/server",
            "sonarqube" => "/api/system/status",
            "jira" => "/rest/api/2/serverInfo",
            _ => return Err(AppError::bad_request("Unknown connector.")),
        };
        let url = format!("{base}{probe_path}");
        apply_auth(client.get(&url), auth_type, &token).send().await
    };
    let (status_label, version, detail) = match resp {
        Ok(r) if r.status().is_success() => {
            let ghes_ver = r
                .headers()
                .get("x-github-enterprise-version")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_owned();
            let text = crate::body_limited(r, 1_000_000).await.unwrap_or_default();
            let parsed: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({}));
            let ver = if !ghes_ver.is_empty() {
                ghes_ver
            } else {
                parsed["version"]
                    .as_str()
                    .or_else(|| parsed["versionNumber"].as_str())
                    .unwrap_or("")
                    .to_owned()
            };
            (
                "ok".to_owned(),
                ver,
                "Read-only connection succeeded.".to_owned(),
            )
        }
        Ok(r) if r.status().as_u16() == 401 || r.status().as_u16() == 403 => (
            "denied".to_owned(),
            String::new(),
            format!("Permission denied ({}). Check token or scopes.", r.status()),
        ),
        Ok(r) => (
            "error".to_owned(),
            String::new(),
            format!("Instance responded HTTP {}.", r.status()),
        ),
        Err(err) => {
            let msg = if err.to_string().to_ascii_lowercase().contains("tls")
                || err.to_string().to_ascii_lowercase().contains("cert")
            {
                "TLS verification failed. Check the enterprise CA or TLS settings."
            } else {
                "Failed to connect to target instance."
            };
            ("error".to_owned(), String::new(), msg.to_owned())
        }
    };
    state.db.execute(
        "UPDATE pilot_connectors SET last_status=?,last_version=?,last_checked_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=?",
        &[json!(status_label), json!(version), json!(id), json!(user.id)],
    )?;
    Ok(Json(json!({
        "status": status_label,
        "version": version,
        "message": detail,
    })))
}

pub fn format_bamboo_summary(parsed: &Value, run_key: &str) -> (String, Value) {
    let state = parsed["buildState"]
        .as_str()
        .or_else(|| parsed["state"].as_str())
        .unwrap_or("Unknown");
    let branch = parsed["plan"]["shortName"].as_str().unwrap_or("");
    let commit = parsed["vcsRevisionKey"].as_str().unwrap_or("");
    let reason = parsed["buildReason"].as_str().unwrap_or("");
    let mut failed_jobs = Vec::new();
    if let Some(stages) = parsed["stages"]["stage"].as_array() {
        for stage in stages {
            if let Some(results) = stage["results"]["result"].as_array() {
                for job in results {
                    if job["buildState"].as_str() == Some("Failed") {
                        let name = job["planName"].as_str().unwrap_or("job");
                        let key = job["buildResultKey"].as_str().unwrap_or("");
                        failed_jobs.push(format!("{name} ({key})"));
                    }
                }
            }
        }
    }
    let summary = format!(
        "Bamboo Run: {run_key}\nStatus: {state}\nBranch: {branch}\nCommit: {commit}\nReason: {reason}\nFailed Jobs: {}",
        if failed_jobs.is_empty() {
            "none".to_owned()
        } else {
            failed_jobs.join(", ")
        }
    );
    let meta = json!({
        "kind": "bamboo",
        "runKey": run_key,
        "status": state,
        "branch": branch,
        "commit": commit,
        "failedJobs": failed_jobs,
    });
    (summary, meta)
}

pub fn format_sonarqube_summary(parsed: &Value, project_key: &str) -> (String, Value) {
    let status = parsed["projectStatus"]["status"].as_str().unwrap_or("NONE");
    let mut failed_conditions = Vec::new();
    if let Some(conds) = parsed["projectStatus"]["conditions"].as_array() {
        for cond in conds {
            if cond["status"].as_str() != Some("OK") {
                let metric = cond["metricKey"].as_str().unwrap_or("metric");
                let actual = cond["actualValue"].as_str().unwrap_or("");
                let threshold = cond["errorThreshold"].as_str().unwrap_or("");
                failed_conditions.push(format!("{metric}: {actual} (threshold {threshold})"));
            }
        }
    }
    let summary = format!(
        "SonarQube Project: {project_key}\nQuality Gate: {status}\nFailed Conditions: {}",
        if failed_conditions.is_empty() {
            "none".to_owned()
        } else {
            failed_conditions.join("; ")
        }
    );
    let meta = json!({
        "kind": "sonarqube",
        "projectKey": project_key,
        "qualityGate": status,
        "failedConditions": failed_conditions,
    });
    (summary, meta)
}

pub async fn fetch_ci_run(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(case_id): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult {
    let case_row = state
        .db
        .one(
            "SELECT * FROM evidence_cases WHERE id=? AND user_id=?",
            &[json!(case_id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::not_found("Evidence Case not found."))?;
    let connector_id = body
        .get("connectorId")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::bad_request("connectorId is required."))?;
    let key = body
        .get("runKey")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if key.is_empty()
        || key.contains("..")
        || !key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_./:".contains(&b))
    {
        return Err(AppError::bad_request("Invalid target key."));
    }
    let row = state
        .db
        .one(
            "SELECT * FROM pilot_connectors WHERE id=? AND user_id=?",
            &[json!(connector_id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::not_found("Connector not found."))?;
    if row["enabled"].as_i64().unwrap_or(1) == 0 {
        return Err(AppError::bad_request(
            "Connector is disabled. New evidence fetches are paused.",
        ));
    }
    let token = state.db.decrypt(
        row["token_encrypted"].as_str().unwrap_or(""),
        row["token_iv"].as_str().unwrap_or(""),
        row["token_auth_tag"].as_str().unwrap_or(""),
    )?;
    let kind = row["kind"].as_str().unwrap_or("");
    if kind == "checkmarx" {
        let res = super::checkmarx::fetch_checkmarx_evidence(
            &state,
            &user.id,
            &case_row,
            &row,
            key,
            &token,
        )
        .await?;
        return Ok(Json(res));
    }
    if kind == "jira" {
        let (url, issues) = super::jira_scm::fetch_jira_issue_or_search(
            &state,
            &user.id,
            &row,
            &token,
            Some(key),
            None,
        )
        .await?;
        let (formatted, meta) = super::jira_scm::format_jira_evidence(&issues, key);
        let redactor = super::policies::redactor(&state, &user.id);
        let mut safe = super::cases::SanitizedEvidence::new(&redactor, &formatted, &url, meta, false);
        safe.metadata["connectorId"] = json!(connector_id);
        let item_id = Uuid::new_v4().to_string();
        state.db.execute(
            "INSERT INTO evidence_items(id,case_id,user_id,source_type,source_url,source_time,redaction_status,content,metadata_json) VALUES(?,?,?,?,?,?,?,?,?)",
            &[
                json!(item_id),
                json!(case_id),
                json!(user.id),
                json!("ci_run"),
                json!(safe.source),
                json!(chrono::Utc::now().to_rfc3339()),
                json!(safe.status()),
                json!(safe.content),
                json!(safe.metadata.to_string()),
            ],
        )?;
        return Ok(Json(
            json!({ "itemId": item_id, "sourceUrl": safe.source, "metadata": safe.metadata }),
        ));
    }

    let base =
        crate::integrations::check_outbound_dns(row["base_url"].as_str().unwrap_or("")).await?;
    let auth_type = row["auth_type"].as_str().unwrap_or("bearer");
    let client = http_client_for(&row)?;

    let url = match kind {
        "bamboo" => format!(
            "{base}/rest/api/latest/result/{}?expand=stages.stage.results",
            encode_segment(key)
        ),
        "sonarqube" => format!(
            "{base}/api/qualitygates/project_status?projectKey={}",
            encode_segment(key)
        ),
        "bitbucket" => {
            let parts: Vec<&str> = key.split('/').collect();
            match parts.as_slice() {
                [proj, slug] if !proj.is_empty() && !slug.is_empty() => format!(
                    "{base}/rest/api/latest/projects/{}/repos/{}/pull-requests?state=OPEN&limit=10",
                    encode_segment(proj),
                    encode_segment(slug)
                ),
                [proj, slug, pr_id]
                    if !proj.is_empty()
                        && !slug.is_empty()
                        && !pr_id.is_empty()
                        && pr_id.bytes().all(|b| b.is_ascii_digit()) =>
                {
                    format!(
                        "{base}/rest/api/latest/projects/{}/repos/{}/pull-requests/{}",
                        encode_segment(proj),
                        encode_segment(slug),
                        encode_segment(pr_id)
                    )
                }
                _ => {
                    return Err(AppError::bad_request(
                        "Bitbucket target format must be PROJECT/repo or PROJECT/repo/prNumber.",
                    ));
                }
            }
        }
        "ghes" => {
            let parts: Vec<&str> = key.split('/').collect();
            match parts.as_slice() {
                [owner, repo] if !owner.is_empty() && !repo.is_empty() => format!(
                    "{base}/api/v3/repos/{}/{}/pulls?state=open&per_page=10",
                    encode_segment(owner),
                    encode_segment(repo)
                ),
                [owner, repo, pr_num]
                    if !owner.is_empty()
                        && !repo.is_empty()
                        && !pr_num.is_empty()
                        && pr_num.bytes().all(|b| b.is_ascii_digit()) =>
                {
                    format!(
                        "{base}/api/v3/repos/{}/{}/pulls/{}",
                        encode_segment(owner),
                        encode_segment(repo),
                        encode_segment(pr_num)
                    )
                }
                _ => {
                    return Err(AppError::bad_request(
                        "GHES target format must be owner/repo or owner/repo/prNumber.",
                    ));
                }
            }
        }
        "confluent" => format!("{base}/topics/{}", encode_segment(key)),
        _ => {
            return Err(AppError::bad_request(
                "Connector does not support evidence retrieval.",
            ));
        }
    };
    let resp = apply_auth(client.get(&url), auth_type, &token)
        .send()
        .await
        .map_err(|_| AppError::bad_request("Failed to connect to enterprise instance."))?;
    if resp.status().as_u16() == 401 || resp.status().as_u16() == 403 {
        return Err(AppError::forbidden(
            "Read permission denied by enterprise instance.",
        ));
    }
    if !resp.status().is_success() {
        return Err(AppError::bad_request(format!(
            "Instance returned HTTP {}.",
            resp.status()
        )));
    }
    let text = crate::body_limited(resp, 2_000_000).await?;
    let parsed: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({}));
    let (formatted, meta) = match kind {
        "bamboo" => format_bamboo_summary(&parsed, key),
        "sonarqube" => format_sonarqube_summary(&parsed, key),
        "bitbucket" | "ghes" => super::jira_scm::format_scm_summary(kind, &base, key, &parsed),
        _ => (
            text.chars().take(16_000).collect::<String>(),
            json!({ "kind": kind, "runKey": key }),
        ),
    };
    let redactor = super::policies::redactor(&state, &user.id);
    let mut safe = super::cases::SanitizedEvidence::new(&redactor, &formatted, &url, meta, false);
    safe.metadata["connectorId"] = json!(connector_id);
    let item_id = Uuid::new_v4().to_string();
    state.db.execute(
        "INSERT INTO evidence_items(id,case_id,user_id,source_type,source_url,source_time,redaction_status,content,metadata_json) VALUES(?,?,?,?,?,?,?,?,?)",
        &[
            json!(item_id),
            json!(case_id),
            json!(user.id),
            json!("ci_run"),
            json!(safe.source),
            json!(chrono::Utc::now().to_rfc3339()),
            json!(safe.status()),
            json!(safe.content),
            json!(safe.metadata.to_string()),
        ],
    )?;
    Ok(Json(
        json!({ "itemId": item_id, "sourceUrl": safe.source, "metadata": safe.metadata }),
    ))
}

pub async fn confluent_metadata(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(connector_id): Path<String>,
) -> ApiResult {
    let result = super::confluent::fetch_metadata(&state, &user.id, &connector_id).await?;
    Ok(Json(result))
}

pub async fn jira_search(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(connector_id): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult {
    let row = state
        .db
        .one(
            "SELECT * FROM pilot_connectors WHERE id=? AND user_id=? AND kind='jira'",
            &[json!(connector_id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::not_found("Jira connector not found."))?;
    if row["enabled"].as_i64().unwrap_or(1) == 0 {
        return Err(AppError::bad_request("Jira connector is disabled."));
    }
    let token = state.db.decrypt(
        row["token_encrypted"].as_str().unwrap_or(""),
        row["token_iv"].as_str().unwrap_or(""),
        row["token_auth_tag"].as_str().unwrap_or(""),
    )?;
    let issue_key = body.get("issueKey").and_then(Value::as_str);
    let jql = body.get("jql").and_then(Value::as_str);
    let (_, issues) = super::jira_scm::fetch_jira_issue_or_search(
        &state,
        &user.id,
        &row,
        &token,
        issue_key,
        jql,
    )
    .await?;
    Ok(Json(json!({ "issues": issues })))
}

pub async fn jira_get_issue(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path((connector_id, key)): Path<(String, String)>,
) -> ApiResult {
    let row = state
        .db
        .one(
            "SELECT * FROM pilot_connectors WHERE id=? AND user_id=? AND kind='jira'",
            &[json!(connector_id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::not_found("Jira connector not found."))?;
    if row["enabled"].as_i64().unwrap_or(1) == 0 {
        return Err(AppError::bad_request("Jira connector is disabled."));
    }
    let token = state.db.decrypt(
        row["token_encrypted"].as_str().unwrap_or(""),
        row["token_iv"].as_str().unwrap_or(""),
        row["token_auth_tag"].as_str().unwrap_or(""),
    )?;
    let (_, issues) = super::jira_scm::fetch_jira_issue_or_search(
        &state,
        &user.id,
        &row,
        &token,
        Some(&key),
        None,
    )
    .await?;
    let issue = issues.first().cloned().unwrap_or(Value::Null);
    Ok(Json(json!({ "issue": issue, "issues": issues })))
}

pub async fn list_jira_drafts(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(case_id): Path<String>,
) -> ApiResult {
    let drafts = state.db.query(
        "SELECT * FROM jira_drafts WHERE case_id=? AND user_id=? ORDER BY updated_at DESC",
        &[json!(case_id), json!(user.id)],
    )?;
    Ok(Json(json!({ "drafts": drafts })))
}

pub async fn save_jira_draft(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(case_id): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult {
    let _ = state
        .db
        .one(
            "SELECT id FROM evidence_cases WHERE id=? AND user_id=?",
            &[json!(case_id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::not_found("Evidence Case not found."))?;
    let summary = body
        .get("summary")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if summary.is_empty() {
        return Err(AppError::bad_request("Jira draft summary is required."));
    }
    let project_key = body
        .get("projectKey")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let draft_body = body.get("body").and_then(Value::as_str).unwrap_or("");
    let ac = body
        .get("acceptanceCriteria")
        .and_then(Value::as_str)
        .unwrap_or("");
    let links = body
        .get("evidenceLinks")
        .cloned()
        .unwrap_or_else(|| json!([]));
    let id = body.get("id").and_then(Value::as_str).unwrap_or("").trim();
    let draft_body_redacted = super::policies::redact_for_user(&state, &user.id, draft_body);
    let ac_redacted = super::policies::redact_for_user(&state, &user.id, ac);
    let draft_id = if id.is_empty() {
        let new_id = Uuid::new_v4().to_string();
        state.db.execute(
            "INSERT INTO jira_drafts(id,case_id,user_id,project_key,summary,body,acceptance_criteria,evidence_links_json,idempotency_key) VALUES(?,?,?,?,?,?,?,?,?)",
            &[
                json!(new_id),
                json!(case_id),
                json!(user.id),
                json!(project_key),
                json!(summary),
                json!(draft_body_redacted),
                json!(ac_redacted),
                json!(links.to_string()),
                json!(Uuid::new_v4().to_string()),
            ],
        )?;
        new_id
    } else {
        state.db.execute(
            "UPDATE jira_drafts SET project_key=?,summary=?,body=?,acceptance_criteria=?,evidence_links_json=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND case_id=? AND user_id=?",
            &[
                json!(project_key),
                json!(summary),
                json!(draft_body_redacted),
                json!(ac_redacted),
                json!(links.to_string()),
                json!(id),
                json!(case_id),
                json!(user.id),
            ],
        )?;
        id.to_owned()
    };
    let draft = state
        .db
        .one(
            "SELECT * FROM jira_drafts WHERE id=? AND user_id=?",
            &[json!(draft_id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::internal("Failed to save Jira draft."))?;
    Ok(Json(json!({ "draft": draft })))
}

pub async fn submit_jira_draft(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path((case_id, draft_id)): Path<(String, String)>,
    Json(body): Json<Value>,
) -> ApiResult {
    let draft = state
        .db
        .one(
            "SELECT * FROM jira_drafts WHERE id=? AND case_id=? AND user_id=?",
            &[json!(draft_id), json!(case_id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::not_found("Jira draft not found."))?;
    if let Some(existing_key) = draft["issue_key"].as_str().filter(|s| !s.is_empty()) {
        return Ok(Json(json!({
            "issueKey": existing_key,
            "deduplicated": true,
        })));
    }
    let connector_id = body
        .get("connectorId")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::bad_request("Jira connector is required."))?;
    let conn = state
        .db
        .one(
            "SELECT * FROM pilot_connectors WHERE id=? AND user_id=? AND kind='jira'",
            &[json!(connector_id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::not_found("Jira connector not found."))?;
    if conn["enabled"].as_i64().unwrap_or(1) == 0 {
        return Err(AppError::bad_request("Jira connector is disabled."));
    }
    let token = state.db.decrypt(
        conn["token_encrypted"].as_str().unwrap_or(""),
        conn["token_iv"].as_str().unwrap_or(""),
        conn["token_auth_tag"].as_str().unwrap_or(""),
    )?;
    let project_key = draft["project_key"].as_str().unwrap_or("").trim();
    if project_key.is_empty() {
        return Err(AppError::bad_request(
            "Jira project key is required before submitting.",
        ));
    }
    let payload = json!({
        "fields": {
            "project": { "key": project_key },
            "summary": draft["summary"],
            "description": format!(
                "{}\n\nAcceptance Criteria:\n{}",
                draft["body"].as_str().unwrap_or(""),
                draft["acceptance_criteria"].as_str().unwrap_or("")
            ),
            "issuetype": { "name": "Task" }
        }
    });
    let url = format!(
        "{}/rest/api/2/issue",
        crate::integrations::check_outbound_dns(conn["base_url"].as_str().unwrap_or("")).await?
    );
    let auth_type = conn["auth_type"].as_str().unwrap_or("bearer");
    let client = http_client_for(&conn)?;
    let resp = apply_auth(client.post(&url), auth_type, &token)
        .json(&payload)
        .send()
        .await
        .map_err(|_| AppError::bad_request("Failed to submit draft to Jira."))?;
    if !resp.status().is_success() {
        let status = resp.status();
        state.db.execute(
            "UPDATE jira_drafts SET status='failed',updated_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=?",
            &[json!(draft_id), json!(user.id)],
        )?;
        return Err(AppError::bad_request(format!(
            "Jira submission failed (HTTP {status})."
        )));
    }
    let resp_text = crate::body_limited(resp, 1_000_000).await?;
    let resp_json: Value = serde_json::from_str(&resp_text).unwrap_or_else(|_| json!({}));
    let issue_key = resp_json["key"].as_str().unwrap_or("").to_owned();
    state.db.execute(
        "UPDATE jira_drafts SET issue_key=?,status='submitted',updated_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=?",
        &[json!(issue_key), json!(draft_id), json!(user.id)],
    )?;
    Ok(Json(
        json!({ "issueKey": issue_key, "deduplicated": false }),
    ))
}
