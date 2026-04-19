"""`staging_id` helper — cross-language-deterministic.

`staging_id = sha256(call_id + topic_id + tool + canonical_args_json)[:12]`.

Canonicalization of `args`:
  - JSON with sorted keys at every depth
  - No whitespace (compact `,`/`:` separators)
  - UTF-8 encoding of the final string
  - `ensure_ascii=False` so non-ASCII text matches TS `JSON.stringify` output

The TS side at `packages/api-types/src/staging.ts` must produce bit-identical
canonical JSON. Tests in `packages/api-types/fixtures/staging_ids.json` pin
the expected hex values; any drift between the two implementations will
break the cross-language parity test in WS-00.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any, Mapping


def canonical_args_json(args: Mapping[str, Any] | None) -> str:
    """Return the canonical JSON string for a tool `args` object.

    Deterministic: sorted keys at every depth, compact separators, no
    ASCII escaping of non-ASCII characters. Matches the TS implementation
    byte-for-byte (verified by `staging_ids.json` parity fixture).
    """
    # Treat `None` as empty object so the hash is well-defined even when a
    # tool takes no arguments. The TS side does the same.
    value: Any = {} if args is None else args
    return json.dumps(
        value,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )


def make_staging_id(
    call_id: str,
    topic_id: str,
    tool: str,
    args: Mapping[str, Any] | None,
) -> str:
    """Compute the 12-hex-char `staging_id` for a (call, topic, tool, args) tuple.

    Used by the agent to stamp `tool_staged` / `tool_committed` /
    `tool_discarded` / `tool_result` envelopes with a stable correlation
    id — the dashboard (R-21) joins on this id to pair staged→committed.
    """
    canonical = canonical_args_json(args)
    material = f"{call_id}\x00{topic_id}\x00{tool}\x00{canonical}".encode("utf-8")
    digest = hashlib.sha256(material).hexdigest()
    return digest[:12]
