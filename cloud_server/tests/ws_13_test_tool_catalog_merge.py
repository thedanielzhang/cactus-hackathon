"""WS-13 unit tests U1-U6 — `merge_tools` pure function.

Spec: test-plan-design-ws-13.md §Unit tests.

These tests do NOT touch FastAPI, HTTP, or SQLite. They exercise the
deterministic merge logic on hand-built `registry_rows` + `config_rows`.
"""

from __future__ import annotations

import pytest

from cloud_server.tools.catalog import ENTRY_KEYS, merge_tools

# --------------------------------------------------------------------
# Canonical six-tool registry fixture (mirrors `_DEFAULT_TOOLS`).
#
# Hand-rolled here rather than imported from `merged_view._DEFAULT_TOOLS`
# so the unit tests stay independent of the endpoint module — if
# someone refactors the defaults' provenance, these tests still
# fully define the expected names + kinds in-file (U6 trip-wire).
# --------------------------------------------------------------------

CANONICAL_REGISTRY: list[dict[str, object]] = [
    {
        "name": "check_local_inventory",
        "kind": "local",
        "default_description": "Check inventory for an item.",
        "args_schema": {"type": "object"},
    },
    {
        "name": "update_local_todo",
        "kind": "local",
        "default_description": "Update a todo's status.",
        "args_schema": {"type": "object"},
    },
    {
        "name": "log_purchase_to_sheet",
        "kind": "cloud",
        "default_description": "Append a purchase row.",
        "args_schema": {"type": "object"},
    },
    {
        "name": "add_to_google_tasks",
        "kind": "cloud",
        "default_description": "Add a task.",
        "args_schema": {"type": "object"},
    },
    {
        "name": "create_google_calendar_event",
        "kind": "cloud",
        "default_description": "Create a calendar event.",
        "args_schema": {"type": "object"},
    },
    {
        "name": "debug_oncall_issue",
        "kind": "cloud",
        "default_description": "Run a multi-phase RCA.",
        "args_schema": {"type": "object"},
    },
]

CANONICAL_NAMES: set[str] = {row["name"] for row in CANONICAL_REGISTRY}


# --------------------------------------------------------------------
# U1 — Six-tool default merge (no config rows)
# --------------------------------------------------------------------


def test_u1_six_tool_default_merge_no_config_rows() -> None:
    result = merge_tools(CANONICAL_REGISTRY, [])

    assert len(result) == 6

    # Every entry has exactly the pinned key set.
    for entry in result:
        assert set(entry.keys()) == set(ENTRY_KEYS), entry
        assert entry["enabled"] is True

    # Description = default for every entry.
    for reg, entry in zip(CANONICAL_REGISTRY, result):
        assert entry["description"] == reg["default_description"]
        assert entry["name"] == reg["name"]
        assert entry["kind"] == reg["kind"]

    # Set of kind values is exactly {local, cloud}; counts 2 / 4.
    kinds = [entry["kind"] for entry in result]
    assert set(kinds) == {"local", "cloud"}
    assert kinds.count("local") == 2
    assert kinds.count("cloud") == 4


# --------------------------------------------------------------------
# U2 — `enabled=False` override applied
# --------------------------------------------------------------------


def test_u2_enabled_false_override_applied() -> None:
    config_rows = [
        {
            "user_id": "alice",
            "tool_name": "log_purchase_to_sheet",
            "enabled": False,
            "trigger_override": None,
        },
    ]
    result = merge_tools(CANONICAL_REGISTRY, config_rows)
    by_name = {entry["name"]: entry for entry in result}

    assert by_name["log_purchase_to_sheet"]["enabled"] is False
    for name, entry in by_name.items():
        if name != "log_purchase_to_sheet":
            assert entry["enabled"] is True, name

    # Disabled tool is NOT dropped from the list.
    assert len(result) == 6


# --------------------------------------------------------------------
# U3 — `trigger_override` precedence
# --------------------------------------------------------------------


def test_u3_trigger_override_precedence() -> None:
    config_rows = [
        {
            "user_id": "alice",
            "tool_name": "check_local_inventory",
            "enabled": True,
            "trigger_override": "Check the walk-in freezer for...",
        },
    ]
    result = merge_tools(CANONICAL_REGISTRY, config_rows)
    by_name = {entry["name"]: entry for entry in result}

    assert (
        by_name["check_local_inventory"]["description"]
        == "Check the walk-in freezer for..."
    )
    # No bleed onto siblings.
    for name, entry in by_name.items():
        if name == "check_local_inventory":
            continue
        # Each sibling's description equals the registry default.
        reg = next(r for r in CANONICAL_REGISTRY if r["name"] == name)
        assert entry["description"] == reg["default_description"], name


