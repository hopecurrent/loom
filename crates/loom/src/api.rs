// SPDX-License-Identifier: LicenseRef-Proprietary
//! The fleet's door: JSON in, JSON out, so thread-flow and workers can speak
//! to it without a Rust dependency on this crate.

use std::sync::{Arc, Mutex};

use anyhow::Result;
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use loom_core::{Job, Lease, Limits, State as JobState, DEFAULT_MAX_ATTEMPTS, DEFAULT_TTL_MS};
use loom_store::{Event, Store};
use serde::{Deserialize, Serialize};

type Shared = Arc<Mutex<Store>>;

type Reply<T> = Result<Json<T>, (StatusCode, String)>;

fn now() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock before the epoch")
        .as_millis() as i64
}

fn bad(message: impl Into<String>) -> (StatusCode, String) {
    (StatusCode::BAD_REQUEST, message.into())
}

fn missing() -> (StatusCode, String) {
    (StatusCode::NOT_FOUND, "no such job".into())
}

fn internal(e: loom_store::rusqlite::Error) -> (StatusCode, String) {
    (StatusCode::INTERNAL_SERVER_ERROR, e.to_string())
}

pub fn serve(db: &str, addr: &str) -> Result<()> {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?;
    runtime.block_on(serve_inner(db.to_string(), addr.to_string()))
}

async fn serve_inner(db: String, addr: String) -> Result<()> {
    let store = Arc::new(Mutex::new(Store::open(&db)?));
    let app = Router::new()
        .route("/jobs", post(enqueue).get(list))
        .route("/jobs/{id}", get(show))
        .route("/jobs/{id}/heartbeat", post(heartbeat))
        .route("/jobs/{id}/start", post(start))
        .route("/jobs/{id}/result", post(result))
        .route("/jobs/{id}/cancel", post(cancel))
        .route("/claim", post(claim))
        .route("/leases", get(leases))
        .route("/workers", get(workers))
        .route("/events", get(events))
        .with_state(store);

    let listener = tokio::net::TcpListener::bind(&addr).await?;
    println!("loom listening on http://{addr}");
    axum::serve(listener, app).await?;
    Ok(())
}

#[derive(Deserialize)]
struct EnqueueBody {
    id: Option<String>,
    source: Option<String>,
    repo: String,
    base: Option<String>,
    task: String,
    agent: String,
    priority: Option<i64>,
    max_attempts: Option<u32>,
}

async fn enqueue(State(store): State<Shared>, Json(body): Json<EnqueueBody>) -> Reply<Job> {
    let at = now();
    let job = Job {
        id: body.id.unwrap_or_else(|| format!("job-{at}")),
        source: body.source.unwrap_or_else(|| "thread-flow".into()),
        repo: body.repo,
        base: body.base.unwrap_or_else(|| "main".into()),
        task: body.task,
        agent: body.agent,
        priority: body.priority.unwrap_or(0),
        attempts: 0,
        max_attempts: body.max_attempts.unwrap_or(DEFAULT_MAX_ATTEMPTS),
        fence: 0,
        state: JobState::Queued,
        created_at: at,
        updated_at: at,
    };
    let mut store = store.lock().unwrap();
    store.enqueue(&job, at).map_err(internal)?;
    let stored = store.job(&job.id).map_err(internal)?.ok_or_else(missing)?;
    Ok(Json(stored))
}

#[derive(Deserialize)]
struct ListQuery {
    state: Option<String>,
}

async fn list(State(store): State<Shared>, Query(query): Query<ListQuery>) -> Reply<Vec<Job>> {
    let want = match query.state.as_deref() {
        Some(text) => JobState::parse(text).ok_or_else(|| bad("unknown state"))?,
        None => JobState::Queued,
    };
    let store = store.lock().unwrap();
    let jobs = store
        .jobs()
        .map_err(internal)?
        .into_iter()
        .filter(|job| job.state == want)
        .collect();
    Ok(Json(jobs))
}

