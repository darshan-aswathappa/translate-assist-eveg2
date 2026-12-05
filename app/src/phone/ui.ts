// Phone companion shell, styled after the Even Hub G2 design system: a light
// gray canvas, a screen header with the Translate Assist mark, and a top
// SegmentedTabs bar (Live / Sessions / Settings) — no bottom nav. No
// framework — the views are small enough for direct DOM code. Public
// interface is unchanged from the previous shell so main.ts keeps working.
//
// Tab state lives entirely in CSS classes (.active) rather than re-rendering.
// Three views, no transitions worth mentioning — re-rendering would buy
// nothing except flicker.

import { mountLive, type LiveView } from "./live";
import { mountSessions, type SessionsDeps } from "./sessions";
import { mountSettings, type SettingsDeps } from "./settings";
import { icon, type IconName } from "./icons";
import { CSS } from "./styles";

export type TabName = "live" | "sessions" | "settings";
// Exactly three tabs is a promise, not an accident — any more and they'd
// overflow on a small phone and the sticky bar stops being a clean segmented
// control. New views should be pushed as rows inside a tab, not new tabs.

export interface PhoneUi {
  // live is exposed directly (the mic/HUD wiring in main.ts needs it);
  // the other two views are only reachable through the tab bar, so they
  // stay private to this module.
  live: LiveView;
  showTab(tab: TabName): void;
  refreshSessions(): void;
}

const TAB_LABEL: Record<TabName, string> = {
  live: "Live",
  sessions: "Sessions",
  settings: "Settings",
};

// Label/icon split into two maps rather than one object per tab — keeps the
// markup template dead simple and both lists line up for easy diffing.
const TAB_ICON: Record<TabName, IconName> = {
  live: "house",
  sessions: "grid",
  settings: "gear",
};

export function mountPhoneUi(
  root: HTMLElement,
  deps: SettingsDeps & SessionsDeps,
): PhoneUi {
  // Inject the design system once, here. Views assume the classes exist.
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.appendChild(style);

  // Live is the default tab — that's the whole point of the app, so we
  // never land the user on a settings screen first.
  const tabMarkup = (Object.keys(TAB_LABEL) as TabName[])
    .map(
      (tab) =>
        `<button class="eh-tab${tab === "live" ? " active" : ""}" data-tab="${tab}" role="tab" aria-selected="${tab === "live"}">${icon(TAB_ICON[tab], 18)}<span>${TAB_LABEL[tab]}</span></button>`,
    )
    .join("");

  root.innerHTML = `
    <div class="eh-shell">
      <!-- spacer balances the brand glyph so the title stays optically
           centered even though the glyph is wider than the spacer -->
      <div class="eh-header">
        <span class="eh-brand">${icon("translate", 24)}</span>
        <div class="eh-nav-title">Translate Assist</div>
        <span class="eh-header-spacer"></span>
      </div>
      <div class="eh-tabs" role="tablist">${tabMarkup}</div>
      <div class="eh-content">
        <div class="eh-view active" data-view="live"></div>
        <div class="eh-view" data-view="sessions"></div>
        <div class="eh-view" data-view="settings"></div>
      </div>
    </div>`;

  const view = (name: TabName): HTMLElement =>
    // Tiny helper so callers don't repeat the attribute-selector string;
    // a typo there would just return null and blow up at first paint anyway.
    root.querySelector(`[data-view="${name}"]`) as HTMLElement;

  // Plain class toggling rather than state + re-render. It's O(tabs), which
  // is to say O(3) — a state machine here would be ceremony, not clarity.
  function showTab(tab: TabName): void {
    for (const el of root.querySelectorAll<HTMLElement>(".eh-tab")) {
      const active = el.dataset.tab === tab;
      el.classList.toggle("active", active);
      el.setAttribute("aria-selected", String(active));
    }
    for (const el of root.querySelectorAll<HTMLElement>(".eh-view")) {
      el.classList.toggle("active", el.dataset.view === tab);
    }
    if (tab === "sessions") sessions.refresh();
    // Sessions data may be stale if it changed while another tab was showing,
    // so only that view refreshes on entry. Live keeps its own state.
    // Scroll the freshly-shown view back to the top.
    const content = root.querySelector(".eh-content") as HTMLElement;
    content.scrollTop = 0;
  }

  for (const el of root.querySelectorAll<HTMLElement>(".eh-tab")) {
    // Click only — no keyboard nav shim; the buttons are natively focusable
    // and Enter/Space already fire click, which is enough here.
    el.addEventListener("click", () => showTab(el.dataset.tab as TabName));
  }

  // Mount order doesn't matter (each view owns its own subtree), but live
  // first keeps the PhoneUi shape obvious when reading top to bottom.
  const live = mountLive(view("live"));
  const sessions = mountSessions(view("sessions"), deps);
  mountSettings(view("settings"), deps);

  // refreshSessions is a thin wrapper so main.ts can poll for transcript
  // updates without reaching into the internals of this module.
  return { live, showTab, refreshSessions: () => sessions.refresh() };
}
