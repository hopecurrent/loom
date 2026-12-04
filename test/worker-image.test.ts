// SPDX-License-Identifier: LicenseRef-Proprietary
// The worker's image: Node, git, and pi at a pinned version, and nothing of the
// owner's. The file is read and its lines are asserted; with
// `LOOM_CONTAINER_SMOKE=1` the image is also built, which needs a runtime.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const deploy = join(root, "deploy");
const dockerfile = join(deploy, "worker.Dockerfile");
const readme = join(deploy, "README.md");

/** The Dockerfile's lines that are not comments or blank: what docker reads. */
function instructions(): string[] {
  return readFileSync(dockerfile, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

/** One `FROM` line's image, without its digest. */
function fromImages(): string[] {
  return instructions()
    .filter((line) => /^FROM\s/i.test(line))
    .map((line) => line.split(/\s+/)[1] ?? "");
}

test("the base image is pinned by digest, so the runtime does not move when the tag does", () => {
  const from = instructions().filter((line) => /^FROM\s/i.test(line));
  assert.ok(from.length >= 1, "the file names a base image");
  for (const line of from) {
    assert.match(line, /^FROM\s+[\w./-]+:[\w.-]+@sha256:[0-9a-f]{64}$/, line);
  }
});

test("the base is Node 24", () => {
  for (const image of fromImages()) {
    assert.match(image, /^node:24[-.]/, image);
  }
});

test("Node and git are in the image", () => {
  const text = instructions().join("\n");
  assert.match(text, /\bgit\b/, "git is installed");
  // The base is Node 24, so `node` is there; the test names it so a base that
  // drops it fails here rather than at the first run.
  assert.match(fromImages().join(" "), /^node:24/);
});

test("pi is installed from its published package at a pinned version", () => {
  const text = instructions().join("\n");
  const install = /npm install\s+[^\n]*@mariozechner\/pi@\$\{PI_VERSION\}/.exec(text);
  assert.ok(install !== null, `pi is installed from its package:\n${text}`);
  assert.match(text, /^ARG PI_VERSION=\d+\.\d+\.\d+$/m, "the version is pinned, not a range");
  // No tag, no range, no `latest`: the version is one the release named.
  assert.doesNotMatch(text, /@mariozechner\/pi@(latest|next|\^|~|\*)/);
});

test("the image holds no extensions and no MCP configuration", () => {
  const text = instructions().join("\n");
  assert.doesNotMatch(text, /extensions?\b/i);
  assert.doesNotMatch(text, /mcp/i);
});

test("every COPY comes from inside deploy/", () => {
  const copied = instructions().filter((line) => /^(COPY|ADD)\s/i.test(line));
  for (const line of copied) {
    const [, ...rest] = line.split(/\s+/);
    // The last argument is the destination; every other one is a source, and
    // `--flag` entries are neither.
    const args = rest.filter((arg) => !arg.startsWith("--"));
    const sources = args.slice(0, -1);
    assert.ok(sources.length >= 1, `a copy names a source: ${line}`);
    for (const source of sources) {
      assert.doesNotMatch(source, /^(https?:|git@)/, `no copy from a URL: ${line}`);
      const inside = join(deploy, source);
      const path = relative(deploy, inside);
      assert.ok(
        path !== "" && !path.startsWith("..") && !path.includes(`..${sep}`),
        `a copy from outside deploy/ would carry the desk's files: ${line}`,
      );
    }
  }
});

test("the README says how to build the image and how to read its digest", () => {
  const text = readFileSync(readme, "utf8");
  assert.match(text, /docker build -f deploy\/worker\.Dockerfile -t loom-worker \./);
  assert.match(text, /docker (image )?inspect[^\n]*--format[^\n]*RepoDigests|RepoDigests/);
  assert.match(text, /@sha256:/);
});

test(
  "the image builds",
  { skip: process.env.LOOM_CONTAINER_SMOKE === "1" ? false : "set LOOM_CONTAINER_SMOKE=1 to build the image" },
  () => {
    const ran = spawnSync(
      "docker",
      ["build", "-f", "deploy/worker.Dockerfile", "-t", "loom-worker", "."],
      { cwd: root, encoding: "utf8", timeout: 30 * 60_000 },
    );
    assert.equal(ran.status, 0, `${ran.stdout}\n${ran.stderr}`);
  },
);
