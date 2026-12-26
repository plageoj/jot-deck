/**
 * Whether the app runs on macOS, where Cmd takes the role Ctrl has elsewhere.
 * `navigator.platform` is what CodeMirror checks too, so the editor and the
 * board always agree. Read on every call so tests can switch platforms.
 */
export function isMac(platform: string = globalThis.navigator?.platform ?? ""): boolean {
  return /^Mac/i.test(platform);
}
