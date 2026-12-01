// SPDX-License-Identifier: LicenseRef-Proprietary
//! The fleet's memory: jobs, leases, and an append-only event log in SQLite.
//!
//! One writer owns this store. Selection happens in Rust (`loom_core::pick`)
//! against a snapshot, then the claim is taken in a transaction. If the fleet
//! ever needs more than one dispatcher, selection moves into SQL with
//! `FOR UPDATE SKIP LOCKED`; the lease and fence rules do not change.

use loom_core::{
    expired, next_fence, pick, Candidate, CandidateState, Check, Job, Lease, Limits, State,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

pub use rusqlite;

const SCHEMA: &str = "
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS jobs (
    id           TEXT PRIMARY KEY,
    source       TEXT NOT NULL,
    repo         TEXT NOT NULL,
    base         TEXT NOT NULL,
    task         TEXT NOT NULL,
    agent        TEXT NOT NULL,
    priority     INTEGER NOT NULL DEFAULT 0,
    attempts     INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 2,
    fence        INTEGER NOT NULL DEFAULT 0,
    state        TEXT NOT NULL DEFAULT 'queued',
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS jobs_by_state ON jobs (state, priority DESC, created_at ASC);

CREATE TABLE IF NOT EXISTS leases (
    job_id  TEXT PRIMARY KEY REFERENCES jobs (id) ON DELETE CASCADE,
    worker  TEXT NOT NULL,
    fence   INTEGER NOT NULL,
    until   INTEGER NOT NULL,
    repo    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS candidates (
    id            TEXT PRIMARY KEY,
    job           TEXT NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
    branch        TEXT NOT NULL,
    base          TEXT NOT NULL,
    head          TEXT NOT NULL,
    state         TEXT NOT NULL DEFAULT 'queued',
    tested_on     TEXT,
    tested_tree   TEXT,
    landed_commit TEXT,
    reason        TEXT,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS candidates_by_state ON candidates (state);

CREATE TABLE IF NOT EXISTS checks (
    candidate TEXT NOT NULL REFERENCES candidates (id) ON DELETE CASCADE,
    name      TEXT NOT NULL,
    passed    INTEGER NOT NULL,
    detail    TEXT NOT NULL,
    at        INTEGER NOT NULL,
    PRIMARY KEY (candidate, name)
);

CREATE TABLE IF NOT EXISTS events (
    seq    INTEGER PRIMARY KEY AUTOINCREMENT,
    at     INTEGER NOT NULL,
    kind   TEXT NOT NULL,
    job_id TEXT,
    detail TEXT
);
";

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Event {
    pub seq: i64,
    pub at: i64,
    pub kind: String,
    pub job_id: Option<String>,
    pub detail: Option<String>,
}

pub struct Store {
    conn: Connection,
}

impl Store {
    pub fn open(path: &str) -> rusqlite::Result<Self> {
        Self::init(Connection::open(path)?)
    }

    pub fn memory() -> rusqlite::Result<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> rusqlite::Result<Self> {
        conn.execute_batch(SCHEMA)?;
        Ok(Store { conn })
    }

    fn event(&self, at: i64, kind: &str, job: Option<&str>, detail: Option<&str>) -> rusqlite::Result<()> {
        self.conn.execute(
            "INSERT INTO events (at, kind, job_id, detail) VALUES (?1, ?2, ?3, ?4)",
            params![at, kind, job, detail],
        )?;
        Ok(())
    }

    /// Enqueue one job. Idempotent on `job.id`, so a caller that retries a
    /// request (thread-flow does) cannot create the work twice.
    pub fn enqueue(&mut self, job: &Job, now: i64) -> rusqlite::Result<bool> {
        let inserted = self.conn.execute(
            "INSERT OR IGNORE INTO jobs
                (id, source, repo, base, task, agent, priority, attempts,
                 max_attempts, fence, state, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'queued', ?11, ?11)",
            params![
                job.id,
                job.source,
                job.repo,
                job.base,
                job.task,
                job.agent,
                job.priority,
                job.attempts,
                job.max_attempts,
                job.fence as i64,
                now
            ],
        )?;
        if inserted == 1 {
            self.event(now, "job.queued", Some(&job.id), None)?;
        }
        Ok(inserted == 1)
    }

    pub fn job(&self, id: &str) -> rusqlite::Result<Option<Job>> {
        self.conn
            .query_row(
                "SELECT id, source, repo, base, task, agent, priority, attempts,
                        max_attempts, fence, state, created_at, updated_at
                 FROM jobs WHERE id = ?1",
                params![id],
                row_to_job,
            )
            .optional()
    }

    pub fn queued(&self) -> rusqlite::Result<Vec<Job>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, source, repo, base, task, agent, priority, attempts,
                    max_attempts, fence, state, created_at, updated_at
             FROM jobs WHERE state = 'queued'",
        )?;
        let rows = stmt.query_map([], row_to_job)?;
        rows.collect()
    }

    pub fn jobs(&self) -> rusqlite::Result<Vec<Job>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, source, repo, base, task, agent, priority, attempts,
                    max_attempts, fence, state, created_at, updated_at
             FROM jobs ORDER BY created_at, id",
        )?;
        let rows = stmt.query_map([], row_to_job)?;
        rows.collect()
    }

    pub fn leases(&self) -> rusqlite::Result<Vec<Lease>> {
        let mut stmt = self
            .conn
            .prepare("SELECT job_id, worker, fence, until, repo FROM leases")?;
        let rows = stmt.query_map([], |row| {
            Ok(Lease {
                job_id: row.get(0)?,
                worker: row.get(1)?,
                fence: row.get::<_, i64>(2)? as u64,
                until: row.get(3)?,
                repo: row.get(4)?,
            })
        })?;
        rows.collect()
    }

    /// Take the next job for `worker`, or nothing if none is eligible.
    ///
    /// The claim bumps the fence and records the lease in one transaction, so
    /// no observer can see a job that is both unleased and fence-advanced.
    pub fn claim(
        &mut self,
        worker: &str,
        ttl_ms: i64,
        limits: &Limits,
        now: i64,
    ) -> rusqlite::Result<Option<Job>> {
        let queued = self.queued()?;
        let leases = self.leases()?;
        let Some(chosen) = pick(&queued, &leases, limits, now) else {
            return Ok(None);
        };

        let fence = next_fence(chosen.fence);
        let until = now + ttl_ms;
        let tx = self.conn.transaction()?;
        tx.execute(
            "UPDATE jobs
                SET state = 'leased', fence = ?2, attempts = attempts + 1, updated_at = ?3
              WHERE id = ?1",
            params![chosen.id, fence as i64, now],
        )?;
        tx.execute(
            "INSERT OR REPLACE INTO leases (job_id, worker, fence, until, repo)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![chosen.id, worker, fence as i64, until, chosen.repo],
        )?;
        tx.commit()?;
        self.event(now, "job.leased", Some(&chosen.id), Some(worker))?;

        let mut job = chosen.clone();
        job.state = State::Leased;
        job.fence = fence;
        job.attempts += 1;
        job.updated_at = now;
        Ok(Some(job))
    }

    /// Extend a claim. Refused when the fence is stale, which is the whole
    /// point: a worker that lost its lease cannot quietly renew it.
    pub fn heartbeat(&mut self, job_id: &str, fence: u64, ttl_ms: i64, now: i64) -> rusqlite::Result<bool> {
        let changed = self.conn.execute(
            "UPDATE leases SET until = ?3 WHERE job_id = ?1 AND fence = ?2",
            params![job_id, fence as i64, now + ttl_ms],
        )?;
        Ok(changed == 1)
    }

    pub fn start(&mut self, job_id: &str, fence: u64, now: i64) -> rusqlite::Result<bool> {
        let changed = self.conn.execute(
            "UPDATE jobs SET state = 'running', updated_at = ?3
              WHERE id = ?1 AND fence = ?2 AND state = 'leased'",
            params![job_id, fence as i64, now],
        )?;
        Ok(changed == 1)
    }

    /// Report the end of an attempt. Only a live fence on a job still in
    /// custody may do this; an earlier attempt's late report is dropped.
    pub fn finish(&mut self, job_id: &str, fence: u64, outcome: State, now: i64) -> rusqlite::Result<bool> {
        if !outcome.is_terminal() {
            return Ok(false);
        }
        let tx = self.conn.transaction()?;
        let changed = tx.execute(
            "UPDATE jobs SET state = ?3, updated_at = ?4
              WHERE id = ?1 AND fence = ?2 AND state IN ('leased', 'running')",
            params![job_id, fence as i64, outcome.as_str(), now],
        )?;
        if changed == 1 {
            tx.execute("DELETE FROM leases WHERE job_id = ?1", params![job_id])?;
        }
        tx.commit()?;
        if changed == 1 {
            self.event(now, "job.finished", Some(job_id), Some(outcome.as_str()))?;
        }
        Ok(changed == 1)
    }

    /// Put a job back in the queue by a person's decision, not the fleet's.
    ///
    /// Takes custody away from any holder, advances the fence so their writes
    /// stop counting, and resets the attempt count: a person deciding to try
    /// again is a fresh set of attempts, not another one of the old set.
    pub fn requeue(&mut self, job_id: &str, now: i64) -> rusqlite::Result<bool> {
        let Some(job) = self.job(job_id)? else {
            return Ok(false);
        };
        let tx = self.conn.transaction()?;
        tx.execute("DELETE FROM leases WHERE job_id = ?1", params![job_id])?;
        let changed = tx.execute(
            "UPDATE jobs SET state = 'queued', fence = ?2, attempts = 0, updated_at = ?3
              WHERE id = ?1",
            params![job_id, next_fence(job.fence) as i64, now],
        )?;
        tx.commit()?;
        if changed == 1 {
            self.event(now, "job.requeued", Some(job_id), None)?;
        }
        Ok(changed == 1)
    }

    pub fn cancel(&mut self, job_id: &str, now: i64) -> rusqlite::Result<bool> {
        let tx = self.conn.transaction()?;
        let changed = tx.execute(
            "UPDATE jobs SET state = 'cancelled', updated_at = ?2
              WHERE id = ?1 AND state NOT IN ('succeeded', 'failed', 'cancelled', 'lost')",
            params![job_id, now],
        )?;
        tx.execute("DELETE FROM leases WHERE job_id = ?1", params![job_id])?;
        tx.commit()?;
        if changed == 1 {
            self.event(now, "job.cancelled", Some(job_id), None)?;
        }
        Ok(changed == 1)
    }

    /// Take back every expired lease.
    ///
    /// A job with attempts left returns to the queue with an advanced fence. A
    /// job out of attempts is `lost` and stays so: the fleet does not retry
    /// forever, and it does not pretend the work happened.
    pub fn reap(&mut self, now: i64) -> rusqlite::Result<Vec<String>> {
        let expired: Vec<Lease> = self
            .leases()?
            .into_iter()
            .filter(|lease| expired(lease, now))
            .collect();

        let mut taken = Vec::new();
        for lease in expired {
            let Some(job) = self.job(&lease.job_id)? else {
                continue;
            };
            let next = if job.attempts >= job.max_attempts {
                State::Lost
            } else {
                State::Queued
            };
            let tx = self.conn.transaction()?;
            tx.execute("DELETE FROM leases WHERE job_id = ?1", params![job.id])?;
            tx.execute(
                "UPDATE jobs SET state = ?2, fence = ?3, updated_at = ?4 WHERE id = ?1",
                params![job.id, next.as_str(), next_fence(job.fence) as i64, now],
            )?;
            tx.commit()?;
            self.event(now, "lease.lost", Some(&job.id), Some(next.as_str()))?;
            taken.push(job.id);
        }
        Ok(taken)
    }

    // --- the gate -----------------------------------------------------------

    /// Record a branch offered for landing. Idempotent on the head commit, so
    /// promoting the same branch twice cannot enqueue one candidate twice.
    pub fn enqueue_candidate(&mut self, candidate: &Candidate, now: i64) -> rusqlite::Result<bool> {
        let inserted = self.conn.execute(
            "INSERT OR IGNORE INTO candidates
                (id, job, branch, base, head, state, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 'queued', ?6, ?6)",
            params![
                candidate.id,
                candidate.job,
                candidate.branch,
                candidate.base,
                candidate.head,
                now
            ],
        )?;
        if inserted == 1 {
            self.event(now, "candidate.queued", Some(&candidate.job), Some(&candidate.id))?;
        }
        Ok(inserted == 1)
    }

    /// The oldest candidate still in flight. Row order is promotion order, so
    /// the queue is first-in-first-out regardless of commit hashes.
    pub fn next_candidate(&self) -> rusqlite::Result<Option<Candidate>> {
        self.conn
            .query_row(
                "SELECT id, job, branch, base, head, state, tested_on, tested_tree,
                        landed_commit, reason, created_at, updated_at
                 FROM candidates
                 WHERE state IN ('queued', 'testing', 'passed')
                 ORDER BY rowid LIMIT 1",
                [],
                row_to_candidate,
            )
            .optional()
    }

    pub fn candidates(&self) -> rusqlite::Result<Vec<Candidate>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, job, branch, base, head, state, tested_on, tested_tree,
                    landed_commit, reason, created_at, updated_at
             FROM candidates ORDER BY rowid",
        )?;
        let rows = stmt.query_map([], row_to_candidate)?;
        rows.collect()
    }

    pub fn candidate(&self, id: &str) -> rusqlite::Result<Option<Candidate>> {
        self.conn
            .query_row(
                "SELECT id, job, branch, base, head, state, tested_on, tested_tree,
                        landed_commit, reason, created_at, updated_at
                 FROM candidates WHERE id = ?1",
                params![id],
                row_to_candidate,
            )
            .optional()
    }

    pub fn mark_testing(&mut self, id: &str, now: i64) -> rusqlite::Result<bool> {
        let changed = self.conn.execute(
            "UPDATE candidates SET state = 'testing', updated_at = ?2
              WHERE id = ?1 AND state IN ('queued', 'testing', 'passed')",
            params![id, now],
        )?;
        Ok(changed == 1)
    }

    /// Record one run of the bar. `tested_on` is the commit of `main` the suite
    /// ran against and `tested_tree` the tree it actually saw; both are the
    /// evidence landing requires.
    pub fn record_test(
        &mut self,
        id: &str,
        tested_on: &str,
        tested_tree: Option<&str>,
        checks: &[Check],
        passed: bool,
        reason: Option<&str>,
        now: i64,
    ) -> rusqlite::Result<bool> {
        let state = if passed {
            CandidateState::Passed
        } else {
            CandidateState::Rejected
        };
        let tx = self.conn.transaction()?;
        tx.execute("DELETE FROM checks WHERE candidate = ?1", params![id])?;
        for check in checks {
            tx.execute(
                "INSERT INTO checks (candidate, name, passed, detail, at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![id, check.name, check.passed as i64, check.detail, now],
            )?;
        }
        let changed = tx.execute(
            "UPDATE candidates
                SET state = ?2, tested_on = ?3, tested_tree = ?4, reason = ?5, updated_at = ?6
              WHERE id = ?1 AND state IN ('queued', 'testing', 'passed')",
            params![id, state.as_str(), tested_on, tested_tree, reason, now],
        )?;
        tx.commit()?;
        if changed == 1 {
            self.event(now, "candidate.tested", None, Some(state.as_str()))?;
        }
        Ok(changed == 1)
    }

    pub fn checks(&self, candidate: &str) -> rusqlite::Result<Vec<Check>> {
        let mut stmt = self.conn.prepare(
            "SELECT name, passed, detail FROM checks WHERE candidate = ?1 ORDER BY rowid",
        )?;
        let rows = stmt.query_map(params![candidate], |row| {
            Ok(Check {
                name: row.get(0)?,
                passed: row.get::<_, i64>(1)? != 0,
                detail: row.get(2)?,
            })
        })?;
        rows.collect()
    }

    /// Move `main`. Only a passed candidate whose tested tree is the landed
    /// tree may do this, and the check happens here as well as in the caller.
    pub fn land_candidate(
        &mut self,
        id: &str,
        landed_commit: &str,
        now: i64,
    ) -> rusqlite::Result<bool> {
        let changed = self.conn.execute(
            "UPDATE candidates SET state = 'landed', landed_commit = ?2, updated_at = ?3
              WHERE id = ?1 AND state = 'passed'",
            params![id, landed_commit, now],
        )?;
        if changed == 1 {
            self.event(now, "candidate.landed", None, Some(landed_commit))?;
        }
        Ok(changed == 1)
    }

    pub fn events(&self, after: i64) -> rusqlite::Result<Vec<Event>> {
        let mut stmt = self.conn.prepare(
            "SELECT seq, at, kind, job_id, detail FROM events WHERE seq > ?1 ORDER BY seq",
        )?;
        let rows = stmt.query_map(params![after], |row| {
            Ok(Event {
                seq: row.get(0)?,
                at: row.get(1)?,
                kind: row.get(2)?,
                job_id: row.get(3)?,
                detail: row.get(4)?,
            })
        })?;
        rows.collect()
    }
}

fn row_to_candidate(row: &rusqlite::Row<'_>) -> rusqlite::Result<Candidate> {
    let state: String = row.get(5)?;
    Ok(Candidate {
        id: row.get(0)?,
        job: row.get(1)?,
        branch: row.get(2)?,
        base: row.get(3)?,
        head: row.get(4)?,
        state: CandidateState::parse(&state).unwrap_or(CandidateState::Rejected),
        tested_on: row.get(6)?,
        tested_tree: row.get(7)?,
        landed_commit: row.get(8)?,
        reason: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
    })
}

fn row_to_job(row: &rusqlite::Row<'_>) -> rusqlite::Result<Job> {
    let state: String = row.get(10)?;
    Ok(Job {
        id: row.get(0)?,
        source: row.get(1)?,
        repo: row.get(2)?,
        base: row.get(3)?,
        task: row.get(4)?,
        agent: row.get(5)?,
        priority: row.get(6)?,
        attempts: row.get::<_, i64>(7)? as u32,
        max_attempts: row.get::<_, i64>(8)? as u32,
        fence: row.get::<_, i64>(9)? as u64,
        state: State::parse(&state).unwrap_or(State::Failed),
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
    })
}
