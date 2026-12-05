// Translate Assist — app entry / orchestration.
//
// Pipeline (streaming, the default): glasses mic → energy-VAD speech gate →
// Deepgram live WebSocket (interim captions on the HUD as the partner speaks)
// → finalized segments buffered into the current turn. Turns are ring-
// controlled: a single tap ends the turn — the whole buffer goes to edge fn
// `respond` as ONE utterance (Claude translation first, then 3 suggested
// replies as a follow-up) → HUD — and a second tap resumes listening for the
// next dialog. Nothing is translated until the wearer taps, so however
// Deepgram fragments the speech, a turn is always the complete statement.
// If the WebSocket can't connect or keeps dropping, the app falls back to the
// batch path: VAD utterance segmentation → WAV → edge fn `transcribe`
// (Deepgram pre-recorded REST) → the same turn buffer.
//
// The speaker's language locks after the first non-English detection (for the
// UI badge and Claude's source-language hint); the transcription model itself
// stays multilingual for the languages nova-3 covers so code-switching keeps
// working, and only pins a monolingual model for languages outside that set —
// see modelLanguageFor. Swipe cycles translation pages + replies, tap ends the
// turn / resumes listening, double-tap exits.
// The phone shows Live/Sessions/Settings.

// The bridge is the glasses' message bus — no bridge, no app. We wait for it
// before touching anything else because every render/input call needs it.
import { waitForEvenAppBridge } from "@evenrealities/even_hub_sdk";
import {
  DEV_MODE,
  FUNCTIONS_BASE,
  RESPOND_TIMEOUT_MS,
  TRANSCRIBE_TIMEOUT_MS,
} from "./config";
import { createApiClient, ApiError } from "./api/client";
import {
  connectDeepgramLive,
  modelLanguageFor,
  type DeepgramLive,
  type LiveSegment,
} from "./api/deepgramLive";
import { startCapture, type AudioCapture } from "./audio/capture";
import {
  createSpeechGate,
  createUtteranceSegmenter,
  type SpeechGate,
  type UtteranceSegmenter,
} from "./audio/vad";
import { pcmToWav } from "./audio/wav";
import {
  initialConversation,
  recentContext,
  withDetectedLanguage,
  withThread,
  withTurn,
  type Conversation,
  type Suggestion,
} from "./conversation/thread";
import { createTurnBuffer } from "./conversation/turnBuffer";
import { clampIndex, hudText, paneCount } from "./glasses/layout";
import { actionForEvent } from "./glasses/input";
import { createPage, initRender, updateHud } from "./glasses/render";
import { createKeyStore, type UserKeys } from "./phone/keys";
import { mountOnboarding } from "./phone/onboarding";
import { mountPhoneUi, type PhoneUi } from "./phone/ui";
import { runDevFixtures } from "./devFixtures";

// How long after the end-turn tap to give Deepgram's Finalize response before
// the buffered turn is translated (the tail of speech is still in flight).
const TURN_FINALIZE_GRACE_MS = 800;
// Streaming failures before giving up and switching to the batch path.
const MAX_WS_FAILURES = 3;

// Top-level await is fine here (this is an ES module entry, not a library).
// On a desktop browser with no glasses attached this resolves to a stub and
// dev fixtures take over — handy for tweaking layout without wearing the G1.
const bridge = await waitForEvenAppBridge();
initRender(bridge);

// One client for both edge functions. Retries=2 saved my bacon on flaky
// cafe wifi — Deepgram especially hates half-second dropouts.
const api = createApiClient({
  baseUrl: FUNCTIONS_BASE,
  timeoutMs: RESPOND_TIMEOUT_MS,
  transcribeTimeoutMs: TRANSCRIBE_TIMEOUT_MS,
  retries: 2,
});
// User keys + settings live in the glasses' localStorage (survives app restarts).
const keyStore = createKeyStore(bridge);

// ─── State ───────────────────────────────────────────────────────────────────

// ── all the mutable app state lives in this section ──
// Yes it's a pile of module-level lets. For an app this size I'd rather have
// this than a state machine library; every variable is documented below.
let conversation: Conversation = initialConversation();
// Empty until the user saves keys on the phone or we load them at boot.
let keys: UserKeys = { deepgramKey: "", anthropicKey: "" };
// Domain terms (names, places, jargon) from Settings; biases both transcription
// paths. Applied at connect time, so an in-session edit takes effect on the next
// streaming reconnect (or immediately on the batch path).
let keyterms: string[] = [];
// Ring-controlled turn cycle: listening (mic on, segments buffer) → tap →
// translating (mic off, buffer sent as one turn) → hold (result on HUD) →
// tap → listening.
let phase: "listening" | "translating" | "hold" = "listening";
let pipelineStarted = false;
// Starts optimistic: try live streaming, demote to batch only if the WS keeps
// dying on us. Users never see this var, they just notice captions lag more.
let mode: "streaming" | "batch" = "streaming";

