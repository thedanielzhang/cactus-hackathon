"""Shared tool registry (WS-11 mocks-only).

Two surfaces live here:

1. `TOOL_METADATA` — a list of metadata entries describing every cloud
   tool (WS-11 direct-API + WS-12 LLM-reasoning). WS-13's tool-catalog
   REST surface reads this list. Shape matches `workstreams.md §WS-11 /
   §WS-13`:

       {
         "name":            str,           # canonical tool name
         "kind":            "cloud",       # WS-13 merged view distinguishes
                                           # cloud vs on-device tools
         "default_description": str,       # user-visible prompt fragment
         "args_schema":     dict,          # JSON-Schema-ish shape
       }

   NOTE (DEC-001): This `kind` field is the tool-catalog's "cloud" vs
   "local" flavor; it is the same semantic field the WS-00 event
   schemas renamed to `tool_kind` on `ToolStagedPayload` to avoid
   shadowing the envelope-level discriminator. On the registry (which
   is *not* a payload), the PRD-native name `kind` is retained because
   there is no envelope discriminator in scope here.

2. `HANDLERS` + `register_handler(name, handler)` — a module-level dict
   of handler callables keyed by tool name. WS-12 calls
   `register_handler("debug_oncall_issue", debug_oncall_issue_handler)`
   from its own module at import / app-wire time; WS-11's direct-API
   tool handlers will `register_handler(...)` themselves in the Phase
   1.2 impl pass. Until then, `HANDLERS` is empty and the shared router
   falls back to the canned stub payload.

Handler signature (locked for Phase 1.2):

    async def handler(
        tool_name: str,
        call_id: str,
        user_id: str,
        args: dict[str, Any],
        conversation_context: dict[str, Any] | None,
    ) -> ToolResultPayload: ...
"""

from __future__ import annotations

from typing import Any, Awaitable, Callable

# --------------------------------------------------------------------
# Tool metadata (WS-13 reads this)
# --------------------------------------------------------------------

# Direct-API tools owned by WS-11 (R-10 direct half).
# LLM-reasoning tools owned by WS-12 are NOT listed here; WS-12 appends
# its own entries (currently just `debug_oncall_issue`) to
# `TOOL_METADATA` when its module loads. The split avoids WS-11
# having to name WS-12's tool before WS-12 ships.
TOOL_METADATA: list[dict[str, Any]] = [
    {
        "name": "log_purchase_to_sheet",
        "kind": "cloud",
        "default_description": (
            "Append a purchase row (item, quantity, unit price) to the "
            "team's shared Google Sheet."
        ),
        "args_schema": {
            "type": "object",
            "properties": {
                "item": {"type": "string", "minLength": 1},
                "qty": {"type": "number", "exclusiveMinimum": 0},
                "unit_price": {"type": "number", "exclusiveMinimum": 0},
            },
            "required": ["item", "qty", "unit_price"],
            "additionalProperties": False,
        },
    },
    {
        "name": "add_to_google_tasks",
        "kind": "cloud",
        "default_description": (
            "Add a task to the caller's Google Tasks default list."
        ),
        "args_schema": {
            "type": "object",
            "properties": {
                "title": {"type": "string", "minLength": 1},
                "notes": {"type": "string"},
            },
            "required": ["title"],
            "additionalProperties": False,
        },
    },
    {
        "name": "create_google_calendar_event",
        "kind": "cloud",
        "default_description": (
            "Create an event on the caller's primary Google Calendar."
        ),
        "args_schema": {
            "type": "object",
            "properties": {
                "title": {"type": "string", "minLength": 1},
                "start": {"type": "string", "description": "RFC-3339 timestamp"},
                "end": {"type": "string", "description": "RFC-3339 timestamp"},
                "attendees": {
                    "type": "array",
                    "items": {"type": "string", "format": "email"},
                },
            },
            "required": ["title", "start", "end"],
            "additionalProperties": False,
        },
    },
]


# --------------------------------------------------------------------
# Handler registration (WS-12 + Phase-1.2 WS-11 tools call into this)
# --------------------------------------------------------------------

# Type alias kept loose on purpose: `ToolResultPayload` is imported
# lazily inside the router to avoid a hard import cycle during test
# collection, and the handler-signature test suite lives in WS-12 and
# the Phase-1.2 WS-11 unit tests. For the mocks-only pass, the only
# interaction with `HANDLERS` is the router's `.get(tool_name)` lookup.
ToolHandler = Callable[..., Awaitable[Any]]

HANDLERS: dict[str, ToolHandler] = {}


def register_handler(name: str, handler: ToolHandler) -> None:
    """Register a handler for the named tool.

    Raises ValueError if a handler is already registered under the same
    name — silent overwrite would mask ordering bugs when two modules
    think they own the same tool. Tests that need to re-register can
    `HANDLERS.pop(name, None)` before calling.
    """
    if name in HANDLERS:
        raise ValueError(
            f"handler for tool {name!r} is already registered"
        )
    HANDLERS[name] = handler


def get_handler(name: str) -> ToolHandler | None:
    """Return the handler for `name`, or None if none is registered.

    The shared router (`cloud_server.tools.direct.stub.register`) calls
    this on every invoke and falls back to the canned stub payload when
    the result is None.
    """
    return HANDLERS.get(name)


def known_tool(name: str) -> bool:
    """True iff `name` appears in `TOOL_METADATA`.

    The router uses this to distinguish "tool exists but has no handler
    yet (return stub)" from "tool name is not in the registry at all
    (return 404)". During Phase 1.2 the metadata list is expected to
    stay in lockstep with handler registration; the split only matters
    during the mocks-only overlap window.
    """
    return any(entry["name"] == name for entry in TOOL_METADATA)
