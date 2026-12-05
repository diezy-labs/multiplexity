use crate::{AppError, AppState};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    time::Duration,
};

const MAX_FINDINGS: usize = 100;
const MAX_BODY_BYTES: usize = 2_000_000;

#[derive(Clone, Debug)]
pub(crate) struct LockfilePkg {
    pub ecosystem: String,
    pub name: String,
    pub version: String,
    pub path: String,
}

pub(crate) fn validate_config(body: &Value) -> Result<Value, AppError> {
    let cfg = body.get("configJson").unwrap_or(&Value::Null);
    let edition = cfg
        .get("edition")
        .and_then(Value::as_str)
        .unwrap_or("cxone")
        .trim()
        .to_ascii_lowercase();
    if !matches!(edition.as_str(), "cxone" | "cxsast" | "sca") {
        return Err(AppError::bad_request(
            "Checkmarx edition must be 'cxone', 'cxsast', or 'sca'.",
        ));
    }
    let project_id = cfg
        .get("projectId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if project_id.len() > 128 || project_id.chars().any(char::is_control) {
        return Err(AppError::bad_request("Invalid Checkmarx projectId."));
    }
    let auth_flow = cfg
        .get("authFlow")
        .and_then(Value::as_str)
        .unwrap_or("bearer")
        .trim()
        .to_ascii_lowercase();
    if !matches!(auth_flow.as_str(), "bearer" | "oauth_client") {
        return Err(AppError::bad_request(
            "Checkmarx authFlow must be 'bearer' or 'oauth_client'.",
        ));
    }
    let raw_iam = cfg
        .get("iamTokenUrl")
        .or_else(|| cfg.get("tokenUrl"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let iam_url = if raw_iam.is_empty() {
        if auth_flow == "oauth_client" {
            return Err(AppError::bad_request(
                "iamTokenUrl is required for Checkmarx oauth_client flow.",
            ));
        }
        String::new()
    } else {
        crate::integrations::valid_url(raw_iam)?
    };
    Ok(json!({
        "edition": edition,
        "projectId": project_id,
        "authFlow": auth_flow,
        "iamTokenUrl": iam_url,
    }))
}

pub(crate) fn canonical_dedup_key(
    rule_id: &str,
    file_path: &str,
    line: u64,
    package_name: &str,
    installed_version: &str,
) -> String {
    let norm_rule = rule_id.trim().to_ascii_lowercase();
    let raw = if !package_name.trim().is_empty() {
        format!(
            "sca:{}:{}:{}",
            norm_rule,
            package_name.trim().to_ascii_lowercase(),
            installed_version.trim()
        )
    } else {
        let norm_file = file_path
            .trim()
            .replace('\\', "/")
            .trim_start_matches("./")
            .to_ascii_lowercase();
        format!("loc:{norm_rule}:{norm_file}:{line}")
    };
    format!("sha256:{}", hex::encode(Sha256::digest(raw.as_bytes())))
}

pub(crate) async fn resolve_token(
    client: &reqwest::Client,
    cfg: &Value,
    raw_token: &str,
) -> Result<String, AppError> {
    if cfg.get("authFlow").and_then(Value::as_str) != Some("oauth_client") {
        return Ok(raw_token.to_owned());
    }
    let Some((client_id, client_secret)) = raw_token.split_once(':') else {
        return Err(AppError::bad_request(
            "Checkmarx oauth_client token must be formatted as client_id:client_secret.",
        ));
    };
    if client_id.trim().is_empty() || client_secret.trim().is_empty() {
        return Err(AppError::bad_request(
            "Checkmarx oauth_client credentials cannot be empty.",
        ));
    }
    let iam_url = cfg
        .get("iamTokenUrl")
        .or_else(|| cfg.get("tokenUrl"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let safe_iam = crate::integrations::check_outbound_dns(iam_url).await?;
    let resp = client
        .post(&safe_iam)
        .form(&[
            ("grant_type", "client_credentials"),
            ("client_id", client_id.trim()),
            ("client_secret", client_secret.trim()),
        ])
        .send()
        .await
        .map_err(|_| AppError::bad_request("Failed to connect to Checkmarx IAM endpoint."))?;
    if resp.status().as_u16() == 401 || resp.status().as_u16() == 403 {
        return Err(AppError::forbidden("Checkmarx IAM authentication denied."));
    }
    if !resp.status().is_success() {
        return Err(AppError::bad_request(format!(
            "Checkmarx IAM returned HTTP {}.",
            resp.status()
        )));
    }
    let body = crate::body_limited(resp, 256_000).await?;
    let parsed: Value = serde_json::from_str(&body).unwrap_or_else(|_| json!({}));
    let access = parsed["access_token"].as_str().unwrap_or("").trim();
    if access.is_empty() {
        return Err(AppError::bad_request(
            "Checkmarx IAM response omitted access_token.",
        ));
    }
    Ok(access.to_owned())
}

pub(crate) async fn probe_checkmarx(
    client: &reqwest::Client,
    base: &str,
    cfg: &Value,
    raw_token: &str,
    auth_type: &str,
) -> Result<reqwest::Response, reqwest::Error> {
    let token = match resolve_token(client, cfg, raw_token).await {
        Ok(tok) => tok,
        Err(_) => raw_token.to_owned(),
    };
    let effective_auth = if cfg.get("authFlow").and_then(Value::as_str) == Some("oauth_client") {
        "bearer"
    } else {
        auth_type
    };
    let edition = cfg
        .get("edition")
        .and_then(Value::as_str)
        .unwrap_or("cxone");
    let primary = format!("{base}/api/scans?limit=1");
    let resp = super::connectors::apply_auth(client.get(&primary), effective_auth, &token)
        .send()
        .await?;
    if edition == "cxsast" && resp.status().as_u16() == 404 {
        let fallback = format!("{base}/api/sast-results?limit=1");
        return super::connectors::apply_auth(client.get(&fallback), effective_auth, &token)
            .send()
            .await;
    }
    Ok(resp)
}

fn parse_package_lock(root: &Path, out: &mut Vec<LockfilePkg>) {
    let file = root.join("package-lock.json");
    let Ok(raw) = std::fs::read_to_string(&file) else {
        return;
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return;
    };
    if let Some(packages) = parsed.get("packages").and_then(Value::as_object) {
        for (key, val) in packages {
            let Some(name) = key
                .rsplit("node_modules/")
                .next()
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            if let Some(ver) = val.get("version").and_then(Value::as_str) {
                out.push(LockfilePkg {
                    ecosystem: "npm".into(),
                    name: name.to_owned(),
                    version: ver.to_owned(),
                    path: "package-lock.json".into(),
                });
            }
        }
    }
    if let Some(deps) = parsed.get("dependencies").and_then(Value::as_object) {
        for (name, val) in deps {
            if let Some(ver) = val.get("version").and_then(Value::as_str) {
                out.push(LockfilePkg {
                    ecosystem: "npm".into(),
                    name: name.clone(),
                    version: ver.to_owned(),
                    path: "package-lock.json".into(),
                });
            }
        }
    }
}

fn parse_cargo_lock(root: &Path, out: &mut Vec<LockfilePkg>) {
    let file = root.join("Cargo.lock");
    let Ok(raw) = std::fs::read_to_string(&file) else {
        return;
    };
    let mut name = String::new();
    let mut version = String::new();
    for line in raw.lines().chain(std::iter::once("[[package]]")) {
        let trimmed = line.trim();
        if trimmed == "[[package]]" {
            if !name.is_empty() && !version.is_empty() {
                out.push(LockfilePkg {
                    ecosystem: "cargo".into(),
                    name: std::mem::take(&mut name),
                    version: std::mem::take(&mut version),
                    path: "Cargo.lock".into(),
                });
            } else {
                name.clear();
                version.clear();
            }
        } else if let Some(rest) = trimmed.strip_prefix("name = ") {
            name = rest.trim_matches('"').to_owned();
        } else if let Some(rest) = trimmed.strip_prefix("version = ") {
            version = rest.trim_matches('"').to_owned();
        }
    }
}

fn parse_pom_xml(root: &Path, out: &mut Vec<LockfilePkg>) {
    let file = root.join("pom.xml");
    let Ok(raw) = std::fs::read_to_string(&file) else {
        return;
    };
    for block in raw.split("<dependency>").skip(1) {
        let segment = block.split("</dependency>").next().unwrap_or("");
        let artifact = extract_xml_tag(segment, "artifactId");
        let version = extract_xml_tag(segment, "version");
        if !artifact.is_empty() && !version.is_empty() {
            out.push(LockfilePkg {
                ecosystem: "maven".into(),
                name: artifact,
                version,
                path: "pom.xml".into(),
            });
        }
    }
}

fn extract_xml_tag(xml: &str, tag: &str) -> String {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    xml.split_once(&open)
        .and_then(|(_, rest)| rest.split_once(&close))
        .map(|(val, _)| val.trim().to_owned())
        .unwrap_or_default()
}

pub(crate) fn scan_lockfiles(repo_root: &Path) -> (Vec<LockfilePkg>, Option<String>) {
    let mut pkgs = Vec::new();
    parse_package_lock(repo_root, &mut pkgs);
    parse_cargo_lock(repo_root, &mut pkgs);
    parse_pom_xml(repo_root, &mut pkgs);
    let default_lock = if repo_root.join("package-lock.json").is_file() {
        Some("package-lock.json".to_owned())
    } else if repo_root.join("Cargo.lock").is_file() {
        Some("Cargo.lock".to_owned())
    } else if repo_root.join("pom.xml").is_file() {
        Some("pom.xml".to_owned())
    } else {
        None
    };
    (pkgs, default_lock)
}

fn match_package(
    pkgs: &[LockfilePkg],
    default_lock: Option<&str>,
    ecosystem: &str,
    pkg_name: &str,
    installed: &str,
) -> (Value, Value) {
    if pkgs.is_empty() && default_lock.is_none() {
        return (Value::Null, Value::Null);
    }
    let norm_name = pkg_name.trim().to_ascii_lowercase();
    let norm_eco = ecosystem.trim().to_ascii_lowercase();
    let candidates: Vec<&LockfilePkg> = pkgs
        .iter()
        .filter(|p| {
            p.name.to_ascii_lowercase() == norm_name
                && (norm_eco.is_empty() || p.ecosystem == norm_eco)
        })
        .collect();
    if candidates.is_empty() {
        return (
            json!("not_found"),
            default_lock.map(|p| json!(p)).unwrap_or(Value::Null),
        );
    }
    if let Some(exact) = candidates.iter().find(|p| p.version == installed.trim()) {
        return (json!("matched"), json!(exact.path));
    }
    (json!("version_mismatch"), json!(candidates[0].path))
}

fn normalize_severity(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "critical" => "critical",
        "high" | "error" => "high",
        "medium" | "warning" => "medium",
        "low" | "note" => "low",
        _ => "info",
    }
}

fn extract_findings(parsed: &Value, default_scanner: &str) -> (Vec<Value>, String) {
    let raw_list = parsed
        .get("results")
        .or_else(|| parsed.get("sastResults"))
        .or_else(|| parsed.get("vulnerabilities"))
        .or_else(|| parsed.get("packages"))
        .or_else(|| parsed.get("data"))
        .and_then(Value::as_array)
        .or_else(|| parsed.as_array())
        .cloned()
        .unwrap_or_default();

    let mut commit_sha = parsed["commitSha"]
        .as_str()
        .or_else(|| parsed["commit"].as_str())
        .unwrap_or("")
        .to_owned();

    let mut out = Vec::new();
    for (idx, item) in raw_list.into_iter().take(MAX_FINDINGS).enumerate() {
        let scanner_raw = item["scanner"]
            .as_str()
            .or_else(|| item["type"].as_str())
            .unwrap_or(default_scanner)
            .to_ascii_lowercase();
        let scanner = if scanner_raw.contains("sca") || item.get("packageName").is_some() {
            "sca"
        } else if scanner_raw.contains("iac") || scanner_raw.contains("kics") {
            "iac"
        } else {
            "sast"
        };
        let data = &item["data"];
        let vuln = &item["vulnerabilityDetails"];
        let pkg_data = &data["packageData"];
        let package_name = item["packageName"]
            .as_str()
            .or_else(|| data["packageName"].as_str())
            .or_else(|| pkg_data["name"].as_str())
            .or_else(|| item["package"]["name"].as_str())
            .unwrap_or("")
            .trim()
            .to_owned();
        let installed_ver = item["installedVersion"]
            .as_str()
            .or_else(|| data["packageVersion"].as_str())
            .or_else(|| pkg_data["version"].as_str())
            .or_else(|| item["package"]["version"].as_str())
            .unwrap_or("")
            .trim()
            .to_owned();
        let fixed_ver = item["fixedVersion"]
            .as_str()
            .or_else(|| data["recommendedVersion"].as_str())
            .or_else(|| vuln["fixedVersion"].as_str())
            .unwrap_or("")
            .trim()
            .to_owned();
        let ecosystem = item["ecosystem"]
            .as_str()
            .or_else(|| data["packageManager"].as_str())
            .or_else(|| pkg_data["type"].as_str())
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        let rule_id = item["ruleId"]
            .as_str()
            .or_else(|| vuln["cveName"].as_str())
            .or_else(|| item["cve"].as_str())
            .or_else(|| data["queryName"].as_str())
            .or_else(|| data["ruleName"].as_str())
            .or_else(|| item["queryName"].as_str())
            .unwrap_or("checkmarx-finding")
            .trim()
            .to_owned();
        let node = &data["nodes"][0];
        let file_path = item["filePath"]
            .as_str()
            .or_else(|| item["fileName"].as_str())
            .or_else(|| node["fileName"].as_str())
            .unwrap_or("")
            .trim()
            .to_owned();
        let line = item["line"]
            .as_u64()
            .or_else(|| node["line"].as_u64())
            .unwrap_or(0);
        let item_commit = item["commitSha"]
            .as_str()
            .or_else(|| data["commitSha"].as_str())
            .unwrap_or("");
        if commit_sha.is_empty() && !item_commit.is_empty() {
            commit_sha = item_commit.to_owned();
        }
        let severity = normalize_severity(
            item["severity"]
                .as_str()
                .unwrap_or("medium"),
        );
        let finding_id = item["findingId"]
            .as_str()
            .or_else(|| item["id"].as_str())
            .or_else(|| item["similarityId"].as_str())
            .map(String::from)
            .unwrap_or_else(|| format!("cx-{scanner}-{}", idx + 1));
        let dedup_key = canonical_dedup_key(
            &rule_id,
            &file_path,
            line,
            &package_name,
            &installed_ver,
        );
        out.push(json!({
            "findingId": finding_id,
            "scanner": scanner,
            "severity": severity,
            "ruleId": rule_id,
            "ecosystem": ecosystem,
            "packageName": package_name,
            "installedVersion": installed_ver,
            "fixedVersion": fixed_ver,
            "filePath": file_path,
            "line": line,
            "commitSha": item_commit,
            "dedupKey": dedup_key,
            "sarifMatchItemId": Value::Null,
        }));
    }
    (out, commit_sha)
}

async fn fetch_sca_export(
    client: &reqwest::Client,
    base: &str,
    auth_type: &str,
    token: &str,
    scan_key: &str,
) -> Result<(String, Value), AppError> {
    let req_url = format!("{base}/api/sca/export/requests");
    let create_resp = super::connectors::apply_auth(client.post(&req_url), auth_type, token)
        .json(&json!({ "ScanId": scan_key, "FileFormat": "Json" }))
        .send()
        .await
        .map_err(|_| AppError::bad_request("Failed to request Checkmarx SCA export."))?;
    if create_resp.status().as_u16() == 401 || create_resp.status().as_u16() == 403 {
        return Err(AppError::forbidden(
            "Read permission denied by Checkmarx SCA export.",
        ));
    }
    if !create_resp.status().is_success() {
        return Err(AppError::bad_request(format!(
            "Checkmarx SCA export returned HTTP {}.",
            create_resp.status()
        )));
    }
    let create_text = crate::body_limited(create_resp, 256_000).await?;
    let create_json: Value = serde_json::from_str(&create_text).unwrap_or_else(|_| json!({}));
    let export_id = create_json["exportId"]
        .as_str()
        .or_else(|| create_json["id"].as_str())
        .unwrap_or("")
        .trim();
    if export_id.is_empty() {
        return Err(AppError::bad_request(
            "Checkmarx SCA export response omitted exportId.",
        ));
    }
    let enc_id = super::connectors::encode_segment(export_id);
    let poll_url = format!("{base}/api/sca/export/requests?exportId={enc_id}");
    for _ in 0..5 {
        let poll_resp = super::connectors::apply_auth(client.get(&poll_url), auth_type, token)
            .send()
            .await
            .map_err(|_| AppError::bad_request("Failed to poll Checkmarx SCA export."))?;
        if poll_resp.status().is_success() {
            let poll_text = crate::body_limited(poll_resp, 256_000).await?;
            let poll_json: Value = serde_json::from_str(&poll_text).unwrap_or_else(|_| json!({}));
            let st = poll_json["exportStatus"]
                .as_str()
                .or_else(|| poll_json["status"].as_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if st == "completed" || st == "ready" || st.is_empty() {
                break;
            }
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let dl_url = format!("{base}/api/sca/export/requests/{enc_id}/download");
    let dl_resp = super::connectors::apply_auth(client.get(&dl_url), auth_type, token)
        .send()
        .await
        .map_err(|_| AppError::bad_request("Failed to download Checkmarx SCA export."))?;
    if !dl_resp.status().is_success() {
        return Err(AppError::bad_request(format!(
            "Checkmarx SCA download returned HTTP {}.",
            dl_resp.status()
        )));
    }
    let dl_text = crate::body_limited(dl_resp, MAX_BODY_BYTES).await?;
    let parsed: Value = serde_json::from_str(&dl_text).unwrap_or_else(|_| json!({}));
    Ok((dl_url, parsed))
}

fn load_existing_dedup_map(
    state: &AppState,
    case_id: &str,
    user_id: &str,
) -> Result<HashMap<String, String>, AppError> {
    let rows = state.db.query(
        "SELECT id, dedup_key, metadata_json FROM evidence_items WHERE case_id=? AND user_id=? AND source_type IN ('sarif','ci_run')",
        &[json!(case_id), json!(user_id)],
    )?;
    let mut map = HashMap::new();
    for row in rows {
        let item_id = row["id"].as_str().unwrap_or("").to_owned();
        if item_id.is_empty() {
            continue;
        }
        if let Some(dk) = row["dedup_key"].as_str().filter(|s| !s.is_empty()) {
            map.insert(dk.to_owned(), item_id.clone());
        }
        if let Ok(meta) =
            serde_json::from_str::<Value>(row["metadata_json"].as_str().unwrap_or("{}"))
        {
            if let Some(ck) = meta["canonicalDedupKey"].as_str().filter(|s| !s.is_empty()) {
                map.insert(ck.to_owned(), item_id.clone());
            }
            if let Some(arr) = meta["findings"].as_array() {
                for f in arr {
                    if let Some(fk) = f["dedupKey"].as_str().filter(|s| !s.is_empty()) {
                        map.insert(fk.to_owned(), item_id.clone());
                    }
                }
            }
        }
    }
    Ok(map)
}

pub(crate) async fn fetch_checkmarx_evidence(
    state: &AppState,
    user_id: &str,
    case_row: &Value,
    row: &Value,
    scan_key: &str,
    raw_token: &str,
) -> Result<Value, AppError> {
    let base = crate::integrations::check_outbound_dns(row["base_url"].as_str().unwrap_or("")).await?;
    let client = super::connectors::http_client_for(row)?;
    let cfg: Value = serde_json::from_str(row["config_json"].as_str().unwrap_or("{}"))
        .unwrap_or_else(|_| json!({}));
    let edition = cfg
        .get("edition")
        .and_then(Value::as_str)
        .unwrap_or("cxone");
    let token = resolve_token(&client, &cfg, raw_token).await?;
    let auth_type = if cfg.get("authFlow").and_then(Value::as_str) == Some("oauth_client") {
        "bearer"
    } else {
        row["auth_type"].as_str().unwrap_or("bearer")
    };
    let enc_key = super::connectors::encode_segment(scan_key);

    let (source_url, parsed) = match edition {
        "cxsast" => {
            let sast_url = format!("{base}/api/sast-results?scan-id={enc_key}&limit=100&offset=0");
            let resp = super::connectors::apply_auth(client.get(&sast_url), auth_type, &token)
                .send()
                .await
                .map_err(|_| AppError::bad_request("Failed to connect to Checkmarx CxSAST."))?;
            if resp.status().as_u16() == 404 {
                let alt_url = format!("{base}/api/results/?scan-id={enc_key}&limit=100&offset=0");
                let alt_resp =
                    super::connectors::apply_auth(client.get(&alt_url), auth_type, &token)
                        .send()
                        .await
                        .map_err(|_| AppError::bad_request("Failed to connect to Checkmarx."))?;
                if alt_resp.status().as_u16() == 401 || alt_resp.status().as_u16() == 403 {
                    return Err(AppError::forbidden("Read permission denied by Checkmarx."));
                }
                if !alt_resp.status().is_success() {
                    return Err(AppError::bad_request(format!(
                        "Checkmarx returned HTTP {}.",
                        alt_resp.status()
                    )));
                }
                let text = crate::body_limited(alt_resp, MAX_BODY_BYTES).await?;
                (alt_url, serde_json::from_str(&text).unwrap_or_else(|_| json!({})))
            } else {
                if resp.status().as_u16() == 401 || resp.status().as_u16() == 403 {
                    return Err(AppError::forbidden("Read permission denied by Checkmarx."));
                }
                if !resp.status().is_success() {
                    return Err(AppError::bad_request(format!(
                        "Checkmarx returned HTTP {}.",
                        resp.status()
                    )));
                }
                let text = crate::body_limited(resp, MAX_BODY_BYTES).await?;
                (sast_url, serde_json::from_str(&text).unwrap_or_else(|_| json!({})))
            }
        }
        "sca" => {
            let results_url = format!("{base}/api/results/?scan-id={enc_key}&limit=100&offset=0");
            let resp = super::connectors::apply_auth(client.get(&results_url), auth_type, &token)
                .send()
                .await
                .map_err(|_| AppError::bad_request("Failed to connect to Checkmarx SCA."))?;
            if resp.status().as_u16() == 401 || resp.status().as_u16() == 403 {
                return Err(AppError::forbidden("Read permission denied by Checkmarx."));
            }
            if resp.status().is_success() {
                let text = crate::body_limited(resp, MAX_BODY_BYTES).await?;
                let parsed: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({}));
                if parsed["results"].as_array().is_some_and(|a| !a.is_empty())
                    || parsed["vulnerabilities"]
                        .as_array()
                        .is_some_and(|a| !a.is_empty())
                {
                    (results_url, parsed)
                } else {
                    fetch_sca_export(&client, &base, auth_type, &token, scan_key).await?
                }
            } else {
                fetch_sca_export(&client, &base, auth_type, &token, scan_key).await?
            }
        }
        _ => {
            let url = format!("{base}/api/results/?scan-id={enc_key}&limit=100&offset=0");
            let resp = super::connectors::apply_auth(client.get(&url), auth_type, &token)
                .send()
                .await
                .map_err(|_| AppError::bad_request("Failed to connect to Checkmarx One."))?;
            if resp.status().as_u16() == 401 || resp.status().as_u16() == 403 {
                return Err(AppError::forbidden("Read permission denied by Checkmarx."));
            }
            if !resp.status().is_success() {
                return Err(AppError::bad_request(format!(
                    "Checkmarx returned HTTP {}.",
                    resp.status()
                )));
            }
            let text = crate::body_limited(resp, MAX_BODY_BYTES).await?;
            (url, serde_json::from_str(&text).unwrap_or_else(|_| json!({})))
        }
    };

    let default_scanner = match edition {
        "sca" => "sca",
        "cxsast" => "sast",
        _ => "sast",
    };
    let (mut findings, commit_sha) = extract_findings(&parsed, default_scanner);

    let repo_raw = case_row["repo_path"].as_str().unwrap_or("").trim().to_owned();
    let (lock_pkgs, default_lock) = if !repo_raw.is_empty()
        && let Ok(root) = super::git_apply::validate_repo_root_for_user(state, user_id, &repo_raw)
    {
        tokio::task::spawn_blocking(move || scan_lockfiles(&root))
            .await
            .unwrap_or_default()
    } else {
        (Vec::new(), None)
    };

    let case_id = case_row["id"].as_str().unwrap_or("");
    let existing_dedup = load_existing_dedup_map(state, case_id, user_id)?;
    let mut duplicates_skipped = 0usize;
    let mut new_findings = Vec::new();
    let mut seen_new = HashSet::new();
    let (mut critical, mut high, mut medium, mut low) = (0usize, 0usize, 0usize, 0usize);

    for f in &mut findings {
        match f["severity"].as_str().unwrap_or("") {
            "critical" => critical += 1,
            "high" => high += 1,
            "medium" => medium += 1,
            "low" => low += 1,
            _ => {}
        }
        let pkg = f["packageName"].as_str().unwrap_or("");
        if !pkg.is_empty() {
            let (l_match, l_path) = match_package(
                &lock_pkgs,
                default_lock.as_deref(),
                f["ecosystem"].as_str().unwrap_or(""),
                pkg,
                f["installedVersion"].as_str().unwrap_or(""),
            );
            f["lockfileMatch"] = l_match;
            f["lockfilePath"] = l_path;
        } else {
            f["lockfileMatch"] = Value::Null;
            f["lockfilePath"] = Value::Null;
        }
        let dk = f["dedupKey"].as_str().unwrap_or("").to_owned();
        if let Some(matched_id) = existing_dedup.get(&dk) {
            f["sarifMatchItemId"] = json!(matched_id);
            duplicates_skipped += 1;
        } else if seen_new.insert(dk) {
            new_findings.push(f.clone());
        } else {
            duplicates_skipped += 1;
        }
    }

    let redactor = super::policies::redactor(state, user_id);
    let mut changed_findings = false;
    let mut safe_findings = findings.clone();
    for finding in &mut safe_findings {
        let dedup_key = finding["dedupKey"].take();
        let sarif_match_id = finding["sarifMatchItemId"].take();
        changed_findings |= redactor.redact_json(finding, false);
        finding["dedupKey"] = dedup_key;
        finding["sarifMatchItemId"] = sarif_match_id;
    }

    let mut meta = json!({
        "kind": "checkmarx",
        "edition": edition,
        "runKey": scan_key,
        "commitSha": commit_sha,
        "summary": {
            "critical": critical,
            "high": high,
            "medium": medium,
            "low": low,
        },
    });
    let changed_meta = redactor.redact_json(&mut meta, false);
    let safe_source = redactor.redact(&source_url);
    meta["connectorId"] = row["id"].clone();
    meta["findings"] = json!(safe_findings);

    if !findings.is_empty() && new_findings.is_empty() {
        return Ok(json!({
            "itemId": Value::Null,
            "sourceUrl": safe_source,
            "duplicatesSkipped": duplicates_skipped,
            "metadata": meta,
        }));
    }

    let lines: Vec<String> = new_findings
        .iter()
        .take(25)
        .map(|f| {
            let sev = f["severity"].as_str().unwrap_or("info");
            let rule = f["ruleId"].as_str().unwrap_or("");
            let pkg = f["packageName"].as_str().unwrap_or("");
            if !pkg.is_empty() {
                format!(
                    "- [{sev}] {rule} {pkg}@{} -> fixed {} (lockfile: {})",
                    f["installedVersion"].as_str().unwrap_or(""),
                    f["fixedVersion"].as_str().unwrap_or("n/a"),
                    f["lockfileMatch"].as_str().unwrap_or("unscanned"),
                )
            } else {
                format!(
                    "- [{sev}] {rule} {}:{}",
                    f["filePath"].as_str().unwrap_or(""),
                    f["line"].as_u64().unwrap_or(0),
                )
            }
        })
        .collect();
    let summary_text = format!(
        "Checkmarx ({edition}) Scan: {scan_key}\nCommit: {commit_sha}\nSeverity: critical={critical}, high={high}, medium={medium}, low={low}\nNew findings: {} | Duplicates skipped: {duplicates_skipped}\n{}",
        new_findings.len(),
        lines.join("\n")
    );
    let redacted = redactor.redact(&summary_text);
    let redaction_status = if redacted != summary_text || safe_source != source_url || changed_meta || changed_findings {
        "redacted"
    } else {
        "clean"
    };
    let primary_dedup = new_findings
        .first()
        .and_then(|f| f["dedupKey"].as_str())
        .unwrap_or("");
    let item_id = uuid::Uuid::new_v4().to_string();
    state.db.execute(
        "INSERT INTO evidence_items(id,case_id,user_id,source_type,source_url,source_time,redaction_status,dedup_key,content,metadata_json) VALUES(?,?,?,?,?,?,?,?,?,?)",
        &[
            json!(item_id),
            json!(case_id),
            json!(user_id),
            json!("ci_run"),
            json!(safe_source),
            json!(chrono::Utc::now().to_rfc3339()),
            json!(redaction_status),
            json!(primary_dedup),
            json!(redacted),
            json!(meta.to_string()),
        ],
    )?;

    Ok(json!({
        "itemId": item_id,
        "sourceUrl": safe_source,
        "duplicatesSkipped": duplicates_skipped,
        "metadata": meta,
    }))
}
