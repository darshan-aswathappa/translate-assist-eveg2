// Settings view: enter + save the Deepgram and Anthropic API keys. Keys persist
// in the Even app's storage (bridge.setLocalStorage) and are shown masked once
// saved. No login — the keys are the only credentials this app has. Styled as
// an Even Hub card form with an accent save button.
//
// Why password inputs instead of type="text": the keys appear in the DOM as
// plain values either way, but password fields at least stop shoulder-surfing
// and iOS screenshots-from-switcher previews. Good enough for this app.

import { createApiClient } from "../api/client";
import { pcmToWav } from "../audio/wav";
import { FUNCTIONS_BASE } from "../config";
import { isValidDeepgramKey, maskKey, parseKeyterms, type KeyStore, type UserKeys } from "./keys";

export interface SettingsDeps {
  // keyStore abstracts the Even app's storage bridge so this view stays testable
  // without a real device. onKeysSaved lets the rest of the app react to new
  // keys (e.g. re-enable the live mic button).
  keyStore: KeyStore;
  onKeysSaved: (keys: UserKeys) => void;
}

export function mountSettings(root: HTMLElement, deps: SettingsDeps): void {
  // Hand-rolled template string + querySelector, same pattern as the other
  // views. Not worth a framework for one form with three fields.
  root.innerHTML = `
    <div class="eh-section-label" style="margin-top:0">API keys</div>
    <div class="eh-card">
      <div class="eh-field">
        <label class="eh-label">Deepgram API key — transcription</label>
        <input class="eh-input" type="password" data-key="deepgram" placeholder="Deepgram API key" autocomplete="off" />
        <div class="eh-hint" data-hint="deepgram"></div>
      </div>
      <div class="eh-field">
        <label class="eh-label">Anthropic API key — translation + replies</label>
        <input class="eh-input" type="password" data-key="anthropic" placeholder="sk-ant-…" autocomplete="off" />
        <div class="eh-hint" data-hint="anthropic"></div>
      </div>
      <div class="eh-field">
        <!-- keyterms is a textarea, not a comma list — proper names contain
             commas far more often than you'd think, newlines are unambiguous -->
        <label class="eh-label">Key terms — names, places, jargon (one per line)</label>
        <textarea class="eh-input" data-key="keyterms" rows="3" placeholder="e.g. Nestor&#10;Shibuya&#10;HireFeed" autocomplete="off"></textarea>
        <div class="eh-hint">Boosts recognition of these words across languages. Optional; up to 50.</div>
      </div>
      <button class="eh-btn accent" data-action="save" style="width:100%">Save keys</button>
      <div class="eh-msg" data-msg></div>
    </div>
    <div class="eh-hint" style="padding:0 4px">
      Keys are stored only on this phone via the Even app's secure storage and
      sent per-request to the Translate Assist backend. They never leave the
      device otherwise.
    </div>`;

  const deepgramInput = root.querySelector('[data-key="deepgram"]') as HTMLInputElement;
  const anthropicInput = root.querySelector('[data-key="anthropic"]') as HTMLInputElement;
  const keytermsInput = root.querySelector('[data-key="keyterms"]') as HTMLTextAreaElement;
  const deepgramHint = root.querySelector('[data-hint="deepgram"]') as HTMLElement;
  const anthropicHint = root.querySelector('[data-hint="anthropic"]') as HTMLElement;
  const saveBtn = root.querySelector('[data-action="save"]') as HTMLButtonElement;
  const msg = root.querySelector("[data-msg]") as HTMLElement;

  // Show the masked existing keys up front so users know what's saved without
  // being able to read the full key back out of the UI.
  function showSaved(keys: UserKeys): void {
    deepgramHint.textContent = keys.deepgramKey ? `Saved: ${maskKey(keys.deepgramKey)}` : "Not set";
    anthropicHint.textContent = keys.anthropicKey
      ? `Saved: ${maskKey(keys.anthropicKey)}`
      : "Not set";
  }

  void deps.keyStore.getKeys().then(showSaved);
  void deps.keyStore.getKeyterms().then((terms) => {
    keytermsInput.value = terms.join("\n");
  });

  saveBtn.addEventListener("click", () => {
    // Async IIFE because the listener can't be await-able; void'd so the
    // linter knows the floating promise is intentional.
    void (async () => {
      msg.classList.remove("err", "ok");
      // Keyterms need no verification and shouldn't depend on the keys being
      // valid, so persist them up front — edits always stick.
      await deps.keyStore.setKeyterms(parseKeyterms(keytermsInput.value));
      const existing = await deps.keyStore.getKeys();
      // Empty input = keep the currently saved key; typed input replaces it.
      const keys: UserKeys = {
        deepgramKey: deepgramInput.value.trim() || existing.deepgramKey,
        anthropicKey: anthropicInput.value.trim() || existing.anthropicKey,
      };
      if (!keys.deepgramKey || !keys.anthropicKey) {
        // Both keys are mandatory — transcription and translation are both
        // needed for a single exchange, so half a config is useless.
        msg.classList.add("err");
        msg.textContent = "Both keys are required.";
        return;
      }
      // Disable while verifying so double-taps don't fire two verification
      // rounds (each one burns a tiny bit of API quota).
      saveBtn.disabled = true;
      msg.textContent = "Verifying…";
      try {
        await verifyKeys(keys);
        await deps.keyStore.setKeys(keys);
        deepgramInput.value = "";
        anthropicInput.value = "";
        showSaved(keys);
        msg.classList.add("ok");
        msg.textContent = "Keys verified and saved.";
        deps.onKeysSaved(keys);
      } catch (err) {
        // Surface the provider's own message — "unauthenticated" tells the user
        // far more than a generic "something went wrong" ever would.
        msg.classList.add("err");
        msg.textContent = err instanceof Error ? err.message : "Verification failed";
      } finally {
        // Always re-enable, even on failure, so the user can retry after
        // fixing the key.
        saveBtn.disabled = false;
      }
    })();
  });
}

