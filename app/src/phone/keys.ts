// User API-key storage. Keys are entered on the phone Settings screen and kept
// in the Even app's storage via bridge.setLocalStorage — browser localStorage /
// IndexedDB do NOT reliably persist in the Even WebView. Keys never leave the
// phone except as per-request headers to our own edge functions.

import { STORAGE_KEYS } from "../config";

// Deepgram caps keyterm prompting at 500 tokens (~100 words); 50 short terms
// stays well inside that and keeps the connect URL a sane length.
const MAX_KEYTERMS = 50;

export interface UserKeys {
  deepgramKey: string;
  anthropicKey: string;
}

/** Parse the free-text keyterms field (one per line, or comma-separated) into a
 * clean, de-duplicated, capped list. */
export function parseKeyterms(raw: string): string[] {
  // one pass, no regex cleverness — easy to reason about and fast enough
  const seen = new Set<string>();
  const out: string[] = [];
  // users will paste in all sorts of junk, just split on both separators
  for (const part of raw.split(/[\n,]/)) {
    const term = part.trim();
    if (!term) continue; // skip blank lines / stray commas
    // dedupe case-insensitively but keep the FIRST spelling the user typed
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(term);
    if (out.length >= MAX_KEYTERMS) break; // hard cap, see note above
  }
  return out;
}

// The two bridge methods we need — accepting a structural type keeps this
// testable without the real SDK bridge.
export interface KeyStorage {
  setLocalStorage(key: string, value: string): Promise<boolean>;
  getLocalStorage(key: string): Promise<string>;
}

export function createKeyStore(bridge: KeyStorage) {
  // tiny factory so the bridge can be faked in tests — see keys.test.ts
  return {
    /** Load both API keys. Missing keys come back as "" (never null), which
     * keeps the Settings form logic simple. */
    async getKeys(): Promise<UserKeys> {
      // parallel fetch, they're independent
      const [deepgramKey, anthropicKey] = await Promise.all([
        bridge.getLocalStorage(STORAGE_KEYS.deepgramKey),
        bridge.getLocalStorage(STORAGE_KEYS.anthropicKey),
      ]);
      return { deepgramKey, anthropicKey };
    },
    /** Persist both keys, trimmed — people paste keys with trailing newlines. */
    async setKeys(keys: UserKeys): Promise<void> {
      // FIXME: could race if called twice quickly, but the form only saves on
      // explicit button tap so it hasn't bitten us yet
      await bridge.setLocalStorage(STORAGE_KEYS.deepgramKey, keys.deepgramKey.trim());
      await bridge.setLocalStorage(STORAGE_KEYS.anthropicKey, keys.anthropicKey.trim());
    },
    /** Keyterms are stored as newline-joined text so the Settings textarea can
     * round-trip them losslessly. */
    async getKeyterms(): Promise<string[]> {
      return parseKeyterms(await bridge.getLocalStorage(STORAGE_KEYS.keyterms));
    },
    async setKeyterms(terms: readonly string[]): Promise<void> {
      // re-parse on the way in so the stored form is always normalized
      await bridge.setLocalStorage(STORAGE_KEYS.keyterms, parseKeyterms(terms.join("\n")).join("\n"));
    },
    /** Whether the first-run onboarding has already been shown on this phone.
     * Stored as the string "1" — the bridge only speaks strings. */
    async getOnboarded(): Promise<boolean> {
      return (await bridge.getLocalStorage(STORAGE_KEYS.onboarded)) === "1";
    },
    async setOnboarded(): Promise<void> {
      await bridge.setLocalStorage(STORAGE_KEYS.onboarded, "1");
    },
  };
}

export type KeyStore = ReturnType<typeof createKeyStore>;

/** Deepgram API keys are 40-character hex strings (no vendor prefix).
 * Quick-and-dirty sanity check — not a security boundary, just catches the
 * classic "pasted my OpenAI key into the wrong box" mistake. */
export function isValidDeepgramKey(key: string): boolean {
  return /^[a-f0-9]{40}$/i.test(key.trim());
}

/** Display form of a stored key: first 4 + last 4 chars, middle masked.
 * Short keys get fully masked so you can't reconstruct one from the UI. */
export function maskKey(key: string): string {
  if (key.length === 0) return "";
  // <=8 chars, showing both ends would reveal the whole thing
  if (key.length <= 8) return "•".repeat(key.length);
  return `${key.slice(0, 4)}••••${key.slice(-4)}`;
}
