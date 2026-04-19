"""Cloud-side tool-management profile page (DEC-053).

Serves a single HTML page at `GET /profile` (and `GET /profile/{user_id}`)
themed to match the iPhone app's dark-green / sand palette. Lets a
human flip per-user tool enable/disable from a desktop browser; writes
go through the existing `PUT /users/{user_id}/tool-config` endpoint that
the iOS Tools screen also targets.

The iOS app reads `GET /users/{user_id}/tool-config` on call-mount, so
flips made in the browser take effect on the next call (no app restart).
"""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.responses import HTMLResponse


_PAGE = """<!doctype html>
<html lang=\"en\">
<head>
  <meta charset=\"utf-8\">
  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">
  <title>Cactus Profile — Manage Tools</title>
  <style>
    :root {
      --ink: #11251d;
      --panel: #1f4032;
      --panel-2: #1b3a2f;
      --accent: #2f6b4f;
      --accent-2: #3e6d3d;
      --sand: #f4ead6;
      --sand-2: #c9d7b8;
      --warn: #f0a07a;
      --danger: #c64a3d;
      --border: rgba(244, 234, 214, 0.18);
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; }
    body {
      background: radial-gradient(circle at 18% 0%, #1b3a2f 0%, #11251d 60%);
      color: var(--sand);
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", system-ui, sans-serif;
      min-height: 100vh;
      padding: 40px 20px 80px;
    }
    .wrap { max-width: 720px; margin: 0 auto; }
    header {
      display: flex; flex-direction: column; gap: 8px; margin-bottom: 28px;
    }
    .eyebrow {
      color: var(--sand-2); font-size: 12px; font-weight: 800; letter-spacing: 1.6px;
    }
    h1 { margin: 0; font-size: 32px; font-weight: 800; letter-spacing: -0.2px; }
    .subtitle { color: var(--sand-2); font-size: 14px; line-height: 1.5; }
    .user-row {
      display: flex; gap: 8px; flex-wrap: wrap; margin: 16px 0 8px;
    }
    .user-pill {
      background: var(--panel); border: 1px solid var(--border);
      color: var(--sand); padding: 8px 14px; border-radius: 999px;
      font-weight: 700; font-size: 13px; cursor: pointer;
      transition: background 0.15s;
    }
    .user-pill:hover { background: var(--accent-2); }
    .user-pill.active { background: var(--accent); border-color: transparent; }
    .status {
      color: var(--sand-2); font-size: 12px; font-style: italic; min-height: 18px;
    }
    .tools { display: flex; flex-direction: column; gap: 12px; margin-top: 20px; }
    .tool {
      display: flex; align-items: flex-start; gap: 16px;
      background: var(--panel); border-radius: 18px; padding: 18px 20px;
      border: 1px solid var(--border);
    }
    .tool-meta { flex: 1; min-width: 0; }
    .tool-name {
      font-size: 16px; font-weight: 700; color: var(--sand);
      font-family: "SF Mono", ui-monospace, "Menlo", monospace;
    }
    .tool-desc { color: var(--sand-2); font-size: 13px; line-height: 1.5; margin-top: 4px; }
    .tool-kind {
      display: inline-block; margin-top: 8px;
      font-size: 10px; font-weight: 800; letter-spacing: 1.4px;
      color: var(--sand-2); text-transform: uppercase;
    }
    .toggle {
      position: relative; width: 50px; height: 30px; flex-shrink: 0;
      background: #3a4a40; border-radius: 999px;
      cursor: pointer; transition: background 0.18s;
    }
    .toggle::after {
      content: ""; position: absolute; top: 3px; left: 3px;
      width: 24px; height: 24px; border-radius: 50%;
      background: var(--sand-2); transition: transform 0.18s, background 0.18s;
    }
    .toggle.on { background: var(--accent); }
    .toggle.on::after { transform: translateX(20px); background: var(--sand); }
    .toggle.pending { opacity: 0.55; cursor: wait; }
    .empty {
      color: var(--sand-2); font-style: italic; padding: 30px 0; text-align: center;
    }
    .hint {
      margin-top: 32px; padding: 14px 18px; border-radius: 14px;
      background: rgba(31, 64, 50, 0.45); color: var(--sand-2);
      font-size: 12px; line-height: 1.6;
      border: 1px dashed var(--border);
    }
    code {
      background: rgba(244, 234, 214, 0.12); padding: 2px 6px; border-radius: 4px;
      font-family: "SF Mono", ui-monospace, "Menlo", monospace; font-size: 12px;
    }
  </style>
</head>
<body>
  <div class=\"wrap\">
    <header>
      <span class=\"eyebrow\">CACTUS — TOOL CONFIG</span>
      <h1 id=\"hello\">Manage tools</h1>
      <p class=\"subtitle\">
        Toggle which tools the on-device assistant may invoke during this user's calls.
        Flips take effect on the next call (the iPhone re-reads this list on call-mount).
      </p>
      <div class=\"user-row\" id=\"userRow\"></div>
      <div class=\"status\" id=\"status\"></div>
    </header>

    <div class=\"tools\" id=\"tools\"></div>

    <div class=\"hint\">
      Local-only tools (calendar, reminders, todo, inventory) execute on the iPhone.
      Cloud tools execute on the server. Both kinds respect this enable/disable list.
    </div>
  </div>

  <script>
    // Tool metadata mirror — keep in lockstep with
    // src/agent/toolSchemas.ts on the iPhone side. Only the descriptions
    // matter here; the toggle state comes from the server.
    const TOOL_META = {
      create_calendar_event: {
        kind: "local",
        description:
          "Add an event to the device's calendar. Triggered when the speaker commits to a meeting, lunch, appointment, or call at a specific time.",
      },
      take_note: {
        kind: "local",
        description:
          "Capture a todo-style note into iOS Reminders. Triggered for 'remind me to', 'don't let me forget', 'todo' phrases.",
      },
      update_local_todo: {
        kind: "local",
        description: "Add / mark items on the device's local todo list (an internal mock store).",
      },
      check_local_inventory: {
        kind: "local",
        description: "Look up whether an item is in stock on the device's local inventory.",
      },
      create_google_calendar_event: { kind: "cloud", description: "Cloud-side calendar bridge (legacy mock)." },
      add_to_google_tasks: { kind: "cloud", description: "Cloud-side todo bridge (legacy mock)." },
      log_purchase_to_sheet: { kind: "cloud", description: "Cloud-side spreadsheet log (legacy mock)." },
      debug_oncall_issue: { kind: "cloud", description: "Cloud-side oncall lookup (legacy mock)." },
    };

    let activeUser = null;
    const pending = new Set();

    const $ = (id) => document.getElementById(id);

    function setStatus(msg, isError) {
      const el = $("status");
      el.textContent = msg || "";
      el.style.color = isError ? "var(--warn)" : "var(--sand-2)";
    }

    async function loadUsers() {
      try {
        const res = await fetch("/users");
        if (!res.ok) throw new Error("HTTP " + res.status);
        const users = await res.json();
        const row = $("userRow");
        row.innerHTML = "";
        for (const u of users) {
          const pill = document.createElement("button");
          pill.className = "user-pill";
          pill.dataset.id = u.id;
          pill.textContent = u.display_name;
          pill.onclick = () => selectUser(u.id, u.display_name);
          row.appendChild(pill);
        }
        // Pick the URL-pinned user, or the first one.
        const pinned = location.pathname.match(/^\\/profile\\/([^/]+)/);
        const initial = pinned ? decodeURIComponent(pinned[1]) : (users[0] && users[0].id);
        if (initial) {
          const match = users.find((x) => x.id === initial) || users[0];
          if (match) selectUser(match.id, match.display_name);
        }
      } catch (e) {
        setStatus("Could not load users: " + e.message, true);
      }
    }

    async function selectUser(userId, displayName) {
      activeUser = userId;
      $("hello").textContent = "Manage tools — " + displayName;
      for (const pill of document.querySelectorAll(".user-pill")) {
        pill.classList.toggle("active", pill.dataset.id === userId);
      }
      history.replaceState(null, "", "/profile/" + encodeURIComponent(userId));
      setStatus("Loading tools…");
      try {
        const res = await fetch("/users/" + encodeURIComponent(userId) + "/tool-config");
        if (!res.ok) throw new Error("HTTP " + res.status);
        const rows = await res.json();
        renderTools(rows);
        setStatus("");
      } catch (e) {
        setStatus("Could not load tool config: " + e.message, true);
      }
    }

    function renderTools(serverRows) {
      const byName = new Map(serverRows.map((r) => [r.tool_name, r]));
      // Add any locally-known tool that the server doesn't return yet so
      // the user can opt them in. Server PUT will create the row.
      for (const name of Object.keys(TOOL_META)) {
        if (!byName.has(name)) {
          byName.set(name, {
            user_id: activeUser,
            tool_name: name,
            enabled: true,
            trigger_override: null,
          });
        }
      }
      const rows = Array.from(byName.values()).sort((a, b) => {
        const ka = (TOOL_META[a.tool_name] || {}).kind || "cloud";
        const kb = (TOOL_META[b.tool_name] || {}).kind || "cloud";
        if (ka !== kb) return ka === "local" ? -1 : 1;
        return a.tool_name.localeCompare(b.tool_name);
      });
      const container = $("tools");
      container.innerHTML = "";
      if (rows.length === 0) {
        container.innerHTML = '<div class="empty">No tools configured for this user.</div>';
        return;
      }
      for (const row of rows) {
        const meta = TOOL_META[row.tool_name] || { kind: "cloud", description: "(no description)" };
        const card = document.createElement("div");
        card.className = "tool";
        card.innerHTML =
          '<div class="tool-meta">' +
            '<div class="tool-name"></div>' +
            '<div class="tool-desc"></div>' +
            '<div class="tool-kind"></div>' +
          '</div>' +
          '<div class="toggle"></div>';
        card.querySelector(".tool-name").textContent = row.tool_name;
        card.querySelector(".tool-desc").textContent = meta.description;
        card.querySelector(".tool-kind").textContent = meta.kind;
        const toggle = card.querySelector(".toggle");
        if (row.enabled) toggle.classList.add("on");
        toggle.onclick = () => flipTool(row.tool_name, !toggle.classList.contains("on"), toggle);
        container.appendChild(card);
      }
    }

    async function flipTool(toolName, nextEnabled, toggleEl) {
      if (pending.has(toolName)) return;
      pending.add(toolName);
      toggleEl.classList.add("pending");
      // Optimistic update.
      toggleEl.classList.toggle("on", nextEnabled);
      try {
        const res = await fetch(
          "/users/" + encodeURIComponent(activeUser) + "/tool-config",
          {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              tool_name: toolName,
              enabled: nextEnabled,
              trigger_override: null,
            }),
          },
        );
        if (!res.ok) throw new Error("HTTP " + res.status);
        setStatus("Saved " + toolName + " → " + (nextEnabled ? "enabled" : "disabled") + ".");
        setTimeout(() => setStatus(""), 1800);
      } catch (e) {
        // Revert on error.
        toggleEl.classList.toggle("on", !nextEnabled);
        setStatus("Save failed for " + toolName + ": " + e.message, true);
      } finally {
        pending.delete(toolName);
        toggleEl.classList.remove("pending");
      }
    }

    loadUsers();
  </script>
</body>
</html>
"""


def register_router(app: FastAPI) -> None:
    """Mount `GET /profile` and `GET /profile/{user_id}` on `app`."""

    @app.get("/profile", response_class=HTMLResponse)
    def profile_root() -> HTMLResponse:
        return HTMLResponse(_PAGE)

    @app.get("/profile/{user_id}", response_class=HTMLResponse)
    def profile_for_user(user_id: str) -> HTMLResponse:
        # The page reads the user_id off the URL itself — the server
        # response is the same static page.
        del user_id
        return HTMLResponse(_PAGE)


__all__ = ["register_router"]