// Current HUD result (last turn + which pane is showing).
let shownTranslation = "";
let shownSuggestions: readonly Suggestion[] = [];
let shownIndex = 0;

// Audio + ASR handles. All nullable because they're created lazily once the
// pipeline starts (and torn down on exit).
let capture: AudioCapture | null = null;
let segmenter: UtteranceSegmenter | null = null; // batch mode only
let gate: SpeechGate | null = null;               // streaming mode only
let live: DeepgramLive | null = null;             // the Deepgram WS
let wsFailures = 0; // consecutive drops; resets on any successful segment

// Batch mode: utterances are transcribed strictly in order.
let transcribing: Promise<void> = Promise.resolve();
// Translations run on their own queue, decoupled from transcription, so the
// HUD can show the next caption while Claude works on the previous segment.
let translating: Promise<void> = Promise.resolve();
// Monotonic turn counter — guards late suggestion responses from overwriting
// a newer turn on the HUD.
let turnSeq = 0;

// Everything transcribed since the last end-turn tap; flushed as one turn.
// The heart of the "turn" concept: everything between two taps.
const turnBuffer = createTurnBuffer();

// ─── Rendering ───────────────────────────────────────────────────────────────

/**
 * Shorthand for the HUD status line (one short word, G1 display only has 4
 * lines — keep it short). Also mirrors to the phone's Live tab.
 */
function showStatus(label: string): void {
  updateHud(hudText({ kind: "status", label }));
  ui.live.setStatus(label);
}

/**
 * Live caption while the partner is still talking. Interims come in fast;
 * the render layer throttles, don't worry about it here.
 */
function showCaption(text: string): void {
  updateHud(hudText({ kind: "caption", text }));
  ui.live.setCaption(text);
}

/** Re-render the current turn result (translation page + suggestion pages). */
function showResult(): void {
  ui.live.setCaption(null);
  updateHud(
    hudText({
      kind: "result",
      translation: shownTranslation,
      suggestions: shownSuggestions,
      index: shownIndex,
      // In hold the mic is off — surface that on the HUD, not just the phone.
      banner: phase === "hold" ? "⏸ PAUSED · TAP TO RESUME" : undefined,
    }),
  );
}

// ─── Phone UI ────────────────────────────────────────────────────────────────

// Phone-side UI. The mount happens once; we keep the handle around to poke
// at the Live tab from the pipeline callbacks below.
const ui: PhoneUi = mountPhoneUi(document.getElementById("app") as HTMLElement, {
  keyStore,
  api,
  // NOTE: getters not values — the UI always reads the *current* thread id.
  getActiveThreadId: () => conversation.threadId,
  onKeysSaved: (saved) => {
    keys = saved;
    // Load keyterms before any first pipeline start so the initial connection
    // already carries them.
    void (async () => {
      keyterms = await keyStore.getKeyterms();
      if (!pipelineStarted) void startPipeline();
    })();
  },
  onNewSession: async () => {
    const { id } = await api.createThread();
    conversation = withThread(initialConversation(), id);
    shownTranslation = "";
    shownSuggestions = [];
    shownIndex = 0;
    turnSeq++;
    turnBuffer.clear();
    phase = "listening";
    ui.live.reset();
    ui.live.setLanguage(null);
    if (pipelineStarted) showStatus("LISTENING");
  },
});

// ─── Errors ──────────────────────────────────────────────────────────────────

// The glasses HUD only fits a short label; the detailed cause goes to the phone
// Live view (console.error is invisible on-device).
/**
 * Turn whatever JS threw into something a human can read. Console.error is
 * useless on the glasses (nobody sees it), so the string goes to the phone.
 */
function describeError(err: unknown): string {
  if (err instanceof ApiError) return `${err.status} · ${err.message}`;
  if (err instanceof DOMException && err.name === "AbortError") return "Request timed out";
  if (err instanceof Error) return err.message; // e.g. "Failed to fetch" (network/CORS)
  return String(err);
}

/**
 * Non-fatal pipeline error: keep listening! Losing one segment is bad,
 * killing the whole mic over a hiccup is worse. 401 gets its own hint
 * because expired/mistyped keys are the #1 support email.
 */
