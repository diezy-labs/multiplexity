use crate::{AppError, AppState};
use serde_json::{Value, json};

const MAX_BODY_BYTES: usize = 2_000_000;
const JIRA_FIELDS: &str = "summary,status,assignee,priority,updated";

pub(crate) fn valid_issue_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 64
        && key.contains('-')
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn normalize_jira_issue(state: &AppState, user_id: &str, base: &str, issue: &Value) -> Value {
    let key = issue["key"].as_str().unwrap_or("");
    let fields = &issue["fields"];
    let raw_summary = fields["summary"].as_str().unwrap_or("");
    let summary = super::policies::redact_for_user(state, user_id, raw_summary);
    let status = fields["status"]["name"]
        .as_str()
        .unwrap_or("Unknown");
    let raw_assignee = fields["assignee"]["displayName"]
        .as_str()
        .or_else(|| fields["assignee"]["name"].as_str())
        .unwrap_or("Unassigned");
    let assignee = super::policies::redact_for_user(state, user_id, raw_assignee);
    let priority = fields["priority"]["name"]
        .as_str()
        .unwrap_or("");
    let updated_at = fields["updated"].as_str().unwrap_or("");
    let url = format!("{base}/browse/{key}");
    json!({
        "key": key,
        "summary": summary,
        "status": status,
        "assignee": assignee,
        "priority": priority,
        "updatedAt": updated_at,
        "url": url,
    })
}

pub(crate) async fn fetch_jira_issue_or_search(
    state: &AppState,
    user_id: &str,
    row: &Value,
    token: &str,
    issue_key: Option<&str>,
    jql: Option<&str>,
) -> Result<(String, Vec<Value>), AppError> {
    let base =
        crate::integrations::check_outbound_dns(row["base_url"].as_str().unwrap_or("")).await?;
    let auth_type = row["auth_type"].as_str().unwrap_or("bearer");
    let client = super::connectors::http_client_for(row)?;

    let url = if let Some(key) = issue_key.map(str::trim).filter(|s| !s.is_empty()) {
        if !valid_issue_key(key) {
            return Err(AppError::bad_request("Invalid Jira issue key."));
        }
        format!(
            "{base}/rest/api/2/issue/{}?fields={JIRA_FIELDS}",
            super::connectors::encode_segment(key)
        )
    } else if let Some(query) = jql.map(str::trim).filter(|s| !s.is_empty()) {
        if query.len() > 500 || query.chars().any(char::is_control) {
            return Err(AppError::bad_request("Invalid Jira JQL query."));
        }
        let enc_jql: String = url::form_urlencoded::byte_serialize(query.as_bytes()).collect();
        format!("{base}/rest/api/2/search?jql={enc_jql}&maxResults=20&fields={JIRA_FIELDS}")
    } else {
        return Err(AppError::bad_request(
            "Either issueKey or jql query is required.",
        ));
    };

    let resp = super::connectors::apply_auth(client.get(&url), auth_type, token)
        .send()
        .await
        .map_err(|_| AppError::bad_request("Failed to connect to Jira instance."))?;
    if resp.status().as_u16() == 401 || resp.status().as_u16() == 403 {
        return Err(AppError::forbidden(
            "Read permission denied by Jira instance.",
        ));
    }
    if resp.status().as_u16() == 404 {
        return Err(AppError::not_found("Jira issue not found."));
    }
    if !resp.status().is_success() {
        return Err(AppError::bad_request(format!(
            "Jira returned HTTP {}.",
            resp.status()
        )));
    }
    let text = crate::body_limited(resp, MAX_BODY_BYTES).await?;
    let parsed: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({}));

    let issues = if let Some(arr) = parsed.get("issues").and_then(Value::as_array) {
        arr.iter()
            .take(20)
            .map(|issue| normalize_jira_issue(state, user_id, &base, issue))
            .collect()
    } else if parsed.get("key").and_then(Value::as_str).is_some() {
        vec![normalize_jira_issue(state, user_id, &base, &parsed)]
    } else {
        Vec::new()
    };
    Ok((url, issues))
}

pub(crate) fn format_jira_evidence(issues: &[Value], run_key: &str) -> (String, Value) {
    if let Some(first) = issues.first() {
        let key = first["key"].as_str().unwrap_or(run_key);
        let summary = first["summary"].as_str().unwrap_or("");
        let status = first["status"].as_str().unwrap_or("");
        let assignee = first["assignee"].as_str().unwrap_or("Unassigned");
        let priority = first["priority"].as_str().unwrap_or("");
        let url = first["url"].as_str().unwrap_or("");
        let formatted = format!(
            "Jira Issue: {key}\nSummary: {summary}\nStatus: {status}\nAssignee: {assignee}\nPriority: {priority}\nURL: {url}"
        );
        let meta = json!({
            "kind": "jira",
            "runKey": key,
            "issueKey": key,
            "summary": summary,
            "status": status,
            "assignee": assignee,
            "priority": priority,
            "url": url,
            "issues": issues,
        });
        (formatted, meta)
    } else {
        (
            format!("Jira Issue: {run_key}\nNo matching issues found."),
            json!({ "kind": "jira", "runKey": run_key, "issues": [] }),
        )
    }
}

