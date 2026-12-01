// SPDX-License-Identifier: LicenseRef-Proprietary
//! The facts about a worker fleet that hold without IO.
//!
//! Every function here takes `now` as an argument. Nothing in this crate reads
//! the clock, opens a file, or talks to a socket. That is the whole point: the
//! rules about custody of a job are the rules that are hardest to get right,
//! and they are testable here without a server or a sleep.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// How long a claim holds before the fleet may hand the job to someone else.
pub const DEFAULT_TTL_MS: i64 = 120_000;

/// How many times a job may be claimed before the fleet stops trying.
pub const DEFAULT_MAX_ATTEMPTS: u32 = 2;

/// How many jobs one repository may have running at once, by default.
///
/// A cap per repository keeps one busy repo from starving the others on a
/// shared box, and keeps the merge queue from being flooded by a single burst.
pub const DEFAULT_MAX_PER_REPO: usize = 4;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Queued,
    Leased,
    Running,
    Succeeded,
    Failed,
    Cancelled,
    Lost,
}

impl State {
    pub fn as_str(self) -> &'static str {
        match self {
            State::Queued => "queued",
            State::Leased => "leased",
            State::Running => "running",
            State::Succeeded => "succeeded",
            State::Failed => "failed",
            State::Cancelled => "cancelled",
            State::Lost => "lost",
        }
    }

    pub fn parse(text: &str) -> Option<State> {
        Some(match text {
            "queued" => State::Queued,
            "leased" => State::Leased,
            "running" => State::Running,
            "succeeded" => State::Succeeded,
            "failed" => State::Failed,
            "cancelled" => State::Cancelled,
            "lost" => State::Lost,
            _ => return None,
        })
    }

    /// A job in a terminal state is never claimed and never reaped again.
    pub fn is_terminal(self) -> bool {
        matches!(
            self,
            State::Succeeded | State::Failed | State::Cancelled | State::Lost
        )
    }

    /// Only a queued job may be claimed.
    pub fn is_claimable(self) -> bool {
        self == State::Queued
    }

    /// A job a worker may still report on: it has a live custody claim.
    pub fn holds_custody(self) -> bool {
        matches!(self, State::Leased | State::Running)
    }
}

/// One unit of work handed to one worker.
///
/// A job names *where* it runs (`repo`, `base`), *what* it runs (`agent`,
/// `task`), and nothing about whether the work is any good. Loom carries
/// execution facts; the gate carries the verdict.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Job {
    pub id: String,
    pub source: String,
    pub repo: String,
    pub base: String,
    pub task: String,
    pub agent: String,
    pub priority: i64,
    pub attempts: u32,
    pub max_attempts: u32,
    pub fence: u64,
    pub state: State,
    pub created_at: i64,
    pub updated_at: i64,
}

/// The claim a worker holds on one job.
///
/// The lease is the only thing that lets a worker write. It carries the fence
/// it was granted, so a worker whose lease expired and whose job was handed to
/// someone else cannot come back later and overwrite the newer attempt.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Lease {
    pub job_id: String,
    pub worker: String,
    pub fence: u64,
    pub until: i64,
    pub repo: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Limits {
    pub max_per_repo: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Limits {
            max_per_repo: DEFAULT_MAX_PER_REPO,
        }
    }
}

/// A lease is dead once `now` reaches `until`. The boundary is inclusive: at
/// `until` the fleet may already be handing the job on, so a heartbeat at
/// exactly `until` is too late.
pub fn expired(lease: &Lease, now: i64) -> bool {
    now >= lease.until
}

/// The fence advances on every change of custody: each claim and each reap.
///
/// Monotonic and never reused, so "the fence I was given" identifies an
/// attempt, not a job.
pub fn next_fence(current: u64) -> u64 {
    current + 1
}

/// A write is allowed only when the fence it presents is the job's current
/// fence. A stale worker presents a smaller one and is refused.
pub fn fence_ok(expected: u64, presented: u64) -> bool {
    expected == presented
}

