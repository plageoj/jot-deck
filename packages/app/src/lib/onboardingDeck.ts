import type { DeckSeed } from "#lib/db/index.ts";
import { describeBinding } from "./keybindings";

const key = (sequence: string) => `\`${describeBinding({ sequence })}\``;

/** The deck a new user starts with, naming the keys of this platform. */
export const onboardingDeck = (): DeckSeed => ({
  name: "Getting Started",
  columns: [
    {
      name: "Welcome",
      cards: [
        "**Welcome to Jot Deck!**\n\nA keyboard-centric note-taking app with a TweetDeck-style column layout.\n\nPress `?` to see all keybindings.",
        "Each deck holds multiple columns, and each column holds cards.\n\nYou're looking at the **Getting Started** deck right now.",
      ],
    },
    {
      name: "Navigation",
      cards: [
        `\`h\` / \`l\` — Move between columns\n\`j\` / \`k\` — Move between cards\n\`i\` or \`Enter\` — Edit a card\n${key("Ctrl+Enter")} — Save & exit edit\n\`Esc\` — Discard & exit edit`,
        "`o` — New card below\n`O` — New card above\n`c` — New column\n`dd` — Delete card/column",
        `${key("Ctrl+P")} — Switch deck\n${key("Ctrl+Shift+P")} — Command palette\n\`g n\` — Switch column\n\`/\` — Filter by tag`,
      ],
    },
    {
      name: "Tips",
      cards: [
        "Use #tags in your cards to organize and filter notes.\n\nTry typing #example in a card!",
        `While editing, just type like a normal text editor.\n\n${key("Ctrl+Enter")} saves and \`Esc\` discards — then navigate cards with \`j\` / \`k\`.\n\nPrefer Vim? Enable **Vim mode** in Settings.`,
        "Cards render **Markdown** by default: **bold**, *italic*, `code`, and [links](https://example.com).\n\nPrefer plain text? Turn off \"Render Markdown\" in Settings.",
        "`f` / `+` — Increase card score\n`F` / `-` — Decrease card score\n\nUse **scores** to highlight important cards.",
      ],
    },
  ],
});
