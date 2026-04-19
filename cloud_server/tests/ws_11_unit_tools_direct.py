"""WS-11 unit tests — args models + pure response mappers.

Tracks `test-plan-design-ws-11.md §Unit tests §1 (args models) and §2
(response mappers)`. Pure Python; no FastAPI; no network.
"""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from cloud_server.events.schemas import ToolResultPayload
from cloud_server.tools.direct.add_to_google_tasks import (
    AddToGoogleTasksArgs,
    map_tasks_insert,
)
from cloud_server.tools.direct.create_google_calendar_event import (
    CreateGoogleCalendarEventArgs,
    map_calendar_insert,
)
from cloud_server.tools.direct.log_purchase_to_sheet import (
    LogPurchaseToSheetArgs,
    map_sheets_append,
)


# ---------------------------------------------------------------------
# Args: log_purchase_to_sheet
# ---------------------------------------------------------------------


class TestLogPurchaseToSheetArgs:
    def test_valid_args_parse(self):
        a = LogPurchaseToSheetArgs(item="salmon", qty=15, unit_price=7)
        assert a.item == "salmon"
        assert a.qty == 15.0
        assert a.unit_price == 7.0

    def test_item_required(self):
        with pytest.raises(ValidationError) as exc:
            LogPurchaseToSheetArgs(qty=1, unit_price=1)  # type: ignore[call-arg]
        assert any("item" in str(e["loc"]) for e in exc.value.errors())

    def test_item_non_empty(self):
        with pytest.raises(ValidationError):
            LogPurchaseToSheetArgs(item="", qty=1, unit_price=1)

    def test_qty_positive_float(self):
        # zero rejected
        with pytest.raises(ValidationError):
            LogPurchaseToSheetArgs(item="x", qty=0, unit_price=1)
        # negative rejected
        with pytest.raises(ValidationError):
            LogPurchaseToSheetArgs(item="x", qty=-1, unit_price=1)
        # fractional accepted
        a = LogPurchaseToSheetArgs(item="salmon", qty=1.5, unit_price=1)
        assert a.qty == 1.5

    def test_unit_price_positive_float(self):
        with pytest.raises(ValidationError):
            LogPurchaseToSheetArgs(item="x", qty=1, unit_price=0)
        with pytest.raises(ValidationError):
            LogPurchaseToSheetArgs(item="x", qty=1, unit_price=-0.01)

    def test_rejects_extra_fields_strict(self):
        with pytest.raises(ValidationError):
            LogPurchaseToSheetArgs(
                item="x",
                qty=1,
                unit_price=1,
                bogus="field",  # type: ignore[call-arg]
            )


# ---------------------------------------------------------------------
# Args: add_to_google_tasks
# ---------------------------------------------------------------------


class TestAddToGoogleTasksArgs:
    def test_valid_minimal(self):
        a = AddToGoogleTasksArgs(title="Buy salmon")
        assert a.title == "Buy salmon"
        assert a.notes is None

    def test_valid_with_notes(self):
        a = AddToGoogleTasksArgs(title="Buy salmon", notes="15 lbs")
        assert a.notes == "15 lbs"

    def test_title_required(self):
        with pytest.raises(ValidationError):
            AddToGoogleTasksArgs()  # type: ignore[call-arg]

    def test_title_non_empty(self):
        with pytest.raises(ValidationError):
            AddToGoogleTasksArgs(title="")

    def test_rejects_extra_fields(self):
        with pytest.raises(ValidationError):
            AddToGoogleTasksArgs(
                title="x", priority="urgent"  # type: ignore[call-arg]
            )


# ---------------------------------------------------------------------
# Args: create_google_calendar_event
# ---------------------------------------------------------------------


class TestCreateGoogleCalendarEventArgs:
    def test_valid_args_parse(self):
        a = CreateGoogleCalendarEventArgs(
            title="Demo",
            start="2026-04-19T10:00:00-07:00",
            end="2026-04-19T11:00:00-07:00",
        )
        assert a.title == "Demo"
        assert a.attendees is None

    def test_start_end_rfc3339_required(self):
        with pytest.raises(ValidationError):
            CreateGoogleCalendarEventArgs(
                title="x",
                start="not a date",
                end="2026-04-19T11:00:00-07:00",
            )
        with pytest.raises(ValidationError):
            CreateGoogleCalendarEventArgs(
                title="x",
                start="2026-04-19T10:00:00-07:00",
                end="2026-13-99T99:99:99",
            )

    def test_end_must_be_after_start(self):
        with pytest.raises(ValidationError) as exc:
            CreateGoogleCalendarEventArgs(
                title="x",
                start="2026-04-19T11:00:00-07:00",
                end="2026-04-19T10:00:00-07:00",
            )
        assert "end must be strictly after start" in str(exc.value)
        # Equal is also rejected
        with pytest.raises(ValidationError):
            CreateGoogleCalendarEventArgs(
                title="x",
                start="2026-04-19T11:00:00-07:00",
                end="2026-04-19T11:00:00-07:00",
            )

    def test_attendees_optional_list_of_emails(self):
        a = CreateGoogleCalendarEventArgs(
            title="Demo",
            start="2026-04-19T10:00:00-07:00",
            end="2026-04-19T11:00:00-07:00",
            attendees=["alice@example.com", "bob@example.com"],
        )
        assert a.attendees == ["alice@example.com", "bob@example.com"]

    def test_attendee_email_validated(self):
        with pytest.raises(ValidationError):
            CreateGoogleCalendarEventArgs(
                title="Demo",
                start="2026-04-19T10:00:00-07:00",
                end="2026-04-19T11:00:00-07:00",
                attendees=["not an email"],
            )

    def test_z_suffix_accepted(self):
        a = CreateGoogleCalendarEventArgs(
            title="Demo",
            start="2026-04-19T10:00:00Z",
            end="2026-04-19T11:00:00Z",
        )
        assert a.start.endswith("Z")


