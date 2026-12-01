// SPDX-License-Identifier: LicenseRef-Proprietary
mod api;
mod gate;
mod mcp;

use anyhow::Result;
use clap::{Parser, Subcommand};
use loom_core::{Job, Limits, State, DEFAULT_MAX_ATTEMPTS, DEFAULT_TTL_MS};
use loom_store::Store;

fn now() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock before the epoch")
        .as_millis() as i64
}

#[derive(Parser)]
#[command(name = "loom", about = "The worker fleet under thread-flow")]
struct Cli {
    #[arg(long, default_value = "loom.db", global = true)]
    db: String,
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Subcommand)]
enum Cmd {
    /// Serve the fleet over HTTP.
    Serve {
        #[arg(long, default_value = "127.0.0.1:8787")]
        addr: String,
    },
    /// Serve the fleet over MCP, on stdio, for a session or a model.
    Mcp,
    /// Run the gate: merge candidates onto main, check, and land.
    Gate {
        /// The repository the gate lands into.
        #[arg(long)]
        repo: String,
        /// Where the gate prepares its worktrees.
        #[arg(long)]
        work: String,
        /// How many test/land steps one run may take before stopping.
        #[arg(long, default_value_t = 64)]
        steps: u32,
    },
    /// List candidates for landing.
    Candidates,
    /// The checks one candidate ran, with their output.
    Checks { id: String },
    /// Put one job in the queue.
    Enqueue {
        #[arg(long)]
        repo: String,
        #[arg(long, default_value = "main")]
        base: String,
        #[arg(long)]
        task: String,
        #[arg(long)]
        agent: String,
        #[arg(long)]
        id: Option<String>,
        #[arg(long, default_value = "thread-flow")]
        source: String,
        #[arg(long, default_value_t = 0)]
        priority: i64,
        #[arg(long, default_value_t = DEFAULT_MAX_ATTEMPTS)]
        max_attempts: u32,
    },
    /// List jobs, queued by default.
    Ls {
        #[arg(long)]
        state: Option<String>,
    },
    /// Claim the next job for a worker.
    Claim {
        #[arg(long)]
        worker: String,
        #[arg(long, default_value_t = DEFAULT_TTL_MS)]
        ttl: i64,
        #[arg(long)]
        max_per_repo: Option<usize>,
    },
    /// Extend a claim.
    Beat {
        id: String,
        #[arg(long)]
        fence: u64,
        #[arg(long, default_value_t = DEFAULT_TTL_MS)]
        ttl: i64,
    },
    /// Mark a claimed job as started.
    Start {
        id: String,
        #[arg(long)]
        fence: u64,
    },
    /// Report a finished attempt, green.
    Done {
        id: String,
        #[arg(long)]
        fence: u64,
    },
    /// Report a finished attempt, red.
    Fail {
        id: String,
        #[arg(long)]
        fence: u64,
    },
    /// Cancel a job.
    Cancel { id: String },
    /// Take back every expired lease.
    Reap,
    /// Show leases currently held.
    Leases,
    /// Show the event log.
    Events {
        #[arg(long, default_value = "0")]
        after: i64,
    },
}

