"""WS-11 direct-API tool: `log_purchase_to_sheet`.

Args model + pure response mapper + async handler. The handler
self-registers via `cloud_server.tools.registry.register_handler` at
import time (called from `direct/__init__.py`).

Auth: Google service account writes to a single shared demo Sheet.
NOT user-OAuth-bound (per `implementation-research-web-google.md`
§R-10). The service-account JSON path lives in
`GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON` env; access tokens are minted via
JWT-bearer at the Sheets API. For the mocks-only / test path we expose
`set_sheets_access_token(token)` so tests can inject a fake bearer
without parsing JSON keys; production wiring lives in
`_mint_service_account_token` (deferred behind a NotImplementedError
until real demo creds are available — per the team-lead hackathon-
realism guidance, mock-only is acceptable for CP3).

Endpoint we POST to:
  POST https://sheets.googleapis.com/v4/spreadsheets/{SHEET_ID}
       /values/Sheet1!A:D:append
       ?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS

Response shape we map (per
`https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/append#response-body`):
    {
      "spreadsheetId": "...",
      "tableRange": "...",
      "updates": {
          "spreadsheetId": "...",
          "updatedRange": "Sheet1!A42:D42",
          "updatedRows": 1,
          "updatedColumns": 4,
          "updatedCells": 4,
      }
    }
"""

from __future__ import annotations

import logging
import os
from typing import Any

import requests
from pydantic import BaseModel, ConfigDict, Field

from cloud_server.events.schemas import ToolResultPayload
from cloud_server.tools import registry

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------
# Args model
# ---------------------------------------------------------------------


class LogPurchaseToSheetArgs(BaseModel):
    """Args for `log_purchase_to_sheet`.

    `qty` and `unit_price` are floats so fractional quantities (e.g.
    "1.5 lbs") and cent-precision pricing are both representable. Both
    must be strictly positive.
    """

    model_config = ConfigDict(extra="forbid")

    item: str = Field(min_length=1)
    qty: float = Field(gt=0)
    unit_price: float = Field(gt=0)


# ---------------------------------------------------------------------
# Pure response mapper (test-plan-design-ws-11.md §Unit tests §2)
# ---------------------------------------------------------------------


def map_sheets_append(
    resp: dict[str, Any],
    args: LogPurchaseToSheetArgs,
    *,
    staging_id: str,
) -> ToolResultPayload:
    """Map a Sheets `values.append` response to a `ToolResultPayload`.

    Pure function — no I/O, no exceptions. A malformed response yields
    `status="error"` so the dispatcher's parse never fails.
    """
    updates = resp.get("updates") or {}
    rows = updates.get("updatedRows", 0)
    if not isinstance(rows, int) or rows < 1:
        return ToolResultPayload(
            staging_id=staging_id,
            status="error",
            result={"raw": resp},
            summary="sheets append returned no rows updated",
        )
    updated_range = updates.get("updatedRange") or ""
    row_num = _row_from_range(updated_range)
    if row_num is None:
        return ToolResultPayload(
            staging_id=staging_id,
            status="error",
            result={"raw": resp},
            summary="sheets append returned malformed updatedRange",
        )
    return ToolResultPayload(
        staging_id=staging_id,
        status="ok",
        result={"row": row_num, "range": updated_range},
        summary=(
            f"Logged {args.item} x {_fmt_num(args.qty)} @ "
            f"${_fmt_num(args.unit_price)} to row {row_num}"
        ),
    )


def _row_from_range(updated_range: str) -> int | None:
    """Extract the leading row number from `Sheet1!A42:D42` -> `42`."""
    if "!" not in updated_range:
        return None
    cell_part = updated_range.split("!", 1)[1]
    first = cell_part.split(":", 1)[0]
    digits = "".join(c for c in first if c.isdigit())
    return int(digits) if digits else None


def _fmt_num(n: float) -> str:
    """Render `15.0` as `"15"` and `1.5` as `"1.5"`."""
    return str(int(n)) if n == int(n) else str(n)


# ---------------------------------------------------------------------
# Outbound HTTP (injectable for tests)
# ---------------------------------------------------------------------

_SHEETS_API_BASE = "https://sheets.googleapis.com/v4/spreadsheets"
_REQUEST_TIMEOUT_SECONDS = 10.0

# Fake demo defaults so tests boot without env. Real demo machine
# overrides via env.
_DEFAULT_SHEET_ID = os.getenv("GOOGLE_SHEETS_DEMO_SHEET_ID", "demo-sheet-id")
_DEFAULT_RANGE = "Sheet1!A:D"

