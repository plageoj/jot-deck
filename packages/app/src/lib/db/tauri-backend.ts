/**
 * Tauri Backend Implementation
 *
 * Uses Tauri's invoke API to communicate with the Rust backend.
 * This is the production backend for the desktop app.
 */

import { invoke } from "@tauri-apps/api/core";
import type {
  ActivityPage,
  Card,
  ChangeValue,
  Column,
  Deck,
  ReporterConfig,
  RestoreReport,
  RestoreStep,
  RestoreStepsResult,
  Tag,
} from "../types";
import type {
  DatabaseBackend,
  CreateDeckParams,
  CreateColumnParams,
  CreateCardParams,
  DeckContents,
  ReplaceContentResult,
  DeleteCardResult,
} from "./types";

export class TauriBackend implements DatabaseBackend {
  // Deck operations
  async getAllDecks(): Promise<Deck[]> {
    return invoke<Deck[]>("get_all_decks");
  }

  async getDeck(id: string): Promise<Deck> {
    return invoke<Deck>("get_deck", { id });
  }

  async createDeck(params: CreateDeckParams): Promise<Deck> {
    return invoke<Deck>("create_deck", { params });
  }

  async updateDeck(
    id: string,
    name?: string,
    sortOrder?: string
  ): Promise<Deck> {
    return invoke<Deck>("update_deck", { id, name, sortOrder });
  }

  async deleteDeck(id: string): Promise<void> {
    return invoke("delete_deck", { id });
  }

  // Column operations
  async getColumnsByDeck(deckId: string): Promise<Column[]> {
    return invoke<Column[]>("get_columns_by_deck", { deckId });
  }

  async getColumn(id: string): Promise<Column> {
    return invoke<Column>("get_column", { id });
  }

  async createColumn(params: CreateColumnParams): Promise<Column> {
    return invoke<Column>("create_column", { params });
  }

  async updateColumn(
    id: string,
    name?: string,
    description?: string,
    isPrivate?: boolean,
    restore?: boolean
  ): Promise<Column> {
    return invoke<Column>("update_column", {
      id,
      name,
      description,
      private: isPrivate,
      restore,
    });
  }

  async moveColumn(id: string, position: number): Promise<Column> {
    return invoke<Column>("move_column", { id, position });
  }

  async deleteColumn(id: string): Promise<void> {
    return invoke("delete_column", { id });
  }

  async restoreColumn(id: string): Promise<Column> {
    return invoke<Column>("restore_column", { id });
  }

  async getDeletedColumns(deckId: string): Promise<Column[]> {
    return invoke<Column[]>("get_deleted_columns", { deckId });
  }

  // Card operations
  async getCardsByColumn(columnId: string): Promise<Card[]> {
    return invoke<Card[]>("get_cards_by_column", { columnId });
  }

  async getCard(id: string): Promise<Card> {
    return invoke<Card>("get_card", { id });
  }

  async createCard(params: CreateCardParams): Promise<Card> {
    return invoke<Card>("create_card", { params });
  }

  async replaceCardContent(
    id: string,
    expectedContent: string,
    content: string,
  ): Promise<ReplaceContentResult> {
    return invoke<ReplaceContentResult>("replace_card_content", {
      id,
      expectedContent,
      content,
    });
  }

  async acquireCardLock(id: string, holder: string): Promise<Card> {
    return invoke<Card>("acquire_card_lock", { id, holder });
  }

  async updateCardContentCas(
    id: string,
    content: string,
    expectedUpdatedAt: string,
  ): Promise<Card> {
    return invoke<Card>("update_card_content_cas", {
      id,
      content,
      expectedUpdatedAt,
    });
  }

  async updateCardContentCasOwned(
    id: string,
    holder: string,
    content: string,
    expectedUpdatedAt: string,
  ): Promise<Card> {
    return invoke<Card>("update_card_content_cas_owned", {
      id,
      holder,
      content,
      expectedUpdatedAt,
    });
  }

