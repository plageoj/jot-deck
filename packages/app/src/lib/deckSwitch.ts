/** The user's choice of another deck. A later choice takes its place. */
export interface DeckChoice {
  isLast(): boolean;
  /** Leave the deck on screen. False if that failed, so that the deck has to
   * stay, or if this is not the last choice any more. */
  mayOpen(): Promise<boolean>;
}

/** Opens a deck. One that has to do something slow first asks `mayOpen` again
 * right before it shows the deck. */
export type OpenDeck = (mayOpen: () => Promise<boolean>) => Promise<unknown>;

/**
 * Lets the user switch decks only after what is being edited has been saved.
 * Choices made while that takes long share the one attempt.
 */
export class DeckSwitch {
  private last: object | null = null;
  private leaving: Promise<boolean> | null = null;

  /** `leaveDeck` saves what is being edited and closes what belongs to the deck
   * on screen. It tells whether that succeeded. */
  constructor(private readonly leaveDeck: () => Promise<boolean>) {}

  choose(): DeckChoice {
    const choice: DeckChoice = {
      isLast: () => this.last === choice,
      mayOpen: async () => {
        if (!choice.isLast()) return false;
        this.leaving ??= this.leaveDeck()
          .catch(() => false)
          .finally(() => (this.leaving = null));
        return (await this.leaving) && choice.isLast();
      },
    };
    this.last = choice;
    return choice;
  }
}
