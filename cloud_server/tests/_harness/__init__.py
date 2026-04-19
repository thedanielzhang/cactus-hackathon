"""Shared pytest harness helpers for `cloud_server` tests.

This subpackage is owned by the test layer; no production code may
import from it. WS-07 owns `_harness/audio.py` (WAV → PCM16 chunking
helpers); other workstreams may add sibling modules.
"""
