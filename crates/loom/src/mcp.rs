// SPDX-License-Identifier: LicenseRef-Proprietary
//! The fleet as an MCP server, for a session or a model.
//!
//! Same store as the HTTP door and the command line, one JSON object per line
//! over stdio. It never claims a job: taking custody stays with the daemon and
//! the reaper, so this process cannot become a second dispatcher.
//!
//! It also never lands anything, and that is a rule with a test: `FORBIDDEN`
//! names the tools that must not exist, and both the unit test here and the
//! handshake test in `tests/mcp.rs` fail if one appears. A model may read the
//! fleet, queue work, and take work back. It may not move `main`.

use std::io::{self, BufRead, Write};

use anyhow::Result;
use loom_core::{Job, State, DEFAULT_MAX_ATTEMPTS, DEFAULT_MAX_PER_REPO};
use loom_store::Store;
use serde_json::{json, Value};

const PROTOCOL: &str = "2025-06-18";
const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Tools that must never be added. Landing is the gate's act, not a tool's.
pub const FORBIDDEN: &[&str] = &["land", "merge", "accept", "set_bar", "delete_events"];

struct Tool {
    name: &'static str,
    description: &'static str,
    schema: Value,
    /// The HTTP door this tool is the same call as, for parity.
    wraps: Option<&'static str>,
}

fn tools() -> Vec<Tool> {
    vec![
        Tool {
            name: "jobs",
            description: "List jobs in one state (queued by default).",
            schema: json!({
                "type": "object",
                "properties": {
                    "state": {
                        "type": "string",
                        "enum": ["queued", "leased", "running", "succeeded", "failed", "cancelled", "lost"]
                    }
                }
            }),
            wraps: Some("GET /jobs"),
        },
        Tool {
            name: "job",
            description: "One job: its state, fence, attempts, and timestamps.",
            schema: json!({
                "type": "object",
                "properties": { "id": { "type": "string" } },
                "required": ["id"]
            }),
            wraps: Some("GET /jobs/{id}"),
        },
        Tool {
            name: "workers",
            description: "Each worker and the leases it holds right now.",
            schema: json!({ "type": "object", "properties": {} }),
            wraps: Some("GET /workers"),
        },
        Tool {
            name: "events",
            description: "The append-only record after a cursor.",
            schema: json!({
                "type": "object",
                "properties": { "after": { "type": "integer", "minimum": 0 } }
            }),
            wraps: Some("GET /events"),
        },
        Tool {
            name: "capacity",
            description:
                "What the fleet is using: jobs by state, running per repo, the oldest \
                 queued job, and the host's load and free memory when it can be read.",
            schema: json!({ "type": "object", "properties": {} }),
            wraps: None,
        },
        Tool {
            name: "enqueue",
            description:
                "Put one job in the queue. Idempotent on id, so a retried call cannot \
                 create the work twice.",
            schema: json!({
                "type": "object",
                "properties": {
                    "id": { "type": "string", "description": "caller's id; defaults to a generated one" },
                    "repo": { "type": "string" },
                    "base": { "type": "string", "description": "branch or commit; default main" },
                    "task": { "type": "string", "description": "path or id of the instruction" },
                    "agent": { "type": "string" },
                    "priority": { "type": "integer" },
                    "max_attempts": { "type": "integer", "minimum": 1 }
                },
                "required": ["repo", "task", "agent"]
            }),
            wraps: Some("POST /jobs"),
        },
        Tool {
            name: "cancel",
            description: "Cancel a job that is not already terminal, taking it from its worker.",
            schema: json!({
                "type": "object",
                "properties": { "id": { "type": "string" } },
                "required": ["id"]
            }),
            wraps: Some("POST /jobs/{id}/cancel"),
        },
        Tool {
            name: "requeue",
            description:
                "Put a job back in the queue by a person's decision. Advances the fence, so \
                 a former holder's writes stop counting, and resets the attempts.",
            schema: json!({
                "type": "object",
                "properties": { "id": { "type": "string" } },
                "required": ["id"]
            }),
            wraps: None,
        },
    ]
}

pub fn serve(db: &str) -> Result<()> {
    // The same rule the handshake test checks, enforced where the binary cannot
    // forget it. A tool that lands, or one with no route and no reason, stops
    // the server rather than shipping.
    for tool in tools() {
        assert!(
            !FORBIDDEN.contains(&tool.name),
            "{} must not be a tool: landing is the gate's act",
            tool.name
        );
        assert!(
            tool.wraps.is_some() || matches!(tool.name, "capacity" | "requeue"),
            "{} has no route and no reason to be local",
            tool.name
        );
    }

    let mut store = Store::open(db)?;
    let stdin = io::stdin();
    let mut stdout = io::stdout();

    for line in stdin.lock().lines() {
        let line = line?;
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(message) = serde_json::from_str::<Value>(line) else {
            let reply = error(Value::Null, -32700, "parse error");
            writeln!(stdout, "{reply}")?;
            stdout.flush()?;
            continue;
        };
        let Some(reply) = handle(&mut store, message) else {
            continue;
        };
        writeln!(stdout, "{reply}")?;
        stdout.flush()?;
    }
    Ok(())
}

