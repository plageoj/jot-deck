/** Messages between the Workers of the app's tabs, over a BroadcastChannel. */

import type { DatabaseCommand, DatabaseOutcome } from "./db-protocol";

/**
 * Tabs loaded before and after a deployment can be open together. Raise this
 * when an older tab could no longer work with a newer one: a changed message,
 * or an operation added or changed in its arguments or result.
 */
export const PROTOCOL_VERSION = 2;

/**
 * Every version of the app reads `version` and `type` of every message, `from`
 * of a `request`, and all of `leader` and `mismatch`, and the names of the locks
 * in `db-coordinator.ts`. Those must never change.
 */
export type RelayMessage =
  /** `write` numbers the writes of the sender; null for anything else. */
  | { type: "request"; from: string; id: string; command: DatabaseCommand; write: number | null }
  | { type: "response"; to: string; id: string; outcome: DatabaseOutcome }
  /** The addressed tab's request was heard, but the database is still opening. */
  | { type: "opening"; to: string }
  /** The sender has the database open. Sent on taking over and on being hidden. */
  | { type: "leader"; from: string; visible: boolean }
  /** The sender is on screen and offers to take over from a hidden leader. */
  | { type: "want"; from: string }
  /** The leader is stepping down in favour of the addressed tab. */
  | { type: "handoff"; to: string }
  /** The number of the last change to the data, which only ever grows, and the
   * tab that made it; null when the number is merely told again. */
  | { type: "changed"; revision: number; by: string | null }
  /** The sender may have missed changes and asks the leader for `changed`. */
  | { type: "sync"; from: string }
  /** The leader cannot answer the addressed tab, which runs another version. */
  | { type: "mismatch"; to: string };

export type RelayEnvelope = RelayMessage & { version: number };
