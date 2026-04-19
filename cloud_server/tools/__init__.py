"""Cloud-server tool plumbing (WS-11 + WS-12 + WS-13).

WS-11 owns the shared router `POST /tools/{tool_name}/invoke` and the
direct-API tool handlers (Sheets, Tasks, Calendar). WS-12 registers its
LLM-reasoning handler (`debug_oncall_issue`) via `registry.register_handler`.
WS-13 reads `registry.TOOL_METADATA` for the tool-catalog REST surface.

Mocks-only phase: the router returns a canned `ToolResultPayload` stub for
every tool name; real Google API calls and real OAuth are deferred to
Phase 1.2. See `worklog/WS-11/SUMMARY.md` for the full deferred list.
"""
