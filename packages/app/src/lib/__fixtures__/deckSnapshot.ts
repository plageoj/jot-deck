import type { DatabaseBackend, DeckContents } from "#lib/db/index.ts";

/** `getDeckSnapshot` for a fake backend, made of its other reads so that tests
 * can hold or fail each of them. */
export async function readDeckSnapshot(
  backend: Partial<DatabaseBackend>,
  deckId: string,
): Promise<DeckContents> {
  const columns = await backend.getColumnsByDeck!(deckId);
  const [cardEntries, tags] = await Promise.all([
    Promise.all(
      columns.map(async ({ id }) => [id, await backend.getCardsByColumn!(id)] as const),
    ),
    backend.getTagsByDeck!(deckId),
  ]);
  return { columns, cardsByColumn: Object.fromEntries(cardEntries), tags };
}
