import type { Card, ChangeRecord, Column, Deck } from "#lib/types.ts";

export function makeDeck(id: string, name = id): Deck {
  return {
    id,
    name,
    sort_order: "created_desc",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

export function makeColumn(
  id: string,
  deckId: string,
  options: {
    position?: number;
    deletedAt?: string;
    description?: string | null;
    private?: boolean;
  } = {},
): Column {
  return {
    id,
    deck_id: deckId,
    name: `${id}-name`,
    position: options.position ?? 0,
    description: options.description ?? null,
    private: options.private ?? false,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    deleted_at: options.deletedAt ?? null,
  };
}

export function makeCard(
  id: string,
  columnId: string,
  options: {
    position?: number;
    content?: string;
    deletedAt?: string;
    deletedWithColumn?: boolean;
    lockedBy?: string | null;
    lockedAt?: string | null;
  } = {},
): Card {
  return {
    id,
    column_id: columnId,
    content: options.content ?? `${id} content`,
    score: 0,
    position: options.position ?? 0,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    deleted_at: options.deletedAt ?? null,
    deleted_with_column: options.deletedWithColumn ?? false,
    locked_by: options.lockedBy ?? null,
    locked_at: options.lockedAt ?? null,
  };
}

/** An external write by the MCP connection `conn-1` unless overridden. */
export function makeChange(
  id: string,
  options: Partial<ChangeRecord> & Pick<ChangeRecord, "op">,
): ChangeRecord {
  return {
    id,
    deck_id: "deck-1",
    target_kind: options.op.endsWith("column") ? "column" : "card",
    target_id: "card-1",
    before: null,
    after: null,
    author: { source: "mcp", id: "conn-1", label: "Claude Code" },
    created_at: "2026-01-01T00:00:00Z",
    ...options,
  };
}