fn parse_bitbucket_pr(base: &str, pr: &Value) -> Value {
    let number = pr["id"].as_u64().unwrap_or(0);
    let title = pr["title"].as_str().unwrap_or("");
    let state = pr["state"].as_str().unwrap_or("OPEN");
    let source_branch = pr["fromRef"]["displayId"].as_str().unwrap_or("");
    let target_branch = pr["toRef"]["displayId"].as_str().unwrap_or("");
    let commit_sha = pr["fromRef"]["latestCommit"].as_str().unwrap_or("");
    let author = pr["author"]["user"]["displayName"]
        .as_str()
        .or_else(|| pr["author"]["user"]["name"].as_str())
        .unwrap_or("");
    let url = pr["links"]["self"]
        .as_array()
        .and_then(|arr| arr.first())
        .and_then(|v| v["href"].as_str())
        .unwrap_or(base);
    json!({
        "prNumber": number,
        "title": title,
        "state": state,
        "sourceBranch": source_branch,
        "targetBranch": target_branch,
        "commitSha": commit_sha,
        "author": author,
        "url": url,
    })
}

fn parse_ghes_pr(base: &str, pr: &Value) -> Value {
    let number = pr["number"].as_u64().unwrap_or(0);
    let title = pr["title"].as_str().unwrap_or("");
    let state = pr["state"].as_str().unwrap_or("open");
    let source_branch = pr["head"]["ref"].as_str().unwrap_or("");
    let target_branch = pr["base"]["ref"].as_str().unwrap_or("");
    let commit_sha = pr["head"]["sha"].as_str().unwrap_or("");
    let author = pr["user"]["login"].as_str().unwrap_or("");
    let url = pr["html_url"].as_str().unwrap_or(base);
    json!({
        "prNumber": number,
        "title": title,
        "state": state,
        "sourceBranch": source_branch,
        "targetBranch": target_branch,
        "commitSha": commit_sha,
        "author": author,
        "url": url,
    })
}

pub(crate) fn format_scm_summary(
    kind: &str,
    base: &str,
    run_key: &str,
    parsed: &Value,
) -> (String, Value) {
    let raw_items: Vec<&Value> = if let Some(arr) = parsed.get("values").and_then(Value::as_array) {
        arr.iter().take(10).collect()
    } else if let Some(arr) = parsed.as_array() {
        arr.iter().take(10).collect()
    } else if parsed.is_object() && (parsed.get("id").is_some() || parsed.get("number").is_some()) {
        vec![parsed]
    } else {
        Vec::new()
    };

    let pulls: Vec<Value> = raw_items
        .into_iter()
        .map(|pr| {
            if kind == "bitbucket" {
                parse_bitbucket_pr(base, pr)
            } else {
                parse_ghes_pr(base, pr)
            }
        })
        .collect();

    let label = if kind == "bitbucket" {
        "Bitbucket PR"
    } else {
        "GHES PR"
    };
    let lines: Vec<String> = pulls
        .iter()
        .map(|pr| {
            format!(
                "- #{} [{}] {} ({} -> {}, sha: {}, author: {}) {}",
                pr["prNumber"].as_u64().unwrap_or(0),
                pr["state"].as_str().unwrap_or(""),
                pr["title"].as_str().unwrap_or(""),
                pr["sourceBranch"].as_str().unwrap_or(""),
                pr["targetBranch"].as_str().unwrap_or(""),
                pr["commitSha"].as_str().unwrap_or(""),
                pr["author"].as_str().unwrap_or(""),
                pr["url"].as_str().unwrap_or(""),
            )
        })
        .collect();

    let formatted = if lines.is_empty() {
        format!("{label} Intake: {run_key}\nNo open pull requests found.")
    } else {
        format!("{label} Intake: {run_key}\n{}", lines.join("\n"))
    };

    let mut meta = if let Some(first) = pulls.first() {
        json!({
            "kind": kind,
            "runKey": run_key,
            "prNumber": first["prNumber"],
            "title": first["title"],
            "state": first["state"],
            "sourceBranch": first["sourceBranch"],
            "targetBranch": first["targetBranch"],
            "commitSha": first["commitSha"],
            "author": first["author"],
            "url": first["url"],
            "pullRequests": pulls,
        })
    } else {
        json!({
            "kind": kind,
            "runKey": run_key,
            "pullRequests": [],
        })
    };
    if let Some(obj) = meta.as_object_mut() {
        obj.entry("kind").or_insert_with(|| json!(kind));
    }
    (formatted, meta)
}