function showPipelineError(err: unknown, label = "ERROR — STILL LISTENING"): void {
  console.error("pipeline error:", err);
  if (err instanceof ApiError && err.status === 401) label = "CHECK API KEYS ON PHONE";
  showStatus(label);
  ui.live.setError(describeError(err));
}

// ─── Turn control ────────────────────────────────────────────────────────────

/**
 * Feed one finalized Deepgram segment into the turn buffer.
 * This is the single funnel both transcription paths go through — keeps the
 * language-lock and turn logic in one place.
 */
function handleSegment(seg: LiveSegment): void {
  if (!conversation.threadId) return;

  // Before the language locks, English is assumed to be the wearer's own
  // voice bleeding into the mic — ignore it rather than locking onto it.
  if (!conversation.lockedLanguage && seg.language === "en") {
    if (phase === "listening") {
      ui.live.setCaption(null);
      if (shownTranslation) showResult();
      else showStatus("LISTENING");
    }
    return;
  }
  conversation = withDetectedLanguage(conversation, seg.language);
  ui.live.setLanguage(conversation.lockedLanguage);

  // While the partner speaks the buffer just grows on the caption; translation
  // waits for the end-turn tap.
  turnBuffer.append(seg);
  if (phase === "listening") showCaption(turnBuffer.text());
}

// Tap while listening: the capture callback stops feeding the mic (it checks
// the phase), the in-flight tail is pulled out of the transcriber, then the
// whole buffer is translated as one turn.
/**
 * The tap handler while listening. Doesn't translate inline — it flips the
 * phase first so any audio still arriving gets dropped, then hands off.
 */
function endTurn(): void {
  phase = "translating";
  showStatus("TRANSLATING");
  if (mode === "streaming") {
    live?.finalize();
    setTimeout(finishTurn, TURN_FINALIZE_GRACE_MS);
  } else {
    // flush() hands any pending utterance to the transcription queue
    // synchronously, so chaining after it runs once that text is buffered.
    segmenter?.flush();
    transcribing = transcribing.then(finishTurn);
  }
}

/** Called after the finalize grace period (streaming) or once the batch
 * queue drains. Either sends the turn or quietly goes back to listening. */
function finishTurn(): void {
  if (phase !== "translating") return; // session reset while waiting
  if (turnBuffer.isEmpty()) {
    resumeListening(); // tapped with nothing heard — just keep listening
    return;
  }
  const seg: LiveSegment = { text: turnBuffer.text(), language: turnBuffer.language() };
  translating = translating.then(() => translateSegment(seg));
}

/**
 * Mic back on. The previous translation stays on the HUD — people often
 * want to keep reading it while the next sentence comes in.
 */
function resumeListening(): void {
  phase = "listening";
  if (shownTranslation) {
    // Keep the last translation on the HUD so the wearer can still read it
    // aloud; only the status line reflects the resumed mic.
    showResult();
    ui.live.setStatus("LISTENING");
  } else {
    showStatus("LISTENING");
  }
}

/**
 * Send one turn to `respond` (Claude translation) and park the result on the
 * HUD. Runs on the translating queue so segments can't interleave.
 */
async function translateSegment(seg: LiveSegment): Promise<void> {
  if (!conversation.threadId) return;
  const seq = ++turnSeq;
  const language = conversation.lockedLanguage ?? seg.language;
  try {
    ui.live.setError(null);
    const context = recentContext(conversation, 10);
    const r = await api.respond({
      anthropicKey: keys.anthropicKey,
      threadId: conversation.threadId,
      text: seg.text,
      language,
      context,
      mode: "translate",
    });
    // Context for later segments needs this original even before suggestions
    // arrive; the suggestions call only decorates the turn.
    conversation = withTurn(conversation, {
      original: seg.text,
      translation: r.translation_en,
      suggestions: [],
    });
    turnBuffer.clear();
    // seq guard: if a newer turn started while Claude was thinking, this
    // response is stale — record it for context but don't touch the HUD.
    if (seq === turnSeq) {
      shownTranslation = r.translation_en;
      shownSuggestions = [];
      shownIndex = 0;
      phase = "hold";
      showResult();
      ui.live.setStatus("TAP TO RESUME");
    }
    void fetchSuggestions(seq, seg.text, r.translation_en, language, context, r.utterance_id);
  } catch (err) {
    // The buffer is kept so a resume + re-tap retries the same turn.
    if (seq === turnSeq) {
      phase = "hold";
      showPipelineError(err, "ERROR — TAP TO RETRY");
    }
  }
}

