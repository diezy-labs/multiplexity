use super::settings::text;
use crate::AppError;
use serde_json::{Value, json};
use std::{collections::HashMap, path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    sync::mpsc,
};
use tokio_util::sync::CancellationToken;

pub type Observer = mpsc::Sender<Value>;
struct ProcessTree {
    pid: Option<u32>,
    armed: bool,
}
impl Drop for ProcessTree {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        if let Some(pid) = self.pid {
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                let _ = std::process::Command::new("taskkill.exe")
                    .args(["/pid", &pid.to_string(), "/t", "/f"])
                    .creation_flags(0x08000000)
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn();
            }
            #[cfg(unix)]
            {
                let _ = std::process::Command::new("kill")
                    .args(["-TERM", "--", &format!("-{pid}")])
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn();
            }
        }
    }
}
pub async fn emit(observer: &Option<Observer>, value: Value) {
    if let Some(sender) = observer {
        let _ = sender.send(value).await;
    }
}

pub(super) fn environment(command: &mut tokio::process::Command) {
    let variables = [
        "PATH",
        "Path",
        "PATHEXT",
        "SystemRoot",
        "SYSTEMROOT",
        "WINDIR",
        "COMSPEC",
        "USERPROFILE",
        "HOME",
        "APPDATA",
        "LOCALAPPDATA",
        "TEMP",
        "TMP",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "NO_PROXY",
    ];
    command.env_clear().env("NODE_ENV", "production");
    for name in variables {
        if let Some(value) = std::env::var_os(name) {
            command.env(name, value);
        }
    }
}

/// `/usr/bin` xcrun shims the agent commonly runs; each needs its own entry in the cache.
const XCRUN_SHIMS: [&str; 4] = ["git", "python3", "clang", "make"];

/// Fill the `xcrun` cache the shims need, so a sandbox that cannot write finds it ready.
pub async fn warm_xcrun_cache(cache: &Path) {
    // Sequential on purpose: xcrun rewrites the one db file with temp file + rename.
    for tool in XCRUN_SHIMS {
        warm_shim(tool, cache).await;
    }
}

async fn warm_shim(tool: &str, cache: &Path) {
    let mut command = tokio::process::Command::new(tool);
    environment(&mut command);
    command
        .env("xcrun_db", cache)
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let warmed = tokio::time::timeout(Duration::from_secs(10), command.status()).await;
    let reason = match warmed {
        Ok(Ok(status)) if status.success() => return,
        Ok(Ok(status)) => format!("exit status {status}"),
        Ok(Err(error)) => format!("spawn failed: {:?}", error.kind()),
        Err(_) => "timed out".to_string(),
    };
    tracing::warn!(%reason, tool, "cannot warm the tool cache; it may print a cache warning in the sandbox");
}

pub async fn stop_process(child: &mut tokio::process::Child) {
    #[cfg(windows)]
    if let Some(pid) = child.id() {
        let mut killer = tokio::process::Command::new("taskkill.exe");
        killer
            .args(["/pid", &pid.to_string(), "/t", "/f"])
            .creation_flags(0x08000000)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        let _ = tokio::time::timeout(Duration::from_secs(5), killer.status()).await;
    }
    let _ = child.kill().await;
    let _ = child.wait().await;
}

/// Raw result of a finished CLI process; callers decide how to treat the exit code.
pub struct Finished {
    pub stdout: String,
    pub stderr: String,
    pub code: Option<i32>,
}

impl Finished {
    /// Turn a non-zero exit into a specific, redacted error.
    pub fn check(&self, provider: &str) -> Result<(), AppError> {
        if self.code == Some(0) {
            return Ok(());
        }
        Err(AppError::bad_request(describe_failure(
            provider,
            self.code,
            &self.stdout,
            &self.stderr,
        )))
    }
}

fn label(provider: &str) -> &'static str {
    match provider {
        "antigravity" => "Antigravity",
        "codex" => "Codex",
        "kiro" => "Kiro",
        _ => "CLI",
    }
}

/// Mask token-like values so stderr can be shown to the user.
pub fn redact(input: &str) -> String {
    const PATTERNS: [&str; 3] = [
        r"(?i)(bearer|basic)\s+[A-Za-z0-9._~+/=-]+",
        r"(?i)(api[_-]?key|token|secret|password|authorization)(\s*[=:]\s*|\s+)[^\s,;]+",
        r"\b(AIza|sk-|ghp_|ya29\.|xox[bp]-)[A-Za-z0-9._-]+",
    ];
    let mut text = input.to_owned();
    for pattern in PATTERNS {
        if let Ok(expression) = regex::Regex::new(pattern) {
            text = expression.replace_all(&text, "[redacted]").into_owned();
        }
    }
    text
}

