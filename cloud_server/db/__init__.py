"""WS-04 dashboard REST + SQLite schema module.

Public surface (scaffolding only — no router, no runtime DB creation yet):
  - `schemas` — Pydantic REST DTOs (twin of `packages/api-types/src/rest.ts`)
  - `seeds.seed_demo_data(conn)` — idempotent Alice + Bob seed
  - `schema.sql` — canonical SQLite DDL (read as a file; not applied here)
"""

from cloud_server.db import schemas  # noqa: F401
from cloud_server.db.seeds import seed_demo_data  # noqa: F401

__all__ = ["schemas", "seed_demo_data"]