async fn show(State(store): State<Shared>, Path(id): Path<String>) -> Reply<Job> {
    let store = store.lock().unwrap();
    let job = store.job(&id).map_err(internal)?.ok_or_else(missing)?;
    Ok(Json(job))
}

#[derive(Deserialize)]
struct ClaimBody {
    worker: String,
    ttl_ms: Option<i64>,
    max_per_repo: Option<usize>,
}

async fn claim(State(store): State<Shared>, Json(body): Json<ClaimBody>) -> Reply<Option<Job>> {
    let limits = Limits {
        max_per_repo: body.max_per_repo.unwrap_or(loom_core::DEFAULT_MAX_PER_REPO),
    };
    let mut store = store.lock().unwrap();
    let job = store
        .claim(
            &body.worker,
            body.ttl_ms.unwrap_or(DEFAULT_TTL_MS),
            &limits,
            now(),
        )
        .map_err(internal)?;
    Ok(Json(job))
}

#[derive(Deserialize)]
struct HeartbeatBody {
    fence: u64,
    ttl_ms: Option<i64>,
}

async fn heartbeat(
    State(store): State<Shared>,
    Path(id): Path<String>,
    Json(body): Json<HeartbeatBody>,
) -> Reply<bool> {
    let mut store = store.lock().unwrap();
    let ok = store
        .heartbeat(&id, body.fence, body.ttl_ms.unwrap_or(DEFAULT_TTL_MS), now())
        .map_err(internal)?;
    if !ok {
        return Err(bad("stale fence"));
    }
    Ok(Json(true))
}

async fn start(
    State(store): State<Shared>,
    Path(id): Path<String>,
    Json(body): Json<HeartbeatBody>,
) -> Reply<bool> {
    let mut store = store.lock().unwrap();
    if !store.start(&id, body.fence, now()).map_err(internal)? {
        return Err(bad("stale fence"));
    }
    Ok(Json(true))
}

#[derive(Deserialize)]
struct ResultBody {
    fence: u64,
    outcome: String,
}

async fn result(
    State(store): State<Shared>,
    Path(id): Path<String>,
    Json(body): Json<ResultBody>,
) -> Reply<bool> {
    let outcome = match body.outcome.as_str() {
        "succeeded" => JobState::Succeeded,
        "failed" => JobState::Failed,
        _ => return Err(bad("outcome must be succeeded or failed")),
    };
    let mut store = store.lock().unwrap();
    if !store.finish(&id, body.fence, outcome, now()).map_err(internal)? {
        return Err(bad("stale fence"));
    }
    Ok(Json(true))
}

async fn cancel(State(store): State<Shared>, Path(id): Path<String>) -> Reply<bool> {
    let mut store = store.lock().unwrap();
    if !store.cancel(&id, now()).map_err(internal)? {
        return Err(bad("cannot cancel"));
    }
    Ok(Json(true))
}

async fn leases(State(store): State<Shared>) -> Reply<Vec<Lease>> {
    let store = store.lock().unwrap();
    Ok(Json(store.leases().map_err(internal)?))
}

#[derive(Serialize)]
struct WorkerReport {
    worker: String,
    leases: Vec<Lease>,
}

async fn workers(State(store): State<Shared>) -> Reply<Vec<WorkerReport>> {
    let store = store.lock().unwrap();
    let leases = store.leases().map_err(internal)?;
    let mut by_worker: Vec<WorkerReport> = Vec::new();
    for lease in leases {
        match by_worker.iter_mut().find(|w| w.worker == lease.worker) {
            Some(report) => report.leases.push(lease),
            None => by_worker.push(WorkerReport {
                worker: lease.worker.clone(),
                leases: vec![lease],
            }),
        }
    }
    Ok(Json(by_worker))
}

#[derive(Deserialize)]
struct EventQuery {
    after: Option<i64>,
}

async fn events(State(store): State<Shared>, Query(query): Query<EventQuery>) -> Reply<Vec<Event>> {
    let store = store.lock().unwrap();
    Ok(Json(
        store.events(query.after.unwrap_or(0)).map_err(internal)?,
    ))
}