// Suggestions are fetched after the translation is already on the HUD, and
// never block the next segment's translation.
/**
 * Second `respond` call (mode: "suggest") fired after the translation is
 * already displayed. Deliberately fire-and-forget — suggestions are a nice-
 * to-have and must never delay the next turn.
 */
async function fetchSuggestions(
  seq: number,
  original: string,
  translation: string,
  language: string,
  context: readonly string[],
  utteranceId: string | null | undefined,
): Promise<void> {
  let suggestions: Suggestion[] = [];
  try {
    const r = await api.respond({
      anthropicKey: keys.anthropicKey,
      threadId: conversation.threadId ?? "",
      text: original,
      language,
      context,
      mode: "suggest",
      utteranceId: utteranceId ?? undefined,
    });
    suggestions = r.suggestions;
  } catch (err) {
    console.error("suggestions failed:", err);
  }
  ui.live.addTurn({ original, translation, suggestions });
  if (seq === turnSeq && suggestions.length > 0) {
    shownSuggestions = suggestions;
    shownIndex = clampIndex(shownIndex, paneCount(shownTranslation, suggestions));
    showResult();
  }
}

// ─── Batch (fallback) transcription path ─────────────────────────────────────

/**
 * Batch path: one utterance of PCM → WAV → Deepgram pre-recorded REST.
 * Called strictly serially off the transcribing queue.
 */
async function transcribeUtterance(pcm: Uint8Array): Promise<void> {
  if (!conversation.threadId) return;
  try {
    ui.live.setError(null);
    if (phase === "listening") showStatus("TRANSCRIBING");
    const wav = pcmToWav(pcm);
    const t = await api.transcribe(wav, {
      deepgramKey: keys.deepgramKey,
      language: modelLanguageFor(conversation.lockedLanguage),
      keyterms,
    });
    if (!t.text) {
      if (phase === "listening") showStatus("LISTENING");
      return;
    }
    handleSegment({ text: t.text, language: t.language });
    if (phase === "listening") showStatus("LISTENING");
  } catch (err) {
    showPipelineError(err);
  }
}

/** Queue an utterance behind any in-flight transcription (order matters —
 * jumbled segments make the turn buffer read like a ransom note). */
function onUtterance(pcm: Uint8Array): void {
  transcribing = transcribing.then(() => transcribeUtterance(pcm));
}

/**
 * Demote from streaming to batch. One-way door: once we're in batch we stay
 * there for the session (retrying a flaky WS every utterance felt worse).
 */
function switchToBatch(): void {
  if (mode === "batch") return;
  console.warn("streaming unavailable — falling back to batch transcription");
  mode = "batch";
  gate = null;
  live?.close();
  live = null;
  segmenter = createUtteranceSegmenter({ onUtterance });
  if (pipelineStarted && phase === "listening") showStatus("LISTENING");
}

// ─── Streaming transcription path ────────────────────────────────────────────

/**
 * Open the Deepgram live WS + spin up the speech gate on top of it.
 * The gate is what stops us from paying for silence — audio only goes over
 * the wire while someone is actually talking.
 */
async function startStreaming(): Promise<void> {
  const connection = await connectDeepgramLive({
    apiKey: keys.deepgramKey,
    language: modelLanguageFor(conversation.lockedLanguage),
    keyterms,
    onInterim: (text) => {
      // The assembler's interim covers the current utterance only — prefix
      // what's already buffered so the whole turn stays visible.
      if (phase === "listening") showCaption(`${turnBuffer.text()} ${text}`.trim());
    },
    onSegment: (seg) => {
      wsFailures = 0;
      handleSegment(seg);
    },
    onClose: () => {
      live = null;
      handleStreamingDrop();
    },
  });
  live = connection;
  if (!gate) {
    gate = createSpeechGate({
      onAudio: (frame) => live?.sendPcm(frame),
      onGateClose: () => {
        // Flush anything Deepgram is still buffering into the turn buffer so
        // the tail isn't stuck when the end-turn tap comes later.
        live?.finalize();
      },
    });
  }
}

/**
 * WS dropped (server timeout, elevator, bad wifi). Backoff grows with each
 * failure — 1s, 2s, 3s — and after MAX_WS_FAILURES we bail to batch mode.
 */
function handleStreamingDrop(): void {
  if (teardownDone || !pipelineStarted || mode !== "streaming") return;
  wsFailures++;
  if (wsFailures >= MAX_WS_FAILURES) {
    switchToBatch();
    return;
  }
  setTimeout(() => {
    if (teardownDone || mode !== "streaming" || live) return;
    startStreaming().catch(() => handleStreamingDrop());
  }, 1_000 * wsFailures);
}