/// Empty string or a newline-prefixed redacted stderr tail for appending to a message.
pub fn stderr_detail(stderr: &str) -> String {
    let tail = stderr_tail(stderr);
    if tail.is_empty() {
        tail
    } else {
        format!("\n{tail}")
    }
}

fn stderr_tail(stderr: &str) -> String {
    let lines: Vec<&str> = stderr.lines().filter(|l| !l.trim().is_empty()).collect();
    let tail = lines[lines.len().saturating_sub(20)..].join("\n");
    let tail: String = redact(&tail).chars().take(2000).collect();
    tail
}

/// Error text carried by the last Antigravity `result` event, if any.
fn result_error(stdout: &str) -> Option<String> {
    stdout
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .filter(|v| text(v, "event") == "result")
        .map(|v| text(&v["result"], "error").to_owned())
        .rfind(|e| !e.is_empty())
}

/// Classify a failed run as login-required, policy-denied or a plain exit failure.
pub fn describe_failure(provider: &str, code: Option<i32>, stdout: &str, stderr: &str) -> String {
    let name = label(provider);
    let detail = result_error(stdout)
        .map(|e| stderr_tail(&e))
        .filter(|e| !e.is_empty())
        .unwrap_or_else(|| stderr_tail(stderr));
    let lower = detail.to_lowercase();
    let cause = if [
        "log in",
        "login",
        "sign in",
        "sign-in",
        "unauthenticated",
        "unauthorized",
        "not authenticated",
        "expired",
        "401",
    ]
    .iter()
    .any(|k| lower.contains(k))
    {
        format!("{name} needs login. Sign in with the official CLI, then retry.")
    } else if [
        "permission",
        "denied",
        "policy",
        "blocked",
        "forbidden",
        "403",
    ]
    .iter()
    .any(|k| lower.contains(k))
    {
        format!("{name} was blocked by a policy or permission.")
    } else {
        format!(
            "{name} exited with code {} and no answer.",
            code.map_or("unknown".to_owned(), |c| c.to_string())
        )
    };
    if detail.is_empty() {
        cause
    } else {
        format!("{cause}\n{detail}")
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "Keep process policy, cancellation and observer explicit at the adapter boundary"
)]
pub async fn run(
    executable: &Path,
    args: &[String],
    cwd: &Path,
    input: &str,
    credential: Option<(&str, &str)>,
    cancel: &CancellationToken,
    observer: Option<Observer>,
    provider: &str,
    timeout: Duration,
    capture_help: bool,
) -> Result<String, AppError> {
    let done = run_full(
        executable, args, cwd, input, credential, cancel, observer, provider, timeout,
    )
    .await?;
    if capture_help {
        return Ok(done.stdout + &done.stderr);
    }
    done.check(provider)?;
    Ok(done.stdout)
}

#[expect(
    clippy::too_many_arguments,
    reason = "Keep process policy, cancellation and observer explicit at the adapter boundary"
)]
pub async fn run_full(
    executable: &Path,
    args: &[String],
    cwd: &Path,
    input: &str,
    credential: Option<(&str, &str)>,
    cancel: &CancellationToken,
    observer: Option<Observer>,
    provider: &str,
    timeout: Duration,
) -> Result<Finished, AppError> {
    let mut command = tokio::process::Command::new(executable);
    command
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    environment(&mut command);
    if let Some((name, value)) = credential {
        command.env(name, value);
    }
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.as_std_mut().process_group(0);
    }
    let mut child = command.spawn().map_err(|error| {
        AppError::bad_request(format!(
            "{} could not be started ({}): {}. Check the executable path.",
            label(provider),
            error.kind(),
            executable.display()
        ))
    })?;
    let mut tree = ProcessTree {
        pid: child.id(),
        armed: true,
    };
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| AppError::internal("CLI stdin unavailable."))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| AppError::internal("CLI stdout unavailable."))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| AppError::internal("CLI stderr unavailable."))?;
    let read = async {
        let mut reader = BufReader::new(stdout.take(2 * 1024 * 1024 + 1));
        let mut output = Vec::new();
        let mut texts = HashMap::<String, String>::new();
        loop {
            let mut line = Vec::new();
            let read = reader
                .read_until(b'\n', &mut line)
                .await
                .map_err(|_| AppError::internal("CLI stream disconnected."))?;
            if read == 0 {
                break;
            }
            if output.len() + line.len() > 2 * 1024 * 1024 {
                return Err(AppError::bad_request("CLI output too large."));
            }
            if let Ok(event) = serde_json::from_slice::<Value>(&line) {
                decode_cli(provider, &event, &mut texts, &observer).await;
            }
            output.extend(line);
        }
        String::from_utf8(output).map_err(|_| AppError::bad_request("Invalid CLI output encoding."))
    };
    let errors = async {
        let mut bytes = Vec::new();
        stderr
            .take(2 * 1024 * 1024 + 1)
            .read_to_end(&mut bytes)
            .await
            .map_err(|_| AppError::internal("CLI stream disconnected."))?;
        Ok::<_, AppError>(bytes)
    };
    let write = async move {
        let _ = stdin.write_all(input.as_bytes()).await;
        let _ = stdin.shutdown().await;
        drop(stdin);
    };
    let result = tokio::select! {
        _=cancel.cancelled()=>Err(AppError::bad_request("Request cancelled.")),
        _=tokio::time::sleep(timeout)=>Err(AppError::bad_request(format!("{} stream timeout: no result within {}s.", label(provider), timeout.as_secs()))),
        result=async { let (output,errors,_,status)=tokio::join!(read,errors,write,child.wait()); let output=output?;let errors=errors?;let status=status.map_err(|_|AppError::internal("CLI exited without a status code."))?;
            Ok(Finished{stdout:output,stderr:String::from_utf8_lossy(&errors).into_owned(),code:status.code()})
        }=>result
    };
    if result.is_err() {
        stop_process(&mut child).await;
    }
    tree.armed = false;
    result
}