fn handle(store: &mut Store, message: Value) -> Option<Value> {
    let id = message.get("id").cloned().unwrap_or(Value::Null);
    let method = message
        .get("method")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let args = message
        .get("params")
        .and_then(|p| p.get("arguments"))
        .cloned()
        .unwrap_or_else(|| json!({}));

    match method {
        "initialize" => Some(ok(
            id,
            json!({
                "protocolVersion": PROTOCOL,
                "capabilities": { "tools": { "listChanged": false }, "resources": {} },
                "serverInfo": { "name": "loom", "version": VERSION }
            }),
        )),
        // A notification: no id, no reply.
        "notifications/initialized" | "initialized" => None,
        "ping" => Some(ok(id, json!({}))),
        "tools/list" => Some(ok(
            id,
            json!({
                "tools": tools().iter().map(|tool| json!({
                    "name": tool.name,
                    "description": tool.description,
                    "inputSchema": tool.schema,
                })).collect::<Vec<_>>()
            }),
        )),
        "tools/call" => {
            let name = message
                .get("params")
                .and_then(|p| p.get("name"))
                .and_then(Value::as_str)
                .unwrap_or_default();
            Some(ok(
                id,
                match call(store, name, &args) {
                    Ok(text) => content(text),
                    Err(message) => tool_error(message),
                },
            ))
        }
        other => Some(error(id, -32601, &format!("unknown method: {other}"))),
    }
}

fn call(store: &mut Store, name: &str, args: &Value) -> Result<String, String> {
    let text = match name {
        "jobs" => {
            let want = match args.get("state").and_then(Value::as_str) {
                Some(state) => {
                    State::parse(state).ok_or_else(|| format!("unknown state: {state}"))?
                }
                None => State::Queued,
            };
            let jobs: Vec<Job> = store
                .jobs()
                .map_err(|e| e.to_string())?
                .into_iter()
                .filter(|job| job.state == want)
                .collect();
            encode(&jobs)?
        }
        "job" => {
            let id = text(args, "id")?;
            match store.job(&id).map_err(|e| e.to_string())? {
                Some(job) => encode(&job)?,
                None => return Err(format!("no such job: {id}")),
            }
        }
        "workers" => {
            let mut reports: Vec<Value> = Vec::new();
            for lease in store.leases().map_err(|e| e.to_string())? {
                let value = serde_json::to_value(&lease).map_err(|e| e.to_string())?;
                match reports.iter_mut().find(|r| r["worker"] == lease.worker) {
                    Some(report) => report["leases"]
                        .as_array_mut()
                        .expect("leases is an array")
                        .push(value),
                    None => reports.push(json!({
                        "worker": lease.worker.clone(),
                        "leases": [value]
                    })),
                }
            }
            encode(&reports)?
        }
        "events" => {
            let after = args.get("after").and_then(Value::as_i64).unwrap_or(0);
            encode(&store.events(after).map_err(|e| e.to_string())?)?
        }
        "capacity" => {
            let jobs = store.jobs().map_err(|e| e.to_string())?;
            let leases = store.leases().map_err(|e| e.to_string())?;
            let mut running: std::collections::BTreeMap<String, usize> =
                std::collections::BTreeMap::new();
            for lease in &leases {
                *running.entry(lease.repo.clone()).or_default() += 1;
            }
            let queued: Vec<&Job> = jobs.iter().filter(|j| j.state == State::Queued).collect();
            let oldest = queued
                .iter()
                .map(|j| now_ms() - j.created_at)
                .max()
                .unwrap_or(0);
            let mut names: Vec<&str> = leases.iter().map(|l| l.worker.as_str()).collect();
            names.sort_unstable();
            names.dedup();
            encode(&json!({
                "queued": queued.len(),
                "claimed": leases.len(),
                "workers": names.len(),
                "running_by_repo": running,
                "max_per_repo": DEFAULT_MAX_PER_REPO,
                "oldest_queued_age_ms": oldest,
                "by_state": {
                    "succeeded": jobs.iter().filter(|j| j.state == State::Succeeded).count(),
                    "failed": jobs.iter().filter(|j| j.state == State::Failed).count(),
                    "lost": jobs.iter().filter(|j| j.state == State::Lost).count(),
                },
                "host": host(),
            }))?
        }
        "enqueue" => {
            let at = now_ms();
            let job = Job {
                id: args
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("job-{at}")),
                source: "mcp".into(),
                repo: text(args, "repo")?,
                base: args
                    .get("base")
                    .and_then(Value::as_str)
                    .unwrap_or("main")
                    .to_string(),
                task: text(args, "task")?,
                agent: text(args, "agent")?,
                priority: args.get("priority").and_then(Value::as_i64).unwrap_or(0),
                attempts: 0,
                max_attempts: args
                    .get("max_attempts")
                    .and_then(Value::as_u64)
                    .map(|n| n as u32)
                    .unwrap_or(DEFAULT_MAX_ATTEMPTS),
                fence: 0,
                state: State::Queued,
                created_at: at,
                updated_at: at,
            };
            let created = store.enqueue(&job, at).map_err(|e| e.to_string())?;
            encode(&json!({
                "created": created,
                "job": store.job(&job.id).map_err(|e| e.to_string())?,
            }))?
        }
        "cancel" => {
            let id = text(args, "id")?;
            let cancelled = store.cancel(&id, now_ms()).map_err(|e| e.to_string())?;
            encode(&json!({ "cancelled": cancelled, "id": id }))?
        }
        "requeue" => {
            let id = text(args, "id")?;
            let requeued = store.requeue(&id, now_ms()).map_err(|e| e.to_string())?;
            encode(&json!({ "requeued": requeued, "id": id }))?
        }
        other => return Err(format!("unknown tool: {other}")),
    };
    Ok(text)
}