// ─── Pipeline ────────────────────────────────────────────────────────────────

/**
 * Boot the whole thing: thread → transcription path → mic capture.
 * Idempotent-ish via pipelineStarted so a double onKeysSaved can't start two
 * mics (that was a fun bug — audio frames doubled up and everything echoed).
 */
async function startPipeline(): Promise<void> {
  if (pipelineStarted) return;
  pipelineStarted = true;
  try {
    if (!conversation.threadId) {
      const { id } = await api.createThread();
      conversation = withThread(conversation, id);
    }
    try {
      await startStreaming();
      mode = "streaming";
    } catch (err) {
      console.warn("live transcription connect failed:", err);
      mode = "batch";
      segmenter = createUtteranceSegmenter({ onUtterance });
    }
// The capture callback is phase-aware: no point feeding the transcriber
// while we're translating or holding.
    capture = await startCapture(bridge, (frame) => {
      if (phase !== "listening") return;
      if (mode === "streaming") gate?.push(frame);
      else segmenter?.push(frame);
    });
    showStatus("LISTENING");
  } catch (err) {
    console.error("pipeline start failed:", err);
    pipelineStarted = false;
    showStatus("ERROR — CHECK PHONE");
  }
}

// ─── Glasses input ───────────────────────────────────────────────────────────

/**
 * Stop mic + close WS. Guarded by teardownDone because the SDK can deliver
 * both a normal and an abnormal exit event for the same gesture.
 */
let teardownDone = false;
function teardown(): void {
  if (teardownDone) return;
  teardownDone = true;
  void capture?.stop();
  live?.close();
  live = null;
}

// The one event subscription to rule them all: audio frames, taps, swipes.
const unsubscribe = bridge.onEvenHubEvent((event) => {
  // Audio frames first — they are by far the most frequent event.
  capture?.handleEvent(event);

  switch (actionForEvent(event)) {
    case "prev":
    case "next": {
      // Swipes page through translation + reply panes. Small screens means
      // one pane at a time; swipe is the pager.
      const panes = paneCount(shownTranslation, shownSuggestions);
      if (!shownTranslation || panes <= 1) break;
      const delta = actionForEvent(event) === "next" ? 1 : -1;
      shownIndex = clampIndex(shownIndex + delta, panes);
      showResult();
      break;
    }
    case "end-turn":
      // Taps are ignored while a turn is being translated.
      if (phase === "listening" && pipelineStarted) endTurn();
      else if (phase === "hold") resumeListening();
      break;
    case "exit-dialog":
      // Don't tear down yet — the user can cancel the system dialog. Cleanup
      // happens on SYSTEM_EXIT / ABNORMAL_EXIT.
      void bridge.shutDownPageContainer(1);
      break;
    case "cleanup":
      teardown();
      unsubscribe();
      break;
  }
});

// Belt and braces for browser dev — on-device exit comes via SDK events.
if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", teardown);
}

// ─── Boot ────────────────────────────────────────────────────────────────────

// Zero = success, anything else means the glasses refused to create our page
// (rare, usually means a firmware mismatch — check the EvenHub SDK version).
const created = await createPage(hudText({ kind: "status", label: "STARTING" }));
console.log("Page created:", created === 0 ? "success" : `failed(${created})`);

// ── boot sequence ──
// Fast path: keys already saved on the phone → straight into listening.
// Otherwise punt the user to Settings; onboarding overlay sits on top.
if (DEV_MODE) {
  runDevFixtures({
    setResult: (translation, suggestions) => {
      shownTranslation = translation;
      shownSuggestions = suggestions;
      shownIndex = 0;
      showResult();
      ui.live.addTurn({ original: "(dev fixture)", translation, suggestions });
    },
    showStatus,
    ui,
  });
} else {
  // Promise.all not for speed, just because they're independent reads.
  let onboarded: boolean;
  [keys, keyterms, onboarded] = await Promise.all([
    keyStore.getKeys(),
    keyStore.getKeyterms(),
    keyStore.getOnboarded(),
  ]);
  if (keys.deepgramKey && keys.anthropicKey) {
    void startPipeline();
  } else {
    showStatus("SET API KEYS ON PHONE");
    ui.showTab("settings");
  }
  // First launch: walk through keys + glasses gestures before anything else.
  // The tab shell is already mounted underneath, so dismissing the overlay
  // lands on Settings (keys missing) or Live (keys already saved).
  if (!onboarded) {
    mountOnboarding(document.body, {
      onDone: () => void keyStore.setOnboarded(),
    });
  }
}