// Liveness checks: exercise both keys against their providers now, so a bad or
// unfunded key surfaces here instead of as a generic "ERROR" mid-conversation.
async function verifyKeys(keys: UserKeys): Promise<void> {
  // Cheap format checks first — no point burning a network round-trip on a
  // key that's obviously truncated or has a stray space from copy-paste.
  if (!isValidDeepgramKey(keys.deepgramKey)) {
    throw new Error("Deepgram keys are 40-character hex strings — double-check the Deepgram key.");
  }
  if (!keys.anthropicKey.startsWith("sk-ant-")) {
    throw new Error("Anthropic keys start with sk-ant- — double-check the Anthropic key.");
  }
  const api = createApiClient({ baseUrl: FUNCTIONS_BASE, timeoutMs: 15_000 });
  // 15s timeout: these calls can be slow on flaky mobile data, but we're
  // blocking the save button the whole time, so it can't be much longer.

  // Deepgram: ~200 ms of silence is enough to authenticate the key (an empty
  // transcript is expected). Catches 401 (bad key) / quota errors up front.
  const silence = pcmToWav(new Uint8Array(6_400));
  await api.transcribe(silence, { deepgramKey: keys.deepgramKey });

  // Anthropic: a one-word Japanese round-trip through the real respond path.
  // "こんにちは" doubles as a sanity check that the CJK prompt encoding
  // survives the whole pipeline, not just ASCII.
  const thread = await api.createThread();
  try {
    await api.respond({
      anthropicKey: keys.anthropicKey,
      threadId: thread.id,
      text: "こんにちは",
      language: "ja",
      context: [],
    });
  } finally {
    // Best-effort cleanup — don't fail verification just because the thread
    // couldn't be deleted; that would be a confusing error.
    await api.deleteThread(thread.id).catch(() => {});
  }
}
