// Canned conversation for VITE_DEV_MODE=true — iterate on the HUD and phone UI
// without glasses, mic, or API keys.
//
// The timings below are rough approximations of the real pipeline (listen →
// transcribe → think), so animation work in the HUD happens at believable
// pacing instead of everything slamming in at once.

import type { Suggestion } from "./conversation/thread";
import type { PhoneUi } from "./phone/ui";

// Short Japanese yes/no answers — typical of the food-ordering /
// small-talk exchanges this app gets used for, and CJK text is the best
// stress test for the HUD's word-breaking and font fallbacks.
const SUGGESTIONS: Suggestion[] = [
  // The one-liner: minimal, just a translation with a literal gloss.
  { native: "はい、少しだけ。", roman: "Hai, sukoshi dake.", gloss: "Yes, just a little." },
  {
    // Long + apologetic — the widest line in the set; good for checking
    // whether the HUD card grows gracefully or clips text at the edge.
    native: "すみません、あまり得意ではありません。",
    roman: "Sumimasen, amari tokui dewa arimasen.",
    gloss: "Sorry, I'm not very good at it.",
  },
  // Short negative reply — checks that terse answers don't look lost in a
  // big empty card.
  { native: "いいえ、話せません。", roman: "Iie, hanasemasen.", gloss: "No, I can't speak it." },
];

export function runDevFixtures(deps: {
  // Callbacks instead of importing the live view directly — keeps this module
  // a dumb puppet, and main.ts decides what actually gets wired up.
  setResult: (translation: string, suggestions: Suggestion[]) => void;
  showStatus: (label: string) => void;
  ui: PhoneUi;
}): void {
  // Pretend the user already picked Japanese; hardcoded because the point is
  // the transcript/HUD flow, not the picker.
  deps.ui.live.setLanguage("ja");
  // Staggered statuses mimic the real state machine's cadence (~1s listen,
  // ~1s transcribe, then results). setTimeout, not awaits, so this stays
  // fire-and-forget in main.ts.
  // TODO: make the delays configurable via query param when tuning animations.
  deps.showStatus("LISTENING");
  setTimeout(() => deps.showStatus("TRANSCRIBING"), 1200);
  setTimeout(() => deps.showStatus("THINKING"), 2200);
  // English translation + the canned replies land last, exactly like the real
  // respond() payload would. If the HUD looks wrong here it's a UI bug, not
  // a fixtures bug — that's the point of keeping the shapes identical.
  setTimeout(() => deps.setResult("Do you speak English?", SUGGESTIONS), 3400);
}
