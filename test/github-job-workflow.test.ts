// SPDX-License-Identifier: LicenseRef-Proprietary
// The workflow that runs one job on a GitHub runner: `deploy/github/loom-job.yml`.
//
// The file is read as text rather than parsed. The properties this test holds
// are the ones a parser would not see anyway — that the only trigger is the
// manual one, that the agent's step names no secret, that the one push names
// `job/` — and they are read from the file a person copies into
// `.github/workflows/`. `specs/03-isolation.md`, `ISO-github-job`.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const workflow = join(root, "deploy", "github", "loom-job.yml");
const dockerfile = join(root, "deploy", "worker.Dockerfile");

function text(): string {
  return readFileSync(workflow, "utf8");
}

/** The file's lines, with whole-line comments removed and trailing space trimmed. */
function lines(): string[] {
  return text()
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .map((line) => line.replace(/\s+$/, ""));
}

/** The block under a top-level key, up to the next top-level key. */
function topLevel(name: string): string[] {
  const all = lines();
  const start = all.findIndex((line) => line === `${name}:`);
  if (start === -1) return [];
  const rest = all.slice(start + 1);
  const end = rest.findIndex((line) => /^[a-z-]+:/.test(line));
  return end === -1 ? rest : rest.slice(0, end);
}

/** The `name` of every step in the one job, in the order they appear. */
function steps(): { name: string; body: string[] }[] {
  const all = lines();
  const at = all.findIndex((line) => /^ {4}steps:\s*$/.test(line));
  assert.notEqual(at, -1, "the workflow has a job with steps");
  const body = all.slice(at + 1);
  const found: { name: string; body: string[] }[] = [];
  for (const line of body) {
    const head = /^ {6}- (.*)$/.exec(line);
    if (head) {
      const named = /^name:\s*(.+)$/.exec(head[1]);
      found.push({ name: named ? named[1].trim() : head[1].trim(), body: [head[1]] });
      continue;
    }
    // A later top-level key ends the steps, and a shallower line is the next key
    // of the job (`runs-on`, `timeout-minutes`) only if it comes first.
    if (/^[a-z-]+:/.test(line)) break;
    if (found.length > 0) found[found.length - 1].body.push(line);
  }
  return found;
}

test("the only trigger is workflow_dispatch, with five inputs", () => {
  assert.ok(existsSync(workflow), `${workflow} exists`);
  const triggers = topLevel("on")
    .filter((line) => /^ {2}[a-z_]+:/.test(line))
    .map((line) => line.trim().replace(/:$/, ""));
  assert.deepEqual(triggers, ["workflow_dispatch"]);
  assert.equal(
    lines().filter((line) => /^ {2}(pull_request|push|schedule|merge_group|release|issues):/.test(line))
      .length,
    0,
    "no other trigger appears anywhere in the file",
  );
  const inputs = topLevel("on")
    .filter((line) => /^ {6}[a-z]+:\s*$/.test(line))
    .map((line) => line.trim().replace(/:$/, ""));
  assert.deepEqual(inputs.sort(), ["base", "job", "model", "task", "thinking"]);
});

test("the permissions are contents: write and nothing else", () => {
  assert.deepEqual(
    topLevel("permissions")
      .map((line) => line.trim())
      .filter((line) => line !== ""),
    ["contents: write"],
  );
});

test("the checkout of this repository persists no credential", () => {
  const first = steps()[0];
  assert.ok(first, "the first step exists");
  assert.equal(first.body[0], "uses: actions/checkout@v4");
  assert.ok(
    first.body.some((line) => /persist-credentials:\s*false/.test(line)),
    "the checkout of this repository sets persist-credentials: false",
  );
});

test("the step that runs the agent script names no secret and no token", () => {
  const agent = steps().find((step) => step.body.some((line) => line.includes("deploy/agent-pi.sh")));
  assert.ok(agent, "one step runs deploy/agent-pi.sh");
  const body = agent.body.join("\n");
  assert.doesNotMatch(body, /secrets\./);
  assert.doesNotMatch(body, /secrets:/);
  assert.doesNotMatch(body, /\btoken\b/i);
  assert.doesNotMatch(body, /GITHUB_TOKEN/);
});

test("the pi version equals PI_VERSION in deploy/worker.Dockerfile", () => {
  const pinned = /^ARG PI_VERSION=(.+)$/m.exec(readFileSync(dockerfile, "utf8"));
  assert.ok(pinned, "deploy/worker.Dockerfile pins PI_VERSION");
  const installed = /@earendil-works\/pi-coding-agent@([^\s"'`]+)/.exec(text());
  assert.ok(installed, "the workflow installs the pi agent at a version");
  assert.equal(installed[1], pinned[1].trim());
});

test("the only git push names job/ and the job input", () => {
  const pushes = lines().filter((line) => /git\s+push\b/.test(line));
  assert.equal(pushes.length, 1, "the file holds exactly one git push");
  assert.match(pushes[0], /job\/\$\{\{\s*inputs\.job\s*\}\}/);
  assert.doesNotMatch(pushes[0], /\bmain\b/);
  assert.doesNotMatch(pushes[0], /--all|--mirror|--tags|--force/);
});
