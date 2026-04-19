"""Cloud server projections package (R-07, WS-05).

Projections derive state from the append-only event log (WS-01) — topic
boundaries (R-07, this package), transcript reassembly, tool timeline,
call summary (WS-01 proper).

Phase 1.2 publishes the real `TopicProjectionWorker` alongside the
mocks-only `TopicProjectionWorkerStub`. Downstream workstreams that
imported the stub during Phase 1.1 (WS-06 tick, WS-08 commit-loop,
WS-09 dispatcher, WS-14/15 UIs, WS-16 dashboard) keep working — the
stub stays exported for the presenter-override-only path; new callers
should pick `TopicProjectionWorker` for the live subscription path.
"""

from cloud_server.projections.topic import (
    AnalyzerSnapshot,
    HeuristicAnalyzerReply,
    TopicProjectionWorker,
)
from cloud_server.projections.topic_stub import TopicProjectionWorkerStub

__all__ = [
    "AnalyzerSnapshot",
    "HeuristicAnalyzerReply",
    "TopicProjectionWorker",
    "TopicProjectionWorkerStub",
]