fn text(args: &Value, key: &str) -> Result<String, String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| format!("missing argument: {key}"))
}

fn encode<T: serde::Serialize>(value: &T) -> Result<String, String> {
    serde_json::to_string(value).map_err(|e| e.to_string())
}

fn content(text: String) -> Value {
    json!({ "content": [{ "type": "text", "text": text }] })
}

fn tool_error(text: String) -> Value {
    json!({ "content": [{ "type": "text", "text": text }], "isError": true })
}

fn ok(id: Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn error(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

fn now_ms() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock before the epoch")
        .as_millis() as i64
}

/// Linux tells us how loaded the box is; elsewhere the answer is "unknown",
/// which is honest rather than zero.
fn host() -> Value {
    let load1 = std::fs::read_to_string("/proc/loadavg")
        .ok()
        .and_then(|text| text.split_whitespace().next()?.parse::<f64>().ok());
    let mem_available_kb = std::fs::read_to_string("/proc/meminfo").ok().and_then(|text| {
        text.lines()
            .find(|line| line.starts_with("MemAvailable:"))?
            .split_whitespace()
            .nth(1)?
            .parse::<u64>()
            .ok()
    });
    json!({ "load1": load1, "mem_available_kb": mem_available_kb })
}

#[cfg(test)]
mod tests {
    use super::*;
    use loom_core::Limits;

    #[test]
    fn no_forbidden_tool_exists() {
        for tool in tools() {
            assert!(
                !FORBIDDEN.contains(&tool.name),
                "{} must not be a tool: landing is the gate's act",
                tool.name
            );
        }
    }

    #[test]
    fn a_tool_without_a_route_has_a_reason() {
        for tool in tools() {
            if tool.wraps.is_none() {
                assert!(
                    matches!(tool.name, "capacity" | "requeue"),
                    "{} has no route and no reason to be local",
                    tool.name
                );
            }
        }
    }

    #[test]
    fn the_tool_names_are_the_ones_a_session_expects() {
        let names: Vec<&str> = tools().iter().map(|tool| tool.name).collect();
        assert_eq!(
            names,
            vec![
                "jobs", "job", "workers", "events", "capacity", "enqueue", "cancel", "requeue"
            ]
        );
    }

    #[test]
    fn enqueue_is_idempotent_over_the_tool() {
        let mut store = Store::memory().unwrap();
        let args = json!({ "id": "x", "repo": "app", "task": "t.md", "agent": "w" });
        call(&mut store, "enqueue", &args).unwrap();
        let second = call(&mut store, "enqueue", &args).unwrap();
        assert!(second.contains("\"created\":false"));
        assert_eq!(store.jobs().unwrap().len(), 1);
    }

    #[test]
    fn an_unknown_job_is_an_error_not_an_answer() {
        let mut store = Store::memory().unwrap();
        assert!(call(&mut store, "job", &json!({ "id": "nope" })).is_err());
    }

    #[test]
    fn requeue_advances_the_fence_and_clears_the_attempt() {
        let mut store = Store::memory().unwrap();
        let at = now_ms();
        let job = Job {
            id: "j".into(),
            source: "test".into(),
            repo: "app".into(),
            base: "main".into(),
            task: "t.md".into(),
            agent: "w".into(),
            priority: 0,
            attempts: 0,
            max_attempts: 1,
            fence: 0,
            state: State::Queued,
            created_at: at,
            updated_at: at,
        };
        store.enqueue(&job, at).unwrap();
        store
            .claim("w", 1000, &Limits::default(), at)
            .unwrap()
            .unwrap();

        call(&mut store, "requeue", &json!({ "id": "j" })).unwrap();
        let job = store.job("j").unwrap().unwrap();
        assert_eq!(job.state, State::Queued);
        assert_eq!(job.fence, 2);
        assert_eq!(job.attempts, 0);
        assert!(store.leases().unwrap().is_empty());
    }
}
