// SPDX-License-Identifier: LicenseRef-Proprietary
/** Split a command line into a command and its flags. No IO, no globals. */
export interface Parsed {
  command: string;
  flags: Record<string, string | true>;
}

export function parseArgs(argv: readonly string[]): Parsed {
  const [command = "help", ...rest] = argv;
  const flags: Record<string, string | true> = {};
  for (const arg of rest) {
    if (!arg.startsWith("--")) continue;
    const body = arg.slice(2);
    const eq = body.indexOf("=");
    if (eq === -1) flags[body] = true;
    else flags[body.slice(0, eq)] = body.slice(eq + 1);
  }
  return { command, flags };
}
