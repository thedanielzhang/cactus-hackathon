# Cactus hackathon — live status

**Updated:** pre-overnight placeholder (team lead has not yet started)
**Phase:** —
**Supervisor iteration:** —
**STOP file present:** no

The implementation team lead has not yet written its first STATUS.md.

If you see this placeholder when checking in:
- The supervisor has not been started yet, OR
- The supervisor crashed in iteration 0 before the team lead could
  complete Phase 0.

Run `./scripts/status.sh` for live aggregate state, even when this
file is stale. Check `worklog/.supervisor/run.log` for supervisor
restart events.

## Quick links

- Run status: `./scripts/status.sh`
- Verify a checkpoint: `./scripts/run-checkpoint.sh CP1` (or CP2/CP3)
- Stop the run gracefully: `touch STOP`
- Hard stop (kills any in-flight Claude session): `Ctrl-C` the supervisor
