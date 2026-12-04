// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * What is left of the weaver: the thread record's file, the money, and two
 * helpers the tick shares.
 *
 * The batch weaver's verbs left (`plan/issues/0080-the-weaver-verbs-leave.md`).
 * One pass of the timer is the whole of the work now, and it lives in
 * `src/tick.ts`; this file keeps only what the tick, the thread record and the
 * lane line still import.
 */

/** Where the thread record lives, relative to the directory loom runs in. */
export const DEFAULT_WEAVER_DB = "var/weaver.db";

/** Whole micro-USD as dollars to four places, with no float in the money. */
export function formatUsd(microUsd: number): string {
  const ticks = Math.round(microUsd / 100);
  const dollars = Math.floor(ticks / 10_000);
  return `$${dollars}.${String(ticks % 10_000).padStart(4, "0")}`;
}

/** One line: no newlines, no runs of space, so a reason cannot break the sentence. */
export function oneLine(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** A value as one shell word, whatever it holds. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
