"""WS-13 pure tool-catalog merge function.

Subject under test for U1-U6 in test-plan-design-ws-13.md. Holds NO
FastAPI surface, NO SQLite imports, NO HTTP — just the deterministic
join logic between the static tool registry and the per-user
`user_tool_configs` overlay.

Inputs:
  - `registry_rows`: list of dicts with keys
        {name, kind, default_description, args_schema}
    sourced from `cloud_server.tools.registry.TOOL_METADATA` (cloud
    tools, WS-11 + WS-12) plus the WS-10 local-tools mirror (when it
    lands). For the mocks-only / Phase 1.2 hand-off, the canonical
    six-tool default lives in `merged_view._DEFAULT_TOOLS`.

  - `config_rows`: list of dicts with keys
        {tool_name, enabled, trigger_override}
    sourced from `SELECT tool_name, enabled, trigger_override FROM
    user_tool_configs WHERE user_id = ?`. Empty list => default
    behaviour (everything enabled, default descriptions).

Output:
  - `list[dict]` matching the WS-13 wire shape
        {name, kind, description, args_schema, enabled}
    one entry per registry row, in the order the registry rows arrive.

Semantics (from test-plan-design-ws-13.md §Unit tests):
  - `description` = `trigger_override` when set on the matching
    config row; otherwise `default_description` from the registry row.
  - `enabled` = `bool(config_row["enabled"])` when a config row
    matches; otherwise `True`.
  - Disabled tools are NOT filtered out — the catalog returns them
    with `enabled=False`. WS-06's prompt builder does the actual
    filtering downstream (R-11 "enable/disable" semantic is a flag,
    not a list filter).
  - Config rows referencing tool names that have no registry entry
    are silently dropped (defensive — WS-10/11/12 may remove a tool
    leaving orphan config rows; we don't crash, we don't synthesise
    a stub).

DEC-001 reminder:
  This function emits the catalog-level `kind` field
  (`"local"` | `"cloud"`). DEC-001's `tool_kind` rename applies only
  to the event-payload `ToolStagedPayload` — the catalog response
  shape pre-dates DEC-001 and stays as `kind` per workstreams.md
  §WS-13.
"""

from __future__ import annotations

from typing import Any, Iterable

# --------------------------------------------------------------------
# Pinned wire-shape keys
# --------------------------------------------------------------------
#
# Exposed for test introspection — U1 asserts the entry key set is
# exactly this. If a new field lands, tests + consumers update in
# lockstep.
ENTRY_KEYS: frozenset[str] = frozenset(
    {"name", "kind", "description", "args_schema", "enabled"}
)


def merge_tools(
    registry_rows: Iterable[dict[str, Any]],
    config_rows: Iterable[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Join `registry_rows` against `config_rows` by tool name.

    Order of returned entries matches the iteration order of
    `registry_rows` (canonical / stable for golden-fixture tests).

    Resilient to:
      - Config rows for unknown tool names → dropped (U5).
      - Missing `trigger_override` (None or empty string) → falls
        through to `default_description` (U3).
      - Multiple config rows for the same tool name → last write
        wins (defensive; not exercised by current tests but cheaper
        than raising).
      - Registry rows missing `default_description` or `args_schema`
        → `description` becomes "" and `args_schema` becomes {} so
        the wire shape stays valid even on a partially-landed
        WS-10/11/12 registry. Logged at WARN (stdlib `logging`) so
        upstream knows.

    Does NOT mutate inputs.
    """
    config_by_name: dict[str, dict[str, Any]] = {}
    for row in config_rows:
        if not isinstance(row, dict):
            continue
        name = row.get("tool_name")
        if not isinstance(name, str) or not name:
            continue
        config_by_name[name] = row  # last-write-wins on duplicates

    merged: list[dict[str, Any]] = []
    for reg in registry_rows:
        if not isinstance(reg, dict):
            continue
        name = reg.get("name")
        if not isinstance(name, str) or not name:
            # A registry row missing its name is unusable; skip without
            # raising so WS-10/11/12 partial landings don't take us down.
            import logging

            logging.getLogger(__name__).warning(
                "WS-13 catalog: registry row missing 'name' — skipping: %r",
                reg,
            )
            continue

        cfg = config_by_name.get(name)
        default_description = reg.get("default_description")
        if not isinstance(default_description, str):
            import logging

            logging.getLogger(__name__).warning(
                "WS-13 catalog: registry row %r missing 'default_description'",
                name,
            )
            default_description = ""

        # description = override if non-null/non-empty, else default.
        description = default_description
        if cfg is not None:
            override = cfg.get("trigger_override")
            if isinstance(override, str) and override:
                description = override

        # enabled = config flag if config row exists, else True.
        if cfg is not None and "enabled" in cfg:
            enabled = bool(cfg["enabled"])
        else:
            enabled = True

        kind = reg.get("kind")
        if kind not in ("local", "cloud"):
            # Same logic as missing default_description — log + skip
            # so a malformed registry row can't poison the response.
            import logging

            logging.getLogger(__name__).warning(
                "WS-13 catalog: registry row %r has invalid kind=%r — skipping",
                name,
                kind,
            )
            continue

        args_schema = reg.get("args_schema")
        if not isinstance(args_schema, dict):
            args_schema = {}

        merged.append(
            {
                "name": name,
                "kind": kind,
                "description": description,
                "args_schema": args_schema,
                "enabled": enabled,
            }
        )

    return merged


__all__ = ["ENTRY_KEYS", "merge_tools"]