pub async fn decode_cli(
    provider: &str,
    event: &Value,
    texts: &mut HashMap<String, String>,
    observer: &Option<Observer>,
) {
    if provider == "codex" {
        if text(event, "type") == "turn.started" {
            emit(observer, json!({"type":"status","stage":"thinking"})).await;
        }
        if text(&event["item"], "type") == "agent_message" {
            let id = event["item"]["id"].as_str().unwrap_or("answer").to_owned();
            let next = text(&event["item"], "text");
            let previous = texts.get(&id).map(String::as_str).unwrap_or("");
            let mut delta = next.strip_prefix(previous).unwrap_or(next).to_owned();
            if previous.is_empty() && !texts.is_empty() {
                delta = format!("\n\n{delta}");
            }
            texts.insert(id, next.to_owned());
            if !delta.is_empty() {
                emit(observer, json!({"type":"delta","text":delta})).await;
            }
        } else if text(event, "type") == "item.started" {
            emit(observer,json!({"type":"status","stage":if matches!(text(&event["item"],"type"),"command_execution"|"mcp_tool_call"|"file_change"|"web_search") {"tool"} else {"thinking"}})).await;
        }
    } else if provider == "antigravity" && text(event, "event") == "step_update" {
        let step = &event["step_update"];
        if text(step, "step_type") == "tool" {
            emit(observer, json!({"type":"status","stage":"tool"})).await;
        }
        if text(step, "step_type") == "agent_response" {
            let id = step["step_index"].to_string();
            let previous = texts.get(&id).map(String::as_str).unwrap_or("");
            let next = text(step, "text_delta");
            let delta = if text(step, "state") == "DONE" {
                next.strip_prefix(previous).unwrap_or(next)
            } else {
                next
            };
            let combined = format!("{previous}{delta}");
            let delta = delta.to_owned();
            texts.insert(id, combined);
            if !delta.is_empty() {
                emit(observer, json!({"type":"delta","text":delta})).await;
            }
        }
    }
}

