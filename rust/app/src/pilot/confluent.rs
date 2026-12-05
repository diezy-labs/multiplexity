use crate::{AppError, AppState};
use serde_json::{Value, json};

const MAX_BODY_BYTES: usize = 2_000_000;
const MAX_GROUPS: usize = 20;
const MAX_SUBJECTS: usize = 30;

pub(crate) fn validate_config(body: &Value) -> Result<Value, AppError> {
    let cfg = body.get("configJson").unwrap_or(&Value::Null);
    let mode = cfg
        .get("mode")
        .and_then(Value::as_str)
        .unwrap_or("cloud")
        .trim()
        .to_ascii_lowercase();
    if !matches!(mode.as_str(), "cloud" | "platform") {
        return Err(AppError::bad_request(
            "Confluent mode must be 'cloud' or 'platform'.",
        ));
    }
    let cluster_id = cfg
        .get("clusterId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if cluster_id.len() > 128
        || !cluster_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
    {
        return Err(AppError::bad_request("Invalid Confluent clusterId."));
    }
    let raw_sr = cfg
        .get("schemaRegistryUrl")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let sr_url = if raw_sr.is_empty() {
        String::new()
    } else {
        crate::integrations::valid_url(raw_sr)?
    };
    let raw_console = cfg
        .get("consoleUrl")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let console_url = if raw_console.is_empty() {
        String::new()
    } else {
        crate::integrations::valid_url(raw_console)?
    };
    Ok(json!({
        "mode": mode,
        "clusterId": cluster_id,
        "schemaRegistryUrl": sr_url,
        "consoleUrl": console_url,
    }))
}

fn normalize_topics(parsed: &Value) -> Vec<Value> {
    let items = parsed
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| parsed.as_array())
        .cloned()
        .unwrap_or_default();
    items
        .into_iter()
        .filter_map(|item| match item {
            Value::String(name) => Some(json!({
                "name": name,
                "partitionsCount": Value::Null,
            })),
            Value::Object(obj) => {
                let name = obj
                    .get("topic_name")
                    .or_else(|| obj.get("name"))
                    .and_then(Value::as_str)?;
                let count = obj
                    .get("partitions_count")
                    .or_else(|| obj.get("partitionsCount"))
                    .and_then(Value::as_u64)
                    .or_else(|| {
                        obj.get("partitions")
                            .and_then(Value::as_array)
                            .map(|a| a.len() as u64)
                    });
                Some(json!({
                    "name": name,
                    "partitionsCount": count,
                }))
            }
            _ => None,
        })
        .collect()
}

async fn fetch_topics(
    client: &reqwest::Client,
    base: &str,
    auth_type: &str,
    token: &str,
    cluster_id: &str,
) -> Result<Vec<Value>, AppError> {
    let primary = if cluster_id.is_empty() {
        format!("{base}/topics")
    } else {
        format!(
            "{base}/kafka/v3/clusters/{}/topics",
            super::connectors::encode_segment(cluster_id)
        )
    };
    let resp = super::connectors::apply_auth(client.get(&primary), auth_type, token)
        .send()
        .await
        .map_err(|_| AppError::bad_request("Failed to fetch Confluent topic metadata."))?;
    let final_resp = if !cluster_id.is_empty() && resp.status().as_u16() == 404 {
        super::connectors::apply_auth(client.get(format!("{base}/topics")), auth_type, token)
            .send()
            .await
            .map_err(|_| AppError::bad_request("Failed to fetch Confluent topic metadata."))?
    } else {
        resp
    };
    if !final_resp.status().is_success() {
        return Err(AppError::bad_request(format!(
            "Confluent returned HTTP {}.",
            final_resp.status()
        )));
    }
    let text = crate::body_limited(final_resp, MAX_BODY_BYTES).await?;
    let parsed: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!([]));
    Ok(normalize_topics(&parsed))
}

