// SPDX-License-Identifier: LicenseRef-Proprietary
//! The handshake: start the real binary over stdio and speak to it the way a
//! session does. This file restates the rules independently of the source, so
//! it still fails if the source is edited to agree with itself.
//!
//! Two things it protects, in order of importance:
//!   1. no tool lands, merges, or accepts anything;
//!   2. a session can queue work and read the fleet back.

use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, Stdio};

use serde_json::{json, Value};

/// Not imported from the binary on purpose. If this list and the binary drift,
/// the binary is wrong.
const FORBIDDEN: &[&str] = &["land", "merge", "accept", "set_bar", "delete_events"];

struct Session {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    stderr: BufReader<ChildStderr>,
}

impl Session {
    fn start() -> Session {
        // The clock alone is not enough: tests start in parallel and can land
        // in the same tick, which would put two children on one database.
        static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let db = std::env::temp_dir().join(format!(
            "loom-mcp-{}-{}.db",
            std::process::id(),
            SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        let _ = std::fs::remove_file(&db);
        let mut child = Command::new(env!("CARGO_BIN_EXE_loom"))
            .arg("--db")
            .arg(&db)
            .arg("mcp")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("loom mcp starts");
        let stdin = child.stdin.take().unwrap();
        let stdout = BufReader::new(child.stdout.take().unwrap());
        let stderr = BufReader::new(child.stderr.take().unwrap());
        Session {
            child,
            stdin,
            stdout,
            stderr,
        }
    }

    fn send(&mut self, message: Value) {
        writeln!(self.stdin, "{message}").unwrap();
        self.stdin.flush().unwrap();
    }

    fn read(&mut self) -> Value {
        let mut line = String::new();
        self.stdout.read_line(&mut line).unwrap();
        if line.trim().is_empty() {
            let mut why = String::new();
            let _ = std::io::Read::read_to_string(&mut self.stderr, &mut why);
            let status = self.child.try_wait();
            panic!("no reply (status {status:?}): {why}");
        }
        serde_json::from_str(&line).unwrap_or_else(|_| panic!("not JSON: {line:?}"))
    }

    fn ask(&mut self, id: i64, method: &str, params: Value) -> Value {
        self.send(json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }));
        self.read()
    }

    fn call(&mut self, id: i64, name: &str, arguments: Value) -> Value {
        self.ask(id, "tools/call", json!({ "name": name, "arguments": arguments }))
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.child.kill();
    }
}

#[test]
fn the_handshake_names_a_protocol_and_a_server() {
    let mut session = Session::start();
    let reply = session.ask(1, "initialize", json!({}));
    assert_eq!(reply["jsonrpc"], "2.0");
    assert_eq!(reply["id"], 1);
    assert!(reply["result"]["protocolVersion"].is_string());
    assert_eq!(reply["result"]["serverInfo"]["name"], "loom");

    // The initialized notification gets no reply, so the next read is ours.
    session.send(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }));
}

#[test]
fn no_tool_can_land_or_accept() {
    let mut session = Session::start();
    let reply = session.ask(1, "tools/list", json!({}));
    let tools = reply["result"]["tools"].as_array().expect("a tool list");
    assert!(!tools.is_empty());

    for tool in tools {
        let name = tool["name"].as_str().expect("a tool name");
        assert!(
            !FORBIDDEN.contains(&name),
            "{name} must never be a tool: landing is the gate's act, not a model's"
        );
        assert!(
            tool["inputSchema"]["type"] == "object",
            "{name} must declare an object schema"
        );
    }
}

#[test]
fn a_session_can_queue_work_and_read_it_back() {
    let mut session = Session::start();

    let reply = session.call(
        2,
        "enqueue",
        json!({ "id": "tf-9", "repo": "app", "task": "specs/a.md", "agent": "worker" }),
    );
    assert!(reply["result"]["isError"].is_null() || reply["result"]["isError"] == false);
    assert_eq!(reply["result"]["content"][0]["type"], "text");
    assert!(reply["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("\"created\":true"));

    let reply = session.call(3, "jobs", json!({}));
    let text = reply["result"]["content"][0]["text"].as_str().unwrap();
    assert!(text.contains("\"id\":\"tf-9\""), "{text}");
    assert!(text.contains("\"state\":\"queued\""), "{text}");

    let reply = session.call(4, "capacity", json!({}));
    let text = reply["result"]["content"][0]["text"].as_str().unwrap();
    assert!(text.contains("\"queued\":1"), "{text}");
}

#[test]
fn a_missing_job_is_an_error_the_client_can_see() {
    let mut session = Session::start();
    let reply = session.call(5, "job", json!({ "id": "nope" }));
    assert_eq!(reply["result"]["isError"], true);
    assert!(reply["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("no such job"));
}

#[test]
fn an_unknown_tool_is_refused_rather_than_guessed() {
    let mut session = Session::start();
    let reply = session.call(6, "deploy_everything", json!({}));
    assert_eq!(reply["result"]["isError"], true);
}

#[test]
fn the_mcp_linear_never_claims_a_job() {
    // A model may queue and read; taking custody stays with the daemon and the
    // reaper, so this process cannot become a second dispatcher.
    let mut session = Session::start();
    session.call(
        7,
        "enqueue",
        json!({ "id": "tf-10", "repo": "app", "task": "t.md", "agent": "w" }),
    );
    let reply = session.call(8, "capacity", json!({}));
    let text = reply["result"]["content"][0]["text"].as_str().unwrap();
    assert!(text.contains("\"claimed\":0"), "{text}");
}