  async updateCardContentCasAndRelease(
    id: string,
    holder: string,
    content: string,
    expectedUpdatedAt: string,
  ): Promise<Card> {
    return invoke<Card>("update_card_content_cas_and_release", {
      id,
      holder,
      content,
      expectedUpdatedAt,
    });
  }

  async releaseCardLock(id: string, holder: string): Promise<Card> {
    return invoke<Card>("release_card_lock", { id, holder });
  }

  async updateCardScore(id: string, delta: number): Promise<Card> {
    return invoke<Card>("update_card_score", { id, delta });
  }

  async moveCardToColumn(id: string, columnId: string): Promise<Card> {
    return invoke<Card>("move_card_to_column", { id, columnId });
  }

  async moveCard(id: string, position: number): Promise<Card> {
    return invoke<Card>("move_card", { id, position });
  }

  async deleteCard(id: string): Promise<void> {
    return invoke("delete_card", { id });
  }

  async deleteCardUnlessLocked(id: string): Promise<DeleteCardResult> {
    return invoke<DeleteCardResult>("delete_card_unless_locked", { id });
  }

  discardEmptyCard(id: string, holder: string): Promise<void> {
    return invoke("discard_empty_card", { id, holder });
  }

  async restoreCard(id: string): Promise<Card> {
    return invoke<Card>("restore_card", { id });
  }

  async getDeletedCards(deckId: string): Promise<Card[]> {
    return invoke<Card[]>("get_deleted_cards", { deckId });
  }

  async getDeckSnapshot(deckId: string): Promise<DeckContents> {
    return invoke<DeckContents>("get_deck_snapshot", { deckId });
  }

  // Tag operations
  async getTagsByDeck(deckId: string): Promise<Tag[]> {
    return invoke<Tag[]>("get_tags_by_deck", { deckId });
  }

  async getCardsByTag(deckId: string, tagName: string): Promise<string[]> {
    return invoke<string[]>("get_cards_by_tag", { deckId, tagName });
  }

  async getTagSuggestions(deckId: string, prefix: string): Promise<Tag[]> {
    return invoke<Tag[]>("get_tag_suggestions", { deckId, prefix });
  }

  // Settings operations
  async getSettings(key: string): Promise<string | null> {
    const value = await invoke<string | null>("get_settings", { key });
    return value ?? null;
  }

  async setSettings(key: string, value: string): Promise<void> {
    return invoke("set_settings", { key, value });
  }

  // MCP operations
  async generateMcpConfig(writeColumnIds?: string[]): Promise<string | null> {
    return invoke<string>("generate_mcp_config", {
      writeColumns: writeColumnIds ?? null,
    });
  }

  // Reporter host operations
  async listReporters(): Promise<ReporterConfig[]> {
    return invoke<ReporterConfig[]>("list_reporters");
  }

  async addReporter(config: ReporterConfig): Promise<ReporterConfig> {
    return invoke<ReporterConfig>("add_reporter", { config });
  }

  async updateReporter(config: ReporterConfig): Promise<ReporterConfig> {
    return invoke<ReporterConfig>("update_reporter", { config });
  }

  async removeReporter(reporterId: string): Promise<void> {
    return invoke("remove_reporter", { reporterId });
  }

  async startReporter(reporterId: string): Promise<void> {
    return invoke("start_reporter", { reporterId });
  }

  async stopReporter(reporterId: string): Promise<void> {
    return invoke("stop_reporter", { reporterId });
  }

  async listRunningReporters(): Promise<string[]> {
    return invoke<string[]>("list_running_reporters");
  }

  // Activity operations
  async listActivity(
    deckId: string,
    cardId: string | null,
    limit: number,
  ): Promise<ActivityPage> {
    return invoke<ActivityPage>("list_activity", { deckId, cardId, limit });
  }

  async restoreChanges(
    changeIds: string[],
    confirmed?: ChangeValue,
  ): Promise<RestoreReport> {
    return invoke<RestoreReport>("restore_changes", { changeIds, confirmed });
  }

  async applyRestoreSteps(steps: RestoreStep[]): Promise<RestoreStepsResult> {
    return invoke<RestoreStepsResult>("apply_restore_steps", { steps });
  }
}