async fn fetch_consumer_groups(
    client: &reqwest::Client,
    base: &str,
    auth_type: &str,
    token: &str,
    cluster_id: &str,
) -> (Vec<Value>, Option<String>) {
    if cluster_id.is_empty() {
        return (
            Vec::new(),
            Some("Configure clusterId to load consumer group lag.".to_owned()),
        );
    }
    let enc_cluster = super::connectors::encode_segment(cluster_id);
    let url = format!("{base}/kafka/v3/clusters/{enc_cluster}/consumer-groups");
    let Ok(resp) = super::connectors::apply_auth(client.get(&url), auth_type, token)
        .send()
        .await
    else {
        return (
            Vec::new(),
            Some("Failed to reach Kafka REST consumer groups endpoint.".to_owned()),
        );
    };
    if !resp.status().is_success() {
        return (
            Vec::new(),
            Some(format!(
                "HTTP {} from Kafka REST consumer groups endpoint",
                resp.status().as_u16()
            )),
        );
    }
    let Ok(text) = crate::body_limited(resp, MAX_BODY_BYTES).await else {
        return (
            Vec::new(),
            Some("Consumer group response exceeded size limit.".to_owned()),
        );
    };
    let parsed: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({}));
    let list = parsed
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| parsed.as_array())
        .cloned()
        .unwrap_or_default();

    let mut groups = Vec::new();
    let mut missing_lag = false;
    for item in list.into_iter().take(MAX_GROUPS) {
        let group_id = item["consumer_group_id"]
            .as_str()
            .or_else(|| item["groupId"].as_str())
            .unwrap_or("")
            .trim()
            .to_owned();
        if group_id.is_empty() {
            continue;
        }
        let state = item["state"].as_str().unwrap_or("UNKNOWN").to_owned();
        let enc_group = super::connectors::encode_segment(&group_id);
        let lag_url = format!(
            "{base}/kafka/v3/clusters/{enc_cluster}/consumer-groups/{enc_group}/lag-summary"
        );
        let (total_lag, max_lag) = match super::connectors::apply_auth(
            client.get(&lag_url),
            auth_type,
            token,
        )
        .send()
        .await
        {
            Ok(lr) if lr.status().is_success() => {
                let ltxt = crate::body_limited(lr, 256_000).await.unwrap_or_default();
                let lval: Value = serde_json::from_str(&ltxt).unwrap_or_else(|_| json!({}));
                (
                    lval.get("total_lag")
                        .or_else(|| lval.get("totalLag"))
                        .and_then(Value::as_u64),
                    lval.get("max_lag")
                        .or_else(|| lval.get("maxLag"))
                        .and_then(Value::as_u64),
                )
            }
            _ => (None, None),
        };
        missing_lag |= total_lag.is_none() || max_lag.is_none();
        groups.push(json!({
            "groupId": group_id,
            "state": state,
            "totalLag": total_lag,
            "maxLag": max_lag,
        }));
    }
    (groups, missing_lag.then(|| "Lag metrics are unavailable for some consumer groups.".to_owned()))
}

