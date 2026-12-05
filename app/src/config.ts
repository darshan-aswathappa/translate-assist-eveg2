// Runtime configuration, sourced from Vite env vars (see .env.example).
// The Supabase URL + publishable key identify our backend project; the user's
// Deepgram / Anthropic API keys are NOT here — they are entered in the phone
// Settings screen and persisted via bridge.setLocalStorage. Learned that one
// the hard way: never ship your own API key in a client bundle.
//
// Everything here is a constant on purpose — no runtime settings object to
// thread through the app. If you need a new knob, add it here + .env.example
// and keep it dumb.

// `import.meta.env` is statically replaced by Vite at build time, so the
// ?? fallbacks mainly cover the "forgot to copy .env.example" case.
const env = import.meta.env;

// Dev mode (VITE_DEV_MODE=true): skip audio capture and drive the HUD + phone UI
// from canned fixtures, so layout can be iterated without glasses or a backend.
export const DEV_MODE = (env.VITE_DEV_MODE ?? "false") === "true";

// String compare, not truthiness, so an empty string doesn't accidentally
// read as "configured". Bit me once when the env var got quoted weirdly.
export const SUPABASE_URL = (env.VITE_SUPABASE_URL ?? "").replace(/\/$/, "");
export const SUPABASE_PUBLISHABLE_KEY = env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "";

// Edge functions live under /functions/v1 on the project URL. The trailing-
// slash strip above matters — a double slash gives a 404 that's really
// annoying to debug from the glasses.
export const FUNCTIONS_BASE = `${SUPABASE_URL}/functions/v1`;

// A transcription of one utterance is a single short request; translation can
// take a couple of seconds of Claude thinking time.
export const TRANSCRIBE_TIMEOUT_MS = 20_000;
// Claude can be slow on a long turn; 30s feels long on the HUD but cutting
// it shorter caused false "timeout" errors mid-translation. FIXME: maybe make
// this adaptive to turn length someday.
export const RESPOND_TIMEOUT_MS = 30_000;

// bridge.setLocalStorage keys for user-entered settings. Prefixed "ta." so
// we don't collide with anything the EvenHub SDK or other apps stash in there.
// Renaming any of these silently orphans the saved value — ask me how I know.
export const STORAGE_KEYS = {
  deepgramKey: "ta.deepgram_key",
  anthropicKey: "ta.anthropic_key",
  // Which conversation thread to resume on next launch.
  activeThreadId: "ta.active_thread",
  // Custom vocabulary that biases Deepgram (names, places, jargon).
  keyterms: "ta.keyterms",
  // Just a boolean flag: skip the onboarding overlay after first run.
  onboarded: "ta.onboarded",
} as const;