def test_u3_trigger_override_none_falls_through_to_default() -> None:
    config_rows = [
        {
            "user_id": "alice",
            "tool_name": "check_local_inventory",
            "enabled": True,
            "trigger_override": None,
        },
    ]
    result = merge_tools(CANONICAL_REGISTRY, config_rows)
    by_name = {entry["name"]: entry for entry in result}
    reg = next(
        r for r in CANONICAL_REGISTRY if r["name"] == "check_local_inventory"
    )
    assert (
        by_name["check_local_inventory"]["description"]
        == reg["default_description"]
    )


# --------------------------------------------------------------------
# U4 — Partial config rows (mixed enabled + override)
# --------------------------------------------------------------------


def test_u4_mixed_enabled_and_override_independent() -> None:
    config_rows = [
        {
            "tool_name": "log_purchase_to_sheet",
            "enabled": False,
            "trigger_override": None,
        },
        {
            "tool_name": "check_local_inventory",
            "enabled": True,
            "trigger_override": "custom freezer text",
        },
    ]
    result = merge_tools(CANONICAL_REGISTRY, config_rows)
    by_name = {entry["name"]: entry for entry in result}

    assert by_name["log_purchase_to_sheet"]["enabled"] is False
    log_purchase_reg = next(
        r for r in CANONICAL_REGISTRY if r["name"] == "log_purchase_to_sheet"
    )
    assert (
        by_name["log_purchase_to_sheet"]["description"]
        == log_purchase_reg["default_description"]
    )

    assert by_name["check_local_inventory"]["enabled"] is True
    assert (
        by_name["check_local_inventory"]["description"]
        == "custom freezer text"
    )

    # Untouched tools stay default + enabled.
    untouched = {
        "update_local_todo",
        "add_to_google_tasks",
        "create_google_calendar_event",
        "debug_oncall_issue",
    }
    for name in untouched:
        assert by_name[name]["enabled"] is True
        reg = next(r for r in CANONICAL_REGISTRY if r["name"] == name)
        assert by_name[name]["description"] == reg["default_description"]


# --------------------------------------------------------------------
# U5 — Registry-row missing for a config row (defensive)
# --------------------------------------------------------------------


def test_u5_orphan_config_row_silently_dropped() -> None:
    config_rows = [
        {
            "tool_name": "retired_tool",
            "enabled": True,
            "trigger_override": None,
        },
    ]
    result = merge_tools(CANONICAL_REGISTRY, config_rows)
    assert len(result) == len(CANONICAL_REGISTRY)
    assert all(entry["name"] != "retired_tool" for entry in result)


# --------------------------------------------------------------------
# U6 — Six tools are exactly the six named in R-11
# --------------------------------------------------------------------


def test_u6_canonical_six_names_pinned() -> None:
    """Regression trip-wire: rename or addition without test update breaks here."""
    expected = {
        "check_local_inventory",
        "update_local_todo",
        "log_purchase_to_sheet",
        "add_to_google_tasks",
        "create_google_calendar_event",
        "debug_oncall_issue",
    }
    assert CANONICAL_NAMES == expected

    result = merge_tools(CANONICAL_REGISTRY, [])
    assert {entry["name"] for entry in result} == expected


# --------------------------------------------------------------------
# Adversarial — defensive paths
# --------------------------------------------------------------------


def test_orphan_config_with_disabled_doesnt_crash() -> None:
    config_rows = [
        {"tool_name": "ghost", "enabled": False, "trigger_override": "x"}
    ]
    result = merge_tools(CANONICAL_REGISTRY, config_rows)
    assert len(result) == len(CANONICAL_REGISTRY)


def test_malformed_registry_row_skipped_not_raised() -> None:
    bad_registry = [
        {"name": "valid_tool", "kind": "local",
         "default_description": "ok", "args_schema": {}},
        {"kind": "cloud", "default_description": "no name", "args_schema": {}},
        "not even a dict",
        {"name": "bad_kind", "kind": "remote",
         "default_description": "?", "args_schema": {}},
    ]
    result = merge_tools(bad_registry, [])
    # Only the valid_tool row survives.
    assert len(result) == 1
    assert result[0]["name"] == "valid_tool"


def test_input_iterables_not_mutated() -> None:
    registry_copy = [dict(r) for r in CANONICAL_REGISTRY]
    config = [
        {"tool_name": "log_purchase_to_sheet", "enabled": False,
         "trigger_override": None}
    ]
    config_copy = [dict(c) for c in config]
    _ = merge_tools(CANONICAL_REGISTRY, config)
    assert CANONICAL_REGISTRY == registry_copy
    assert config == config_copy