/// Which job to run next, given everything queued and everything leased.
///
/// Order is priority descending, then age ascending, then id ascending, so the
/// choice is total and does not depend on how the caller happened to sort.
/// Returns `None` when nothing is claimable or every repository is at its cap.
pub fn pick<'a>(
    queued: &'a [Job],
    leases: &[Lease],
    limits: &Limits,
    now: i64,
) -> Option<&'a Job> {
    let mut running: HashMap<&str, usize> = HashMap::new();
    for lease in leases.iter().filter(|lease| !expired(lease, now)) {
        *running.entry(lease.repo.as_str()).or_default() += 1;
    }

    let mut eligible: Vec<&Job> = queued
        .iter()
        .filter(|job| job.state.is_claimable() && job.attempts < job.max_attempts)
        .filter(|job| {
            running.get(job.repo.as_str()).copied().unwrap_or(0) < limits.max_per_repo
        })
        .collect();

    eligible.sort_by(|a, b| {
        b.priority
            .cmp(&a.priority)
            .then(a.created_at.cmp(&b.created_at))
            .then(a.id.cmp(&b.id))
    });

    eligible.into_iter().next()
}

/// The leases the fleet must take back: every one whose time ran out.
pub fn reapable<'a>(leases: &'a [Lease], now: i64) -> Vec<&'a Lease> {
    leases.iter().filter(|lease| expired(lease, now)).collect()
}

// --- the gate ---------------------------------------------------------------

/// Where a candidate is in the landing path.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CandidateState {
    Queued,
    Testing,
    Passed,
    Landed,
    Rejected,
}

impl CandidateState {
    pub fn as_str(self) -> &'static str {
        match self {
            CandidateState::Queued => "queued",
            CandidateState::Testing => "testing",
            CandidateState::Passed => "passed",
            CandidateState::Landed => "landed",
            CandidateState::Rejected => "rejected",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        Some(match text {
            "queued" => CandidateState::Queued,
            "testing" => CandidateState::Testing,
            "passed" => CandidateState::Passed,
            "landed" => CandidateState::Landed,
            "rejected" => CandidateState::Rejected,
            _ => return None,
        })
    }

    pub fn is_terminal(self) -> bool {
        matches!(self, CandidateState::Landed | CandidateState::Rejected)
    }
}

/// One branch offered for landing.
///
/// `tested_on` and `tested_tree` are the evidence: the commit of `main` the
/// checks ran against, and the tree the checks actually saw. Landing requires
/// the tree produced at landing time to be that same tree.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Candidate {
    pub id: String,
    pub job: String,
    pub branch: String,
    pub base: String,
    pub head: String,
    pub state: CandidateState,
    pub tested_on: Option<String>,
    pub tested_tree: Option<String>,
    pub landed_commit: Option<String>,
    pub reason: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Check {
    pub name: String,
    pub passed: bool,
    pub detail: String,
}

/// What the gate should do with one candidate, given where `main` is now.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Step {
    Test,
    Land,
    Wait,
}