pub async fn codex_models(
    executable: &Path,
    cancel: &CancellationToken,
) -> Result<Vec<Value>, AppError> {
    let mut command = tokio::process::Command::new(executable);
    environment(&mut command);
    command
        .arg("app-server")
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.as_std_mut().process_group(0);
    }
    let mut child = command
        .spawn()
        .map_err(|_| AppError::bad_request("Unable to start Codex app-server."))?;
    let mut tree = ProcessTree {
        pid: child.id(),
        armed: true,
    };
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| AppError::internal("CLI stdin unavailable."))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| AppError::internal("CLI stdout unavailable."))?;
    let work = async {
        stdin.write_all(format!("{}\n",json!({"id":1,"method":"initialize","params":{"clientInfo":{"name":"multiplexity","version":"0.3.0"},"capabilities":{"experimentalApi":false}}})).as_bytes()).await.map_err(|_|AppError::bad_request("Failed to initialize Codex."))?;
        let mut reader = BufReader::new(stdout);
        let mut total = 0;
        loop {
            let mut line = String::new();
            let n = reader
                .read_line(&mut line)
                .await
                .map_err(|_| AppError::bad_request("Codex model stream disconnected."))?;
            total += n;
            if n == 0 || total > 1024 * 1024 {
                return Err(AppError::bad_request("Codex model list unavailable."));
            }
            let Ok(message) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if message["id"] == 1 {
                if message.get("error").is_some() {
                    return Err(AppError::bad_request("Failed to initialize Codex."));
                }
                stdin
                    .write_all(
                        format!(
                            "{}\n{}\n",
                            json!({"method":"initialized"}),
                            json!({"id":2,"method":"model/list","params":{"includeHidden":false}})
                        )
                        .as_bytes(),
                    )
                    .await
                    .map_err(|_| AppError::bad_request("Codex model list request failed."))?;
            }
            if message["id"] == 2 {
                let list = message["result"]["data"].as_array().ok_or_else(|| {
                    AppError::bad_request("Codex model list unavailable. Check CLI login.")
                })?;
                return Ok(list
                    .iter()
                    .take(250)
                    .map(|v| {
                        let id = v["model"]
                            .as_str()
                            .or_else(|| v["id"].as_str())
                            .unwrap_or("");
                        json!({"id":id,"name":v["displayName"].as_str().unwrap_or(id)})
                    })
                    .collect());
            }
        }
    };
    let result = tokio::select! {_=cancel.cancelled()=>Err(AppError::bad_request("Request cancelled.")),_=tokio::time::sleep(Duration::from_secs(20))=>Err(AppError::bad_request("Codex model list timed out.")),value=work=>value};
    stop_process(&mut child).await;
    tree.armed = false;
    result
}

pub struct Rpc {
    stdin: tokio::process::ChildStdin,
    stdout: BufReader<tokio::process::ChildStdout>,
    // Drop the process group before releasing the child handle.
    tree: ProcessTree,
    child: tokio::process::Child,
}

impl Rpc {
    pub fn spawn(
        executable: &Path,
        args: &[&str],
        cwd: &Path,
        envs: &[(&str, &Path)],
    ) -> Result<Self, AppError> {
        let mut command = tokio::process::Command::new(executable);
        environment(&mut command);
        for (key, path) in envs {
            command.env(key, path);
        }
        command
            .args(args)
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.as_std_mut().process_group(0);
        }
        #[cfg(windows)]
        command.creation_flags(0x08000000);
        let mut child = command
            .spawn()
            .map_err(|_| AppError::bad_request("Cannot start the agent runtime."))?;
        let tree = ProcessTree {
            pid: child.id(),
            armed: true,
        };
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| AppError::internal("Agent input unavailable."))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| AppError::internal("Agent output unavailable."))?;
        Ok(Self {
            stdin,
            stdout: BufReader::new(stdout),
            tree,
            child,
        })
    }

    pub async fn stop(mut self) {
        stop_process(&mut self.child).await;
        self.tree.armed = false;
    }

    pub async fn send(&mut self, request: &Value) -> Result<(), AppError> {
        let mut frame = serde_json::to_vec(request)
            .map_err(|_| AppError::internal("Cannot encode an agent request."))?;
        frame.push(b'\n');
        self.stdin
            .write_all(&frame)
            .await
            .map_err(|_| AppError::bad_request("Agent input disconnected."))
    }

    pub async fn receive(&mut self) -> Result<Value, AppError> {
        let mut frame = Vec::new();
        let limit = 2 * 1024 * 1024;
        (&mut self.stdout)
            .take(limit + 1)
            .read_until(b'\n', &mut frame)
            .await
            .map_err(|_| AppError::bad_request("Agent output disconnected."))?;
        if frame.is_empty() || frame.len() as u64 > limit || frame.last() != Some(&b'\n') {
            return Err(AppError::bad_request(
                "Agent output was incomplete or too large.",
            ));
        }
        serde_json::from_slice(&frame)
            .map_err(|_| AppError::bad_request("Agent returned an invalid protocol message."))
    }

    pub async fn call(&mut self, id: u64, method: &str, params: Value) -> Result<Value, AppError> {
        self.send(&json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))
            .await?;
        loop {
            let mut reply = self.receive().await?;
            if reply["id"] == id && reply.get("method").is_none() {
                return reply.get_mut("result").map(Value::take).ok_or_else(|| {
                    AppError::bad_request(format!("Agent could not complete {method}."))
                });
            }
            if reply.get("id").is_some() && reply.get("method").is_some() {
                self.send(&json!({"jsonrpc":"2.0","id":reply["id"],"error":{
                    "code":-32601,"message":"Request unavailable during setup"
                }}))
                .await?;
            }
        }
    }
}