async fn fetch_schemas(
    client: &reqwest::Client,
    sr_url: &str,
    auth_type: &str,
    token: &str,
) -> (Vec<Value>, Option<String>) {
    if sr_url.is_empty() {
        return (Vec::new(), None);
    }
    let subjects_url = format!("{sr_url}/subjects");
    let Ok(resp) = super::connectors::apply_auth(client.get(&subjects_url), auth_type, token)
        .send()
        .await
    else {
        return (
            Vec::new(),
            Some("Failed to connect to Schema Registry (topics and lag loaded cleanly)".to_owned()),
        );
    };
    if !resp.status().is_success() {
        return (
            Vec::new(),
            Some(format!(
                "HTTP {} from Schema Registry (topics and lag loaded cleanly)",
                resp.status().as_u16()
            )),
        );
    }
    let Ok(text) = crate::body_limited(resp, MAX_BODY_BYTES).await else {
        return (
            Vec::new(),
            Some("Schema Registry response exceeded size limit.".to_owned()),
        );
    };
    let subjects: Vec<String> = serde_json::from_str(&text).unwrap_or_default();
    let global_compat = match super::connectors::apply_auth(
        client.get(format!("{sr_url}/config")),
        auth_type,
        token,
    )
    .send()
    .await
    {
        Ok(r) if r.status().is_success() => {
            let ct = crate::body_limited(r, 64_000).await.unwrap_or_default();
            serde_json::from_str::<Value>(&ct)
                .ok()
                .and_then(|v| v["compatibilityLevel"].as_str().map(String::from))
                .unwrap_or_default()
        }
        _ => String::new(),
    };

    let mut schemas = Vec::new();
    for subject in subjects.into_iter().take(MAX_SUBJECTS) {
        let enc_sub = super::connectors::encode_segment(&subject);
        let ver_url = format!("{sr_url}/subjects/{enc_sub}/versions/latest");
        let (latest_version, schema_type) =
            match super::connectors::apply_auth(client.get(&ver_url), auth_type, token)
                .send()
                .await
            {
                Ok(vr) if vr.status().is_success() => {
                    let vtxt = crate::body_limited(vr, 512_000).await.unwrap_or_default();
                    let vval: Value = serde_json::from_str(&vtxt).unwrap_or_else(|_| json!({}));
                    (
                        vval["version"].as_u64().unwrap_or(1),
                        vval["schemaType"].as_str().unwrap_or("AVRO").to_owned(),
                    )
                }
                _ => (1, "AVRO".to_owned()),
            };
        let cfg_url = format!("{sr_url}/config/{enc_sub}");
        let compatibility =
            match super::connectors::apply_auth(client.get(&cfg_url), auth_type, token)
                .send()
                .await
            {
                Ok(cr) if cr.status().is_success() => {
                    let ctxt = crate::body_limited(cr, 64_000).await.unwrap_or_default();
                    serde_json::from_str::<Value>(&ctxt)
                        .ok()
                        .and_then(|v| v["compatibilityLevel"].as_str().map(String::from))
                        .unwrap_or_else(|| global_compat.clone())
                }
                _ => global_compat.clone(),
            };
        schemas.push(json!({
            "subject": subject,
            "latestVersion": latest_version,
            "schemaType": schema_type,
            "compatibility": compatibility,
        }));
    }
    (schemas, None)
}

pub(crate) async fn fetch_metadata(
    state: &AppState,
    user_id: &str,
    connector_id: &str,
) -> Result<Value, AppError> {
    let row = state
        .db
        .one(
            "SELECT * FROM pilot_connectors WHERE id=? AND user_id=? AND kind='confluent'",
            &[json!(connector_id), json!(user_id)],
        )?
        .ok_or_else(|| AppError::not_found("Confluent connector not found."))?;
    if row["enabled"].as_i64().unwrap_or(1) == 0 {
        return Err(AppError::bad_request("Confluent connector is disabled."));
    }
    let token = state.db.decrypt(
        row["token_encrypted"].as_str().unwrap_or(""),
        row["token_iv"].as_str().unwrap_or(""),
        row["token_auth_tag"].as_str().unwrap_or(""),
    )?;
    let base =
        crate::integrations::check_outbound_dns(row["base_url"].as_str().unwrap_or("")).await?;
    let cfg: Value = serde_json::from_str(row["config_json"].as_str().unwrap_or("{}"))
        .unwrap_or_else(|_| json!({}));
    let mode = cfg["mode"].as_str().unwrap_or("cloud").to_owned();
    let cluster_id = cfg["clusterId"].as_str().unwrap_or("").trim().to_owned();
    let sr_raw = cfg["schemaRegistryUrl"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_owned();
    let sr_url = if sr_raw.is_empty() {
        String::new()
    } else {
        crate::integrations::check_outbound_dns(&sr_raw).await?
    };

    let auth_type = row["auth_type"].as_str().unwrap_or("bearer");
    let client = super::connectors::http_client_for(&row)?;
    let topics = fetch_topics(&client, &base, auth_type, &token, &cluster_id).await?;
    let (consumer_groups, cg_error) =
        fetch_consumer_groups(&client, &base, auth_type, &token, &cluster_id).await;
    let (schemas, sr_error) = fetch_schemas(&client, &sr_url, auth_type, &token).await;

    Ok(json!({
        "connectorId": connector_id,
        "mode": mode,
        "readOnly": true,
        "topics": topics,
        "consumerGroups": consumer_groups,
        "schemas": schemas,
        "partialErrors": {
            "topics": Value::Null,
            "consumerGroups": cg_error,
            "schemas": sr_error,
        },
    }))
}
