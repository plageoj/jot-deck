import type { Database } from "@sqlite.org/sqlite-wasm";

const DELETE_AFTER_DAYS = 30;

/**
 * Physically delete what has been in the trash for 30 days, and tags no card
 * uses any more. Follows `cleanup.rs` in the Rust core: when that changes,
 * change this too.
 */
export function deleteExpired(db: Database, now = new Date()): void {
  const threshold = new Date(now.getTime() - DELETE_AFTER_DAYS * 86_400_000).toISOString();
  const expired = "deleted_at IS NOT NULL AND deleted_at < ?";
  db.transaction("IMMEDIATE", () => {
    db.exec({
      sql: `DELETE FROM card_tags WHERE card_id IN (SELECT id FROM cards WHERE ${expired})`,
      bind: [threshold],
    });
    db.exec({ sql: `DELETE FROM cards WHERE ${expired}`, bind: [threshold] });
    // Referenced by a live card, a column cannot be deleted, and the failure
    // would undo all of this.
    db.exec({
      sql: `DELETE FROM columns WHERE ${expired} AND id NOT IN (SELECT column_id FROM cards)`,
      bind: [threshold],
    });
    db.exec("DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM card_tags)");
  });
}
