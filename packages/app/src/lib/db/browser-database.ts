/** Where the saved database lives. Changing any of these orphans the data of
 * everyone who already uses the app. */
export const BROWSER_DATABASE = {
  vfs: "jot-deck",
  /** Directory in the origin private file system. */
  directory: ".jot-deck",
  file: "/jot-deck.db",
} as const;