# ---------------------------------------------------------------------
# Mapper: Sheets append
# ---------------------------------------------------------------------


class TestSheetsResponseMapping:
    def _args(self) -> LogPurchaseToSheetArgs:
        return LogPurchaseToSheetArgs(item="salmon", qty=15, unit_price=7)

    def test_append_success_maps_to_ok(self):
        resp = {
            "spreadsheetId": "S",
            "updates": {
                "spreadsheetId": "S",
                "updatedRange": "Sheet1!A42:D42",
                "updatedRows": 1,
                "updatedColumns": 4,
                "updatedCells": 4,
            },
        }
        out = map_sheets_append(resp, self._args(), staging_id="abcdef012345")
        assert isinstance(out, ToolResultPayload)
        assert out.status == "ok"
        assert out.result == {"row": 42, "range": "Sheet1!A42:D42"}
        assert out.summary == "Logged salmon x 15 @ $7 to row 42"
        assert out.staging_id == "abcdef012345"

    def test_append_zero_rows_maps_to_error(self):
        resp = {
            "spreadsheetId": "S",
            "updates": {
                "updatedRange": "Sheet1!A1:D1",
                "updatedRows": 0,
            },
        }
        out = map_sheets_append(resp, self._args(), staging_id="x" * 12)
        assert out.status == "error"
        assert "no rows" in out.summary

    def test_malformed_response_maps_to_error(self):
        out = map_sheets_append({}, self._args(), staging_id="x" * 12)
        assert out.status == "error"

    def test_malformed_updated_range_maps_to_error(self):
        resp = {
            "updates": {"updatedRange": "no-bang-no-row", "updatedRows": 1}
        }
        out = map_sheets_append(resp, self._args(), staging_id="x" * 12)
        assert out.status == "error"
        assert "malformed" in out.summary

    def test_summary_handles_fractional_quantities(self):
        args = LogPurchaseToSheetArgs(item="rice", qty=1.5, unit_price=2.0)
        resp = {"updates": {"updatedRange": "Sheet1!A2:D2", "updatedRows": 1}}
        out = map_sheets_append(resp, args, staging_id="x" * 12)
        assert "1.5" in out.summary


# ---------------------------------------------------------------------
# Mapper: Tasks insert
# ---------------------------------------------------------------------


class TestTasksResponseMapping:
    def _args(self) -> AddToGoogleTasksArgs:
        return AddToGoogleTasksArgs(title="Buy salmon", notes="15 lbs")

    def test_insert_success_maps_to_ok(self):
        resp = {
            "kind": "tasks#task",
            "id": "task-id-123",
            "title": "Buy salmon",
            "selfLink": "https://tasks.googleapis.com/...",
            "updated": "2026-04-19T10:00:00.000Z",
            "status": "needsAction",
        }
        out = map_tasks_insert(resp, self._args(), staging_id="t" * 12)
        assert out.status == "ok"
        assert out.result["task_id"] == "task-id-123"
        assert out.result["title"] == "Buy salmon"
        assert "Buy salmon" in out.summary

    def test_missing_id_maps_to_error(self):
        out = map_tasks_insert({}, self._args(), staging_id="t" * 12)
        assert out.status == "error"
        assert "no task id" in out.summary


# ---------------------------------------------------------------------
# Mapper: Calendar insert
# ---------------------------------------------------------------------


class TestCalendarResponseMapping:
    def _args(
        self, attendees: list[str] | None = None
    ) -> CreateGoogleCalendarEventArgs:
        return CreateGoogleCalendarEventArgs(
            title="Demo sync",
            start="2026-04-19T10:00:00-07:00",
            end="2026-04-19T11:00:00-07:00",
            attendees=attendees,
        )

    def test_insert_success_maps_to_ok_with_html_link(self):
        resp = {
            "id": "evt-id-456",
            "htmlLink": "https://calendar.google.com/event?eid=ABC",
            "summary": "Demo sync",
            "start": {"dateTime": "2026-04-19T10:00:00-07:00"},
            "end": {"dateTime": "2026-04-19T11:00:00-07:00"},
        }
        out = map_calendar_insert(resp, self._args(), staging_id="c" * 12)
        assert out.status == "ok"
        assert out.result["event_id"] == "evt-id-456"
        assert (
            out.result["html_link"]
            == "https://calendar.google.com/event?eid=ABC"
        )

    def test_attendees_echoed_in_summary(self):
        resp = {
            "id": "evt-id-789",
            "htmlLink": "https://calendar.google.com/event?eid=DEF",
            "summary": "Demo sync",
            "start": {"dateTime": "2026-04-19T10:00:00-07:00"},
            "end": {"dateTime": "2026-04-19T11:00:00-07:00"},
            "attendees": [{"email": "alice@example.com"}],
        }
        out = map_calendar_insert(
            resp,
            self._args(attendees=["alice@example.com"]),
            staging_id="c" * 12,
        )
        assert "alice@example.com" in out.summary
        assert "1 attendee" in out.summary

    def test_missing_id_maps_to_error(self):
        out = map_calendar_insert({}, self._args(), staging_id="c" * 12)
        assert out.status == "error"
        assert "no event id" in out.summary
