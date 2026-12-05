// Sessions view: browse saved conversation threads, read a full transcript,
// start a new session, or delete one. Styled as Even Hub cards / list rows with
// a back-chevron header on the transcript detail. All data is API/LLM-derived,
// so it is rendered with textContent only.

import type { ApiClient, ThreadSummary } from "../api/client";
import { icon } from "./icons";

export interface SessionsDeps {
  api: ApiClient;
  getActiveThreadId: () => string | null;
  onNewSession: () => Promise<void>;
}

export interface SessionsView {
  refresh: () => void;
}

/** Mount the sessions view. Owns the list <-> detail navigation internally —
 * the caller only needs `refresh()` after data-affecting actions elsewhere. */
export function mountSessions(root: HTMLElement, deps: SessionsDeps): SessionsView {
  // static scaffold: one clickable "new session" card, a status line, and
  // the two swappable containers (list / transcript detail)
  root.innerHTML = `
    <div class="eh-card flush">
      <div class="eh-row clickable" data-action="new">
        <span class="eh-row-icon">${icon("plus", 22)}</span>
        <div class="eh-row-main"><div class="eh-row-title">New session</div></div>
        <span class="eh-row-trail">${icon("caret-right", 16)}</span>
      </div>
    </div>
    <div class="eh-msg" data-msg></div>
    <div data-list></div>
    <div data-detail style="display:none"></div>`;

  const list = root.querySelector("[data-list]") as HTMLElement;
  const detail = root.querySelector("[data-detail]") as HTMLElement;
  const msg = root.querySelector("[data-msg]") as HTMLElement;
  const newBtn = root.querySelector('[data-action="new"]') as HTMLElement;

  newBtn.addEventListener("click", () => {
    void (async () => {
      // disable while in flight so we don't spin up two sessions on a
      // double-tap (the API isn't idempotent)
      (newBtn as HTMLElement).style.pointerEvents = "none";
      try {
        await deps.onNewSession();
        msg.classList.remove("err");
        msg.textContent = "New session started.";
        refresh();
      } catch (err) {
        // surface whatever the API said — the detail matters here
        msg.classList.add("err");
        msg.textContent = err instanceof Error ? err.message : "Could not start a new session";
      } finally {
        (newBtn as HTMLElement).style.pointerEvents = ""; // re-enable
      }
    })();
  });

  /** Swap from transcript detail back to the thread list. */
  function showList(): void {
    detail.style.display = "none";
    list.style.display = "";
  }

  /** Render the list of saved threads as Even Hub-style card rows. */
  function renderThreads(threads: ThreadSummary[]): void {
    list.innerHTML = "";
    if (threads.length === 0) {
      // friendly empty state instead of a blank panel
      const empty = document.createElement("div");
      empty.className = "eh-empty";
      empty.textContent = "No sessions yet.";
      list.appendChild(empty);
      return;
    }
    for (const t of threads) {
      const card = document.createElement("div");
      card.className = "eh-card flush";

      const row = document.createElement("div");
      row.className = "eh-row clickable";

      // the live session gets a mic icon so you can spot it fast
      const iconWrap = document.createElement("span");
      iconWrap.className = "eh-row-icon";
      iconWrap.innerHTML = icon(t.id === deps.getActiveThreadId() ? "microphone" : "list", 22);

      const main = document.createElement("div");
      main.className = "eh-row-main";
      const title = document.createElement("div");
      title.className = "eh-row-title";
      // empty titles happen when a session was created but never got a turn
      title.textContent = t.title ?? "(empty session)";
      const meta = document.createElement("div");
      meta.className = "eh-row-sub";
      // locale date is fine here — it's the user's own phone
      meta.textContent = `${t.locked_language ?? "?"} · ${new Date(t.created_at).toLocaleString()}`;
      main.append(title, meta);

      const trail = document.createElement("span");
      trail.className = "eh-row-trail";
      const del = document.createElement("button");
      del.className = "eh-btn ghost small icon";
      del.title = "Delete session";
      del.innerHTML = icon("trash", 18);
      del.addEventListener("click", (e) => {
        // stopPropagation or the row click (openDetail) fires too
        e.stopPropagation();
        // native confirm is fine for an indie app — TODO: nicer sheet later
        if (!confirm("Delete this session and its transcript?")) return;
        void deps.api.deleteThread(t.id).then(refresh);
      });
      const caret = document.createElement("span");
      caret.innerHTML = icon("caret-right", 16);
      trail.append(del, caret);

      row.append(iconWrap, main, trail);
      row.addEventListener("click", () => void openDetail(t.id));
      card.appendChild(row);
      list.appendChild(card);
    }
  }

  /** Fetch one thread and render its full transcript in the detail pane. */
  async function openDetail(id: string): Promise<void> {
    const t = await deps.api.getThread(id);
    detail.innerHTML = "";

    // back-chevron header, same pattern as Even Hub detail screens
    const back = document.createElement("div");
    back.className = "eh-row-back";
    const backBtn = document.createElement("button");
    backBtn.innerHTML = icon("caret-left", 20);
    const backLabel = document.createElement("span");
    backLabel.textContent = "Sessions";
    backLabel.style.font = "var(--text-tab)";
    backBtn.append(backLabel);
    backBtn.addEventListener("click", showList);
    back.appendChild(backBtn);
    detail.appendChild(back);

    const heading = document.createElement("div");
    heading.className = "eh-section-label";
    heading.style.marginTop = "0"; // hug the back row
    heading.textContent = t.title ?? "(empty session)";
    detail.appendChild(heading);

    if (t.utterances.length === 0) {
      const empty = document.createElement("div");
      empty.className = "eh-empty";
      empty.textContent = "No turns in this session yet.";
      detail.appendChild(empty);
    }

    // one card per turn, mirroring the live view's turn card layout so the
    // two screens feel like the same product
    for (const u of t.utterances) {
      const el = document.createElement("div");
      el.className = "eh-card";
      const orig = document.createElement("div");
      orig.className = "eh-turn-orig";
      orig.textContent = u.original_text;
      const trans = document.createElement("div");
      trans.className = "eh-turn-trans";
      trans.textContent = `"${u.translation_en}"`;
      const sug = document.createElement("div");
      sug.className = "eh-turn-sug";
      for (const s of u.suggestions) {
        const line = document.createElement("div");
        const mark = document.createElement("span");
        mark.className = "mark";
        mark.textContent = "↩"; // reply marker, matches live view
        const text = document.createElement("span");
        text.textContent = `${s.native}${s.gloss ? ` — ${s.gloss}` : ""}`;
        line.append(mark, text);
        sug.appendChild(line);
      }
      el.append(orig, trans, sug);
      detail.appendChild(el);
    }
    // flip to detail only after everything is rendered — avoids a flash of
    // half-built DOM
    list.style.display = "none";
    detail.style.display = "";
  }

  /** Reload the thread list from the API. Errors land in the msg line. */
  function refresh(): void {
    msg.classList.remove("err");
    msg.textContent = "";
    deps.api
      .listThreads()
      .then(({ threads }) => renderThreads(threads))
      .catch((err) => {
        msg.classList.add("err");
        msg.textContent = err instanceof Error ? err.message : "Could not load sessions";
      });
  }

  refresh(); // initial load
  return { refresh };
}
