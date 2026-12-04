// SPDX-License-Identifier: LicenseRef-Proprietary
// The timer's reference file: `deploy/loom-tick.plist`. It is a deployment's
// file, copied and edited where it is installed, so it holds no person's home
// path and no key launchd does not document. Its paths are `@LOOM_HOME@`,
// written by the `sed` line GETTING-STARTED.md gives, and the environment file
// it needs is read by the command rather than named with a key launchd ignores.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const plist = join(root, "deploy", "loom-tick.plist");

function lines(): string[] {
  return readFileSync(plist, "utf8").split("\n");
}

/** The keys at the plist's top level, in the order they appear. */
function topLevelKeys(): string[] {
  const keys: string[] = [];
  let depth = 0;
  let inComment = false;
  for (const line of lines()) {
    if (inComment) {
      if (line.includes("-->")) inComment = false;
      continue;
    }
    if (line.includes("<!--")) {
      inComment = !line.includes("-->");
      continue;
    }
    const key = /^\s*<key>([^<]+)<\/key>\s*$/.exec(line);
    // The root `<dict>` is one level deep, so its keys are read at two.
    if (depth === 2 && key) keys.push(key[1]);
    for (const tag of line.match(/<(?!\?xml|!DOCTYPE)[^<>]*>/g) ?? []) {
      if (tag.startsWith("</")) depth--;
      else if (!tag.endsWith("/>")) depth++;
    }
  }
  return keys;
}

test("the timer file holds no person's home path", () => {
  const found = lines().filter((line) => /\/Users\/|\/home\//.test(line));
  assert.deepEqual(found, [], "every path is the @LOOM_HOME@ placeholder");
});

test("every top-level key is one launchd documents", () => {
  const documented = new Set([
    "Label",
    "ProgramArguments",
    "EnvironmentVariables",
    "StartInterval",
    "RunAtLoad",
    "ExitTimeOut",
    "StandardOutPath",
    "StandardErrorPath",
    "AbandonProcessGroup",
  ]);
  const keys = topLevelKeys();
  assert.ok(keys.length > 0, "the file is read");
  assert.deepEqual(
    keys.filter((key) => !documented.has(key)),
    [],
    "launchd ignores a key it does not document",
  );
});

test("the command reads the environment file itself", () => {
  const text = readFileSync(plist, "utf8");
  assert.ok(
    text.includes(`set -a; . "$LOOM_HOME/var/loom.env"; set +a; exec `),
    "the environment file is sourced before the tick starts",
  );
});