fn main() -> Result<()> {
    let cli = Cli::parse();
    match cli.cmd {
        Cmd::Serve { addr } => api::serve(&cli.db, &addr),

        Cmd::Mcp => mcp::serve(&cli.db),

        Cmd::Gate { repo, work, steps } => gate::run(&cli.db, &repo, &work, steps),

        Cmd::Candidates => {
            let store = Store::open(&cli.db)?;
            for candidate in store.candidates()? {
                println!(
                    "{}\t{}\t{}\t{}\t{}",
                    candidate.state.as_str(),
                    &candidate.id[..candidate.id.len().min(12)],
                    candidate.branch,
                    candidate.tested_on.as_deref().unwrap_or("-"),
                    candidate.reason.unwrap_or_default()
                );
            }
            Ok(())
        }

        Cmd::Checks { id } => {
            let store = Store::open(&cli.db)?;
            for check in store.checks(&id)? {
                println!(
                    "{}\t{}\t{}",
                    if check.passed { "ok" } else { "fail" },
                    check.name,
                    check.detail
                );
            }
            Ok(())
        }

        Cmd::Enqueue {
            repo,
            base,
            task,
            agent,
            id,
            source,
            priority,
            max_attempts,
        } => {
            let mut store = Store::open(&cli.db)?;
            let at = now();
            let id = id.unwrap_or_else(|| format!("job-{at}"));
            let job = Job {
                id: id.clone(),
                source,
                repo,
                base,
                task,
                agent,
                priority,
                attempts: 0,
                max_attempts,
                fence: 0,
                state: State::Queued,
                created_at: at,
                updated_at: at,
            };
            let fresh = store.enqueue(&job, at)?;
            println!("{} {}", if fresh { "queued" } else { "exists" }, id);
            Ok(())
        }

        Cmd::Ls { state } => {
            let store = Store::open(&cli.db)?;
            let want: Option<State> = match state.as_deref() {
                Some(text) => Some(
                    State::parse(text)
                        .ok_or_else(|| anyhow::anyhow!("unknown state: {text}"))?,
                ),
                None => None,
            };
            for job in store.jobs()? {
                if want.map(|w| w == job.state).unwrap_or(job.state == State::Queued) {
                    println!(
                        "{}\t{}\t{}\t{}\t{}",
                        job.state.as_str(),
                        job.id,
                        job.repo,
                        job.priority,
                        job.attempts
                    );
                }
            }
            Ok(())
        }

        Cmd::Claim {
            worker,
            ttl,
            max_per_repo,
        } => {
            let mut store = Store::open(&cli.db)?;
            let limits = Limits {
                max_per_repo: max_per_repo.unwrap_or(loom_core::DEFAULT_MAX_PER_REPO),
            };
            match store.claim(&worker, ttl, &limits, now())? {
                Some(job) => {
                    println!(
                        "{}\t{}\t{}\t{}",
                        job.id, job.fence, job.repo, job.task
                    );
                }
                None => std::process::exit(3),
            }
            Ok(())
        }

        Cmd::Beat { id, fence, ttl } => {
            let mut store = Store::open(&cli.db)?;
            if !store.heartbeat(&id, fence, ttl, now())? {
                anyhow::bail!("stale fence for {id}");
            }
            Ok(())
        }

        Cmd::Start { id, fence } => {
            let mut store = Store::open(&cli.db)?;
            if !store.start(&id, fence, now())? {
                anyhow::bail!("stale fence for {id}");
            }
            Ok(())
        }

        Cmd::Done { id, fence } => {
            let mut store = Store::open(&cli.db)?;
            if !store.finish(&id, fence, State::Succeeded, now())? {
                anyhow::bail!("stale fence for {id}");
            }
            println!("succeeded {id}");
            Ok(())
        }

        Cmd::Fail { id, fence } => {
            let mut store = Store::open(&cli.db)?;
            if !store.finish(&id, fence, State::Failed, now())? {
                anyhow::bail!("stale fence for {id}");
            }
            println!("failed {id}");
            Ok(())
        }

        Cmd::Cancel { id } => {
            let mut store = Store::open(&cli.db)?;
            if !store.cancel(&id, now())? {
                anyhow::bail!("cannot cancel {id}");
            }
            println!("cancelled {id}");
            Ok(())
        }

        Cmd::Reap => {
            let mut store = Store::open(&cli.db)?;
            for id in store.reap(now())? {
                println!("lost {id}");
            }
            Ok(())
        }

        Cmd::Leases => {
            let store = Store::open(&cli.db)?;
            for lease in store.leases()? {
                println!(
                    "{}\t{}\t{}\t{}",
                    lease.job_id, lease.worker, lease.fence, lease.until
                );
            }
            Ok(())
        }

        Cmd::Events { after } => {
            let store = Store::open(&cli.db)?;
            for event in store.events(after)? {
                println!(
                    "{}\t{}\t{}\t{}",
                    event.seq,
                    event.kind,
                    event.job_id.unwrap_or_default(),
                    event.detail.unwrap_or_default()
                );
            }
            Ok(())
        }
    }
}
