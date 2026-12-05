// Tests for the phone-side key store. Everything runs against a fake bridge —
// no real Even SDK needed, which keeps this fast and hermetic.
import { describe, expect, it } from "vitest";
import { createKeyStore, isValidDeepgramKey, maskKey, parseKeyterms } from "./keys";

// Fake of the two bridge storage methods the store uses.
// A plain Map is enough — we only care that set/get round-trip.
function fakeBridge() {
  const data = new Map<string, string>();
  return {
    async setLocalStorage(key: string, value: string): Promise<boolean> {
      data.set(key, value);
      return true; // real bridge returns true on success
    },
    async getLocalStorage(key: string): Promise<string> {
      // match the real bridge: missing keys read as "", not undefined
      return data.get(key) ?? "";
    },
  };
}

describe("createKeyStore", () => {
  // the basics: whatever we save comes back exactly as stored
  it("round-trips both keys through bridge storage", async () => {
    const store = createKeyStore(fakeBridge());
    await store.setKeys({ deepgramKey: "dg_abc", anthropicKey: "sk-ant-xyz" });
    expect(await store.getKeys()).toEqual({ deepgramKey: "dg_abc", anthropicKey: "sk-ant-xyz" });
  });

  // fresh install state — don't crash, don't return nulls
  it("returns empty strings when nothing is stored", async () => {
    const store = createKeyStore(fakeBridge());
    expect(await store.getKeys()).toEqual({ deepgramKey: "", anthropicKey: "" });
  });

  // pasting keys out of terminals leaves whitespace everywhere
  it("trims pasted whitespace", async () => {
    const store = createKeyStore(fakeBridge());
    await store.setKeys({ deepgramKey: "  dg_abc\n", anthropicKey: " sk-ant-xyz " });
    expect(await store.getKeys()).toEqual({ deepgramKey: "dg_abc", anthropicKey: "sk-ant-xyz" });
  });

  // storage normalizes: extra spaces and dupes disappear before hitting disk
  it("round-trips keyterms, normalized", async () => {
    const store = createKeyStore(fakeBridge());
    await store.setKeyterms(["Nestor", " Shibuya ", "Nestor"]);
    expect(await store.getKeyterms()).toEqual(["Nestor", "Shibuya"]);
  });

  it("returns no keyterms when nothing is stored", async () => {
    const store = createKeyStore(fakeBridge());
    expect(await store.getKeyterms()).toEqual([]);
  });

  // onboarding flag only flips one way — no "un-onboard" path exists
  it("onboarded defaults to false and sticks once set", async () => {
    const store = createKeyStore(fakeBridge());
    expect(await store.getOnboarded()).toBe(false);
    await store.setOnboarded();
    expect(await store.getOnboarded()).toBe(true);
  });
});

describe("parseKeyterms", () => {
  // mixed separators in one paste — the common case from a notes app
  it("splits on newlines and commas, trimming empties", () => {
    expect(parseKeyterms("Nestor\nShibuya, HireFeed\n\n")).toEqual([
      "Nestor",
      "Shibuya",
      "HireFeed",
    ]);
  });

  it("de-duplicates case-insensitively, keeping first spelling", () => {
    expect(parseKeyterms("Tokyo\ntokyo\nTOKYO")).toEqual(["Tokyo"]);
  });

  // hard cap from Deepgram's keyterm limit
  it("caps the list at 50 terms", () => {
    const many = Array.from({ length: 60 }, (_, i) => `term${i}`).join("\n");
    expect(parseKeyterms(many)).toHaveLength(50);
  });

  it("is empty for blank input", () => {
    expect(parseKeyterms("   \n , \n")).toEqual([]);
  });
});

describe("isValidDeepgramKey", () => {
  // NOTE: "a".repeat(40) happens to be valid hex — handy for tests
  it("accepts a 40-char hex string, case-insensitively", () => {
    expect(isValidDeepgramKey("a".repeat(40))).toBe(true);
    expect(isValidDeepgramKey("0123456789ABCDEF0123456789abcdef01234567")).toBe(true);
  });

  it("trims surrounding whitespace before checking", () => {
    expect(isValidDeepgramKey(`  ${"f".repeat(40)}\n`)).toBe(true);
  });

  // the gsk_ case is real: I pasted a Groq key here once and got a very
  // confusing connect failure on the glasses. Catch it at input time.
  it("rejects wrong length, non-hex chars, and gsk_ (Groq) keys", () => {
    expect(isValidDeepgramKey("f".repeat(39))).toBe(false);
    expect(isValidDeepgramKey("f".repeat(41))).toBe(false);
    expect(isValidDeepgramKey(`${"g".repeat(40)}`)).toBe(false);
    expect(isValidDeepgramKey("gsk_0123456789abcdef0123456789abcdef")).toBe(false);
    expect(isValidDeepgramKey("")).toBe(false);
  });
});

describe("maskKey", () => {
  it("keeps a short prefix/suffix and masks the middle", () => {
    expect(maskKey("sk-ant-api03-abcdefgh12345678")).toBe("sk-a••••5678");
  });

  // short keys: showing both ends would leak the whole thing
  it("fully masks very short keys", () => {
    expect(maskKey("abcd")).toBe("••••");
  });

  it("is empty for empty input", () => {
    expect(maskKey("")).toBe("");
  });
});