# Test hook for the service-account access token. Production replaces
# this via `_mint_service_account_token()` once real JSON-key wiring
# lands (see module docstring).
_SERVICE_ACCOUNT_TOKEN: str = os.getenv(
    "GOOGLE_SHEETS_BEARER_TOKEN", "fake-service-account-token"
)


def set_sheets_access_token(token: str) -> None:
    """Test hook: set the bearer token used for Sheets calls."""
    global _SERVICE_ACCOUNT_TOKEN
    _SERVICE_ACCOUNT_TOKEN = token


def get_sheets_access_token() -> str:
    return _SERVICE_ACCOUNT_TOKEN


_HTTP: requests.Session = requests.Session()


def get_http() -> requests.Session:
    return _HTTP


def set_http(session: requests.Session) -> None:
    """Test hook."""
    global _HTTP
    _HTTP = session


def _append_row(
    sheet_id: str,
    range_a1: str,
    values: list[list[Any]],
    *,
    http: requests.Session | None = None,
    token: str | None = None,
) -> dict[str, Any]:
    http = http or get_http()
    token = token or get_sheets_access_token()
    url = (
        f"{_SHEETS_API_BASE}/{sheet_id}/values/{range_a1}:append"
        "?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS"
    )
    body = {"values": values}
    resp = http.post(
        url,
        json=body,
        headers={"Authorization": f"Bearer {token}"},
        timeout=_REQUEST_TIMEOUT_SECONDS,
    )
    resp.raise_for_status()
    return resp.json()


# ---------------------------------------------------------------------
# Async handler (mounted via `register_handler`)
# ---------------------------------------------------------------------


async def handle(
    *,
    tool_name: str,
    call_id: str,
    user_id: str,
    args: dict[str, Any],
    conversation_context: dict[str, Any] | None,
) -> ToolResultPayload:
    """Validate args, call Sheets, return `ToolResultPayload`.

    Errors at every layer (validation, network, mapping) become
    `ToolResultPayload(status="error", ...)` — never an HTTP 500. This
    matches the consumer-side contract (WS-09 dispatcher always parses
    a `ToolResultPayload`).
    """
    staging_id = _staging_id_from_args(call_id, user_id, args)
    try:
        parsed = LogPurchaseToSheetArgs.model_validate(args)
    except Exception as exc:  # pydantic.ValidationError, etc.
        return ToolResultPayload(
            staging_id=staging_id,
            status="error",
            result={"validation_error": str(exc)},
            summary=f"invalid args for {tool_name}",
        )
    sheet_id = os.getenv("GOOGLE_SHEETS_DEMO_SHEET_ID", _DEFAULT_SHEET_ID)
    row = [
        parsed.item,
        parsed.qty,
        parsed.unit_price,
        round(parsed.qty * parsed.unit_price, 2),
    ]
    try:
        resp = _append_row(sheet_id, _DEFAULT_RANGE, [row])
    except requests.HTTPError as exc:
        status = exc.response.status_code if exc.response is not None else "?"
        return ToolResultPayload(
            staging_id=staging_id,
            status="error",
            result={"http_status": status, "detail": str(exc)[:200]},
            summary=f"sheets append failed (HTTP {status})",
        )
    except requests.RequestException as exc:
        return ToolResultPayload(
            staging_id=staging_id,
            status="error",
            result={"detail": str(exc)[:200]},
            summary="sheets append failed (network)",
        )
    return map_sheets_append(resp, parsed, staging_id=staging_id)


def _staging_id_from_args(
    call_id: str, user_id: str, args: dict[str, Any]
) -> str:
    """Best-effort `staging_id` for direct invokes.

    Real production callers pass `staging_id` in the request body
    (router.stub echoes it). When absent (out-of-band invokes), we
    derive a deterministic 12-hex from inputs so tests can pin it.
    """
    import hashlib
    import json as _json

    blob = _json.dumps(
        {"c": call_id, "u": user_id, "a": args},
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    ).encode("utf-8")
    return hashlib.sha256(blob).hexdigest()[:12]


def register() -> None:
    """Register the handler on the shared router. Idempotent."""
    if registry.get_handler("log_purchase_to_sheet") is not None:
        return
    registry.register_handler("log_purchase_to_sheet", handle)


__all__ = [
    "LogPurchaseToSheetArgs",
    "get_http",
    "get_sheets_access_token",
    "handle",
    "map_sheets_append",
    "register",
    "set_http",
    "set_sheets_access_token",
]
