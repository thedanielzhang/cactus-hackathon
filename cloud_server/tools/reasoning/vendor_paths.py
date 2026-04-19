"""Vendor-path bootstrap for R-22 — cloud-side wrapper.

Two iriai-compose checkouts exist in this workspace:

  1. In-tree `voice-agents-hack/python-iriai-compose/` — 0.2.0, pinned
     to the voice-agents-hack submodule.
  2. Sibling `~/src/iriai/iriai-compose/` — 0.3.0, the version that
     `iriai-build-v2/src/iriai_build_v2/_compose_compat.py` expects
     (it runs a canonical-path assertion at import time).

`iriai-build-v2` requires iriai-compose >= 0.3.0 AND requires that the
imported `iriai_compose` module resolves under the sibling checkout.
If we naively prepend the in-tree `python-iriai-compose` to `sys.path`
(as sample-server's vendor_paths does), iriai-build-v2's compose-compat
check raises RuntimeError at import time — which is the hack captured
in DEC-025.

Remediation (DEC-025 clean fix): when `iriai-build-v2/src` is
available AND the sibling iriai-compose checkout exists, prefer the
sibling iriai-compose as the canonical source. The in-tree
`python-iriai-compose` is only inserted as a fallback when the sibling
is absent. This keeps test-only environments (no iriai-build-v2)
working against the in-tree pin while letting the real Claude runtime
load cleanly on the demo box.
"""

from __future__ import annotations

import logging
import os
import sys
from pathlib import Path

logger = logging.getLogger(__name__)


def cactus_hackathon_root() -> Path:
    """`cactus-hackathon/` repo root (the directory containing this package)."""
    return Path(__file__).resolve().parents[3]


def sample_server_pkg_root() -> Path:
    """Directory holding the `sample_server` Python package."""
    return (
        cactus_hackathon_root()
        / "voice-agents-hack"
        / "sample"
        / "sample-server"
    )


def iriai_build_v2_src() -> Path:
    """Resolve `iriai-build-v2/src`. Honors `IRIAI_BUILD_V2_SRC` env override."""
    override = os.environ.get("IRIAI_BUILD_V2_SRC")
    if override:
        return Path(override).expanduser()
    return Path("~/src/iriai/iriai-build-v2/src").expanduser()


def iriai_compose_root() -> Path:
    """In-tree `python-iriai-compose` checkout (0.2.0 pin)."""
    return cactus_hackathon_root() / "python-iriai-compose"


def sibling_iriai_compose_root() -> Path:
    """Sibling iriai-compose checkout expected by iriai-build-v2's compat check.

    `iriai-build-v2/src/iriai_build_v2/_compose_compat.py` computes
    `package_file.resolve().parents[3] / "iriai-compose"` as the
    canonical path. With `IRIAI_BUILD_V2_SRC=.../iriai-build-v2/src`
    this resolves to `.../iriai-compose` (i.e., the sibling directory
    of `iriai-build-v2`).
    """
    return iriai_build_v2_src().parent.parent / "iriai-compose"


def _insert_front(sys_path_entry: Path) -> None:
    """Idempotently ensure `sys_path_entry` is at position 0 of `sys.path`."""
    as_str = str(sys_path_entry)
    if as_str in sys.path:
        sys.path.remove(as_str)
    sys.path.insert(0, as_str)


def ensure_repo_paths() -> None:
    """Inject `sys.path` entries for `iriai_compose` and `iriai_build_v2`.

    Idempotent. Prefers the sibling `iriai-compose` checkout when
    `iriai-build-v2/src` is available so iriai-build-v2's compose-compat
    check passes cleanly (DEC-025 clean fix). Falls back to the in-tree
    `python-iriai-compose` checkout when the sibling isn't present —
    test-only environments still import a working iriai_compose.
    """
    build_v2_src = iriai_build_v2_src()
    sibling_compose = sibling_iriai_compose_root()
    in_tree_compose = iriai_compose_root()

    # Choose the iriai-compose source of truth.
    #
    # Preference order:
    #   1. Sibling `~/src/iriai/iriai-compose` (required by iriai-build-v2's
    #      compose-compat check) — used when iriai-build-v2/src is also on
    #      disk, so the canonical-path assertion passes.
    #   2. In-tree `python-iriai-compose` — test-only and environments
    #      without iriai-build-v2.
    if build_v2_src.exists() and sibling_compose.exists():
        # Insert sibling iriai-compose FIRST so it wins over any in-tree
        # entry that may already be on sys.path (via a prior call, a .pth
        # file, or the sample-server vendor_paths delegate).
        _insert_front(sibling_compose)
    elif in_tree_compose.exists():
        _insert_front(in_tree_compose)

    # iriai-build-v2/src is always inserted when present — the compat
    # check runs at `iriai_build_v2.__init__` import time against whatever
    # iriai_compose was resolved above.
    if build_v2_src.exists():
        _insert_front(build_v2_src)
    else:
        logger.warning(
            "iriai-build-v2 checkout not found at %s — set IRIAI_BUILD_V2_SRC "
            "or clone the repo there. ClaudeAgentRuntime imports will fail.",
            build_v2_src,
        )
