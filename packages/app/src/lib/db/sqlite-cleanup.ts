import type { Database } from "@sqlite.org/sqlite-wasm";

const DELETE_AFTER_DAYS = 30;

/**
 * Physically delete what has been in the trash for 30 days, and tags no card
 * uses any more, after moving cards that got lost in a trashed column to the
 * trash. Follows `cleanup.rs` in the Rust core: when that changes,
 * change this too.
 */
export function deleteExpired(db: Database, now = new Date()): void {
  const threshold = new Date(now.getTime() - DELETE_AFTER_DAYS * 86_400_000).toISOString();
  const expired = "deleted_at IS NOT NULL AND deleted_at < ?";
  db.transaction("IMMEDIATE", () => {
    rescueHiddenCards(db, now.toISOString());
    db.exec({
      sql: `DELETE FROM card_tags WHERE card_id IN (SELECT id FROM cards WHERE ${expired})`,
      bind: [threshold],
    });
    db.exec({ sql: `DELETE FROM cards WHERE ${expired}`, bind: [threshold] });
    // Referenced by a card, a column cannot be deleted, and the failure
    // would undo all of this.
    db.exec({
      sql: `DELETE FROM columns WHERE ${expired} AND id NOT IN (SELECT column_id FROM cards)`,
      bind: [threshold],
    });
    db.exec("DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM card_tags)");
  });
}

/**
 * Older versions could leave a live card in a trashed column, where neither the
 * board nor the trash shows it. Trash it with its column, so that restoring the
 * column brings it back. The column and all that comes back with it count as
 * deleted now, because they may be about to expire, or have expired already.
 */
function rescueHiddenCards(db: Database, now: string): void {
  db.exec({
    sql: `UPDATE columns SET deleted_at = ?1, updated_at = ?1
          WHERE deleted_at IS NOT NULL
            AND id IN (SELECT column_id FROM cards WHERE deleted_at IS NULL)`,
    bind: [now],
  });
  db.exec({
    sql: `UPDATE cards SET deleted_at = ?1, deleted_with_column = 1, updated_at = ?1
          WHERE (deleted_at IS NULL OR deleted_with_column = 1)
            AND column_id IN (SELECT id FROM columns WHERE deleted_at = ?1)`,
    bind: [now],
  });
}
