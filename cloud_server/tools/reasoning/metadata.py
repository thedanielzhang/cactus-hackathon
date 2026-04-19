"""Fallback metadata container for the WS-12 reasoning tool.

If WS-11's `cloud_server.tools.registry` has not shipped a `TOOLS`
container yet (parallel mocks-only dispatch), the WS-11 module can
import `REASONING_TOOL_METADATA` from here and merge it into its own
registry at import time. The canonical copy lives on
`cloud_server.tools.reasoning.stub_handler.DEBUG_ONCALL_ISSUE_METADATA`;
this module re-exports it so WS-11 has a stable import path that does
NOT require pulling in the stub handler (and its pydantic schema
imports) just to read metadata.
"""

from __future__ import annotations

from typing import Any

from cloud_server.tools.reasoning.stub_handler import DEBUG_ONCALL_ISSUE_METADATA

REASONING_TOOL_METADATA: list[dict[str, Any]] = [
    DEBUG_ONCALL_ISSUE_METADATA,
]

__all__ = ["REASONING_TOOL_METADATA", "DEBUG_ONCALL_ISSUE_METADATA"]