/// The rule that makes a stale green harmless.
///
/// A passed candidate is only landable while `main` still points at the commit
/// it was tested on. If `main` moved, the tree that was green no longer exists
/// and the candidate goes back to the suite.
pub fn next_step(candidate: &Candidate, main: &str) -> Step {
    match candidate.state {
        CandidateState::Queued | CandidateState::Testing => Step::Test,
        CandidateState::Passed => match candidate.tested_on.as_deref() {
            Some(tested) if tested == main => Step::Land,
            _ => Step::Test,
        },
        CandidateState::Landed | CandidateState::Rejected => Step::Wait,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(id: &str, repo: &str, priority: i64, created_at: i64) -> Job {
        Job {
            id: id.to_string(),
            source: "test".into(),
            repo: repo.into(),
            base: "main".into(),
            task: "task.md".into(),
            agent: "worker".into(),
            priority,
            attempts: 0,
            max_attempts: DEFAULT_MAX_ATTEMPTS,
            fence: 0,
            state: State::Queued,
            created_at,
            updated_at: created_at,
        }
    }

    fn lease(job_id: &str, repo: &str, fence: u64, until: i64) -> Lease {
        Lease {
            job_id: job_id.into(),
            worker: "w".into(),
            fence,
            until,
            repo: repo.into(),
        }
    }

    #[test]
    fn higher_priority_wins() {
        let jobs = vec![job("a", "r", 0, 10), job("b", "r", 5, 20)];
        let picked = pick(&jobs, &[], &Limits::default(), 0).unwrap();
        assert_eq!(picked.id, "b");
    }

    #[test]
    fn older_wins_a_tie() {
        let jobs = vec![job("a", "r", 0, 20), job("b", "r", 0, 10)];
        let picked = pick(&jobs, &[], &Limits::default(), 0).unwrap();
        assert_eq!(picked.id, "b");
    }

    #[test]
    fn a_repository_at_its_cap_is_skipped() {
        let jobs = vec![job("a", "busy", 9, 0), job("b", "calm", 0, 0)];
        let leases = vec![lease("x", "busy", 1, 100)];
        let limits = Limits { max_per_repo: 1 };
        let picked = pick(&jobs, &leases, &limits, 0).unwrap();
        assert_eq!(picked.id, "b");
    }

    #[test]
    fn an_expired_lease_does_not_hold_a_slot() {
        let jobs = vec![job("a", "busy", 0, 0)];
        let leases = vec![lease("x", "busy", 1, 50)];
        let limits = Limits { max_per_repo: 1 };
        assert!(pick(&jobs, &leases, &limits, 50).is_some());
    }

    #[test]
    fn a_job_out_of_attempts_is_not_picked() {
        let mut exhausted = job("a", "r", 9, 0);
        exhausted.attempts = DEFAULT_MAX_ATTEMPTS;
        assert!(pick(&[exhausted], &[], &Limits::default(), 0).is_none());
    }

    #[test]
    fn expiry_is_inclusive_at_the_boundary() {
        let lease = lease("a", "r", 1, 100);
        assert!(!expired(&lease, 99));
        assert!(expired(&lease, 100));
    }

    #[test]
    fn the_fence_advances_and_stale_writes_are_refused() {
        let f = next_fence(4);
        assert_eq!(f, 5);
        assert!(fence_ok(f, 5));
        assert!(!fence_ok(f, 4));
    }

    fn candidate(state: CandidateState, tested_on: Option<&str>) -> Candidate {
        Candidate {
            id: "c".into(),
            job: "j".into(),
            branch: "job/j".into(),
            base: "base".into(),
            head: "head".into(),
            state,
            tested_on: tested_on.map(str::to_string),
            tested_tree: None,
            landed_commit: None,
            reason: None,
            created_at: 0,
            updated_at: 0,
        }
    }

    #[test]
    fn a_queued_candidate_is_tested() {
        assert_eq!(
            next_step(&candidate(CandidateState::Queued, None), "main"),
            Step::Test
        );
    }

    #[test]
    fn a_green_candidate_on_the_current_main_lands() {
        let c = candidate(CandidateState::Passed, Some("main"));
        assert_eq!(next_step(&c, "main"), Step::Land);
    }

    #[test]
    fn a_green_candidate_is_retested_after_main_moves() {
        let c = candidate(CandidateState::Passed, Some("old"));
        assert_eq!(next_step(&c, "new"), Step::Test);
    }

    #[test]
    fn a_green_candidate_with_no_evidence_is_retested() {
        let c = candidate(CandidateState::Passed, None);
        assert_eq!(next_step(&c, "main"), Step::Test);
    }

    #[test]
    fn terminal_candidates_are_left_alone() {
        for state in [CandidateState::Landed, CandidateState::Rejected] {
            assert_eq!(next_step(&candidate(state, Some("main")), "main"), Step::Wait);
        }
    }
}
