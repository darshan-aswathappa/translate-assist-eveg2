// First-run onboarding overlay: three slides shown once on the phone before
// the wearer's first conversation — what the app does, that it needs the two
// API keys, and how the glasses touchpad gestures work. Rendered as a
// full-screen layer over the tab shell (same Even Hub tokens); dismissing it is
// the caller's cue to persist the onboarded flag and route to Settings.

import { icon, type IconName } from "./icons";

export interface OnboardingDeps {
  /** Called once, when the user finishes or skips the slides. */
  onDone(): void;
}

interface Slide {
  icon: IconName;
  title: string;
  html: string;
}

function gesture(badge: string, text: string): string {
  return `<div class="eh-gesture"><span class="eh-badge">${badge}</span><span>${text}</span></div>`;
}

const SLIDES: readonly Slide[] = [
  {
    icon: "translate",
    title: "Live translation on your glasses",
    html: `<div class="eh-onboard-text">Face your conversation partner and let them speak.
      Their words appear as live captions on the HUD; when they finish, you get an
      English translation plus three suggested replies.</div>`,
  },
  {
    icon: "key",
    title: "Add your API keys first",
    html: `<div class="eh-onboard-text">Translate Assist runs on your own keys — a
      <b>Deepgram</b> key for transcription and an <b>Anthropic</b> key for translation
      and replies. Add both under <b>Settings → API keys</b>; they stay on this phone.</div>`,
  },
  {
    icon: "microphone",
    title: "Control it from the glasses",
    html: `<div class="eh-gestures">
      ${gesture("TAP", "End the turn — everything heard so far is translated as one statement. Tap again to resume listening.")}
      ${gesture("SWIPE", "Swipe up / down on the touchpad to flip between the translation and the suggested replies.")}
      ${gesture("2× TAP", "Double-tap to exit Translate Assist.")}
    </div>`,
  },
];

export function mountOnboarding(host: HTMLElement, deps: OnboardingDeps): void {
  const overlay = document.createElement("div");
  overlay.className = "eh-onboard";
  host.appendChild(overlay);

  let index = 0;
  let done = false;

  function finish(): void {
    if (done) return; // guard double-taps on the final button
    done = true;
    overlay.remove();
    deps.onDone();
  }

  function render(): void {
    const slide = SLIDES[index];
    const last = index === SLIDES.length - 1;
    const dots = SLIDES.map(
      (_, i) => `<span${i === index ? ' class="active"' : ""}></span>`,
    ).join("");
    overlay.innerHTML = `
      <div class="eh-onboard-body">
        <div class="eh-onboard-icon">${icon(slide.icon, 32)}</div>
        <div class="eh-onboard-title">${slide.title}</div>
        ${slide.html}
      </div>
      <div class="eh-onboard-dots">${dots}</div>
      <div class="eh-onboard-actions">
        ${last ? "" : '<button class="eh-btn ghost" data-action="skip">Skip</button>'}
        <button class="eh-btn accent" data-action="next">${last ? "Get started" : "Next"}</button>
      </div>`;

    overlay.querySelector('[data-action="skip"]')?.addEventListener("click", finish);
    overlay.querySelector('[data-action="next"]')?.addEventListener("click", () => {
      if (index === SLIDES.length - 1) finish();
      else {
        index += 1;
        render();
      }
    });
  }

  render();
}
