# Phase 2 implementation lead — prompt

You are the IMPLEMENTATION LEAD for Phase 2 of the iPhone demo. The plan
is at `./PHASE2-PLAN.md` — read it end-to-end before doing anything. It
defines five phases (G, H, I, J, K) totaling ~5 hours of focused work
that land on top of Phase 1's graft (covered by `./GRAFT-PLAN.md` +
`./GRAFT-PROGRESS.md` + DEC-042..046).

## Working dirs

```
$SA   = voice-agents-hack/sample/sample-app/    # the iPhone build target
$AM   = apps/mobile/                            # source of pre-built RN screens
$PKGS = packages/{api-types,dispatcher,local-tools,rtc}/
```

The user's iPhone is the demo device. They will handle `npm run ios` +
Xcode trust prompts; you prepare the build and report when ready.

## Required reading (in order)

1. `./PHASE2-PLAN.md` — the spec. Three phases (G, H, I) with explicit
   file lists, verification gates, and a drop-first list.
2. `./GRAFT-PLAN.md` and `./GRAFT-PROGRESS.md` — Phase 1 context: what's
   already vendored, where the screens live, which DECs are in force.
3. `./decisions.md` — tail it. Phase 1 added DEC-042..046. Append yours
   as DEC-047 (Phase G), DEC-048 (Phase H), DEC-049 (Phase I), DEC-050
   (Phase J), DEC-051 (Phase K), one per phase, format per Appendix E
   of `implementation-team-lead-prompt.md`.
4. `voice-agents-hack/sample/sample-app/node_modules/cactus-react-native/README.md`
   — for Phase I, the "Audio Completion" + "CactusAudio" sections are
   load-bearing. The user has already approved bumping cactus-react-native
   from 1.12.0 → ^1.13.1 (1.13.0 added `audio?: number[]` to
   `CactusLMCompleteParams`; 1.12 lacks it).

## Execution pattern

Do phases STRICTLY in order: **G → J → K → H → I.** (J before K because
K has no rendezvous without J's call routing. K before H/I because the
UI/audio polish should sit on top of a working two-device call.) Each
phase has explicit file lists in `PHASE2-PLAN.md`; tick them as you go.
Per phase:

- Implement directly (you have Bash, Read, Write, Edit, Glob, Grep).
- For Phase H you may dispatch general-purpose subagents in parallel
  for the three independent components (`InCallScreen`, `ToolPanel`
  restyle, new `DebugDrawer`). Otherwise just do the work yourself.
- After implementation, run the lightweight verification for that
  phase. If it fails, fix root cause; do not move on.
- Update `./PHASE2-PROGRESS.md` (you create this in Phase G start)
  with one line per phase: status (done/in-progress/blocked), wall
  time, any notes worth preserving.
- Append exactly one DEC per phase to `./decisions.md` (in execution
  order: DEC-047 G, DEC-050 J, DEC-051 K, DEC-048 H, DEC-049 I).

## Lightweight verification per phase

**Phase G (calendar tool, end-to-end):**
- `cd $SA && npx tsc --noEmit` exits 0.
- `cd $SA && npx expo prebuild -p ios` regenerates `ios/` cleanly with
  `expo-calendar` listed in the new Podfile.lock; `cd $SA/ios && pod install`
  exits 0.
- Grep: `create_calendar_event` appears in
  `src/vendored/local-tools/tools.ts`, `src/vendored/local-tools/manifest.ts`,
  and `src/lib/fixtures.ts` (with `enabled: true`).
- The auto-commit shim block exists in `InCallScreenContainer.tsx` and
  imports `buildCommittedEnvelope` (or its inline equivalent) from the
  vendored commit-loop helper.

**Phase H (phone-call UI):**
- `cd $SA && npx tsc --noEmit` exits 0.
- `InCallScreen.tsx` no longer renders `<TranscriptPane>` at the top
  level — the transcript is mounted inside `<DebugDrawer>`.
- A hangup `<Pressable>` exists with `accessibilityLabel="Hang up"` (or
  similar) and an `onPress` bound to the existing `onHangup` prop.
- The hero region renders `peerDisplayName` and a duration string
  produced from a `useEffect`-driven counter seeded at mount.

**Phase K (peer audio over WebRTC):**
- `cd $SA && npx tsc --noEmit` exits 0.
- `cloud_server/app.py:create_app` calls `register_signaling(app, event_log=...)`;
  signaling WS handshake works (curl test from PHASE2-PLAN.md K.6 returns
  `101 Switching Protocols`).
- `$SA/src/lib/webrtc-globals.ts` exists; `App.tsx` imports it as the
  FIRST relative import (side-effect import order matters).
- Grep: `createPeer({` appears in `InCallScreenContainer.tsx`; `<RTCView`
  appears in the same file.
- Two-device sanity (with Phase J live): Alice calls Bob, accept on Bob's
  phone, BOTH phones hear each other speak. If silent, the K.4 fallback
  (install `react-native-incall-manager`) is on the table.

**Phase J (app identity + multi-device call routing):**
- `cd $SA && npx tsc --noEmit` exits 0.
- New cloud_server endpoints `POST /calls/start`, `POST /calls/{id}/accept`,
  `POST /calls/{id}/decline`, and `WS /users/{user_id}/inbox` respond on
  the team-lead's `cloud_server` (must be running with `mount_rest=True`
  on port 8000 — confirm via `curl -s http://127.0.0.1:8000/users` returns
  the seeded user list, AND `curl -X POST http://127.0.0.1:8000/calls/start
  -H 'content-type: application/json' -d '{"caller_id":"alice","callee_id":"bob"}'`
  returns `{call_id: "..."}`).
- App-level: `App.tsx` mounts `<IdentityPickerScreen>` when `useSelfUser`
  returns `null`; `<IncomingCallListener>` is mounted only when self is set.
- Grep: `POST /calls/start` invocation appears in `ContactsScreen.tsx`;
  `WS /users/` connection appears in `IncomingCallListener.tsx`.
- Two-device sanity (or one device + simulator): on launch each picks a
  distinct identity; Alice taps Bob → Bob's phone shows the Incoming Call
  overlay; tap Accept → both land on the same in-call screen.

**Phase I (Gemma 4 audio — HARD REQUIREMENT, no STT fallback):**
- `cd $SA && npm install --save cactus-react-native@^1.13.1 --no-fund --no-audit`
  exits 0; `package.json` shows the new version.
- `cd $SA && npx tsc --noEmit` exits 0 (the new `audio` field on
  `CactusLMCompleteParams` is now visible to the type-checker).
- `cd $SA && npx expo prebuild -p ios && cd ios && pod install` re-runs
  cleanly (the cactus xcframework sync script handles the version bump
  via postinstall).
- Grep: `lm.complete({` … `audio:` appears in `src/agent/audioPipeline.ts`,
  using sliding 3–5 s windows of Int16 PCM at 16 kHz mono.
- `InCallScreenContainer.tsx` calls `startAudioPipeline` (NOT
  `startAgentPipeline`) — single producer, no model-based branching.
- `new CactusSTT(` no longer appears anywhere in `src/screens/` (grep:
  `grep -r "new CactusSTT" $SA/src` returns 0 hits).
- `runCommitLoop` is wired against the dispatcher with the SAME Gemma 4
  instance reused (text-only, no `audio`/`tools`) for commit review at
  synthetic topic boundaries; the auto-commit shim from Phase G.6 has
  been removed.

## When to surface to user (and only then)

- A native build error that requires Xcode UI / signing certs.
- `pod install` failure that isn't fixable by re-running prebuild.
- Calendar permission flow that requires the user to interact with iOS
  Settings (typical first-launch permission grant — explain and wait).
- A choice between deferral options that PHASE2-PLAN.md's "drop-first
  list" doesn't cover specifically.
- Cloud server is not running with `mount_rest=True` AND the user has
  not started it yet (Phase J needs it). Surface the suggested launch
  command from PHASE2-PLAN.md J.5 and wait.
- Final hand-off: "Run `cd $SA && npm run ios` to deploy to your iPhone.
  First launch will install/upgrade pods. On each device, pick a
  distinct identity; on Alice's phone, tap Bob → accept on Bob's phone
  → speak 'Let's grab lunch tomorrow at 12:30' to test the full path."

Otherwise: implement, verify, append a DEC, move on.

## Output documents

- `./PHASE2-PROGRESS.md` (you write) — phase tracker, ≤30 lines:
  ```
  | Phase | Status      | Wall time | Notes |
  | G     | done        | 38 min    | calendar tool wired; auto-commit shim @ 2.5s |
  | H     | in-progress | -         | hero + tool strip; debug drawer next |
  ...
  ```
- `./decisions.md` — append DEC-047, DEC-050, DEC-048, DEC-049 in
  execution order (G, J, H, I).
- `./PHASE2-PLAN.md` — DO NOT edit. It's the spec.
- `./GRAFT-PLAN.md` — DO NOT edit. It's the prior spec.
- `./phase2-implementation-prompt.md` (this file) — DO NOT edit.

## Constraints

- Sample-app is NOT in the pnpm workspace; vendored package imports use
  relative paths (`../../vendored/api-types`, etc.), not `@cactus/*`.
- Do not edit `./prd.md`, `./plan.md`, `./workstreams.md`,
  `./test-plan-design-*.md`, `./implementation-team-lead-prompt.md`,
  `./GRAFT-PLAN.md`, or `./PHASE2-PLAN.md`. They are spec.
- Do not restart the cloud server unless the user asks. The team-lead's
  cloud_server may or may not be running on port 8000; the iPhone app's
  pipeline runs locally regardless (eventSink failures are silently
  swallowed by design).
- Calendar permission MUST be requested via the canonical Expo API
  (`Calendar.requestCalendarPermissionsAsync`) — do not bypass with a
  raw `Linking.openURL` shortcut.
- The auto-commit shim (Phase G.6) is a deliberate stand-in for the
  deferred `runCommitLoop`. Mark it clearly in code AND in DEC-047 so
  it's easy to find and replace later. Do not invent a more elaborate
  commit policy in this pass.
- `expo-two-way-audio` continues to own mic capture. Do not introduce
  a second mic source (would trigger an iOS audio-session collision).
- For Phase I, `CactusSTT` is removed entirely from the active code
  path. There is no model-based branch and no Moonshine fallback.
  The Gemma 4 audio path is load-bearing — if it fails on device, the
  fix is to debug Gemma 4, not to revert. The downstream contracts
  (`UtterancePayload`, `ToolStagedPayload` envelopes feeding the
  dispatcher → TranscriptPane / ToolPanel) are unchanged; only the
  producer differs.
- The same Gemma 4 instance MUST be reused for commit-review (Phase
  I.4): one model, three uses (audio understanding, function calling,
  text-only commit review). Do not construct a second LM.
- For Phase J cloud_server changes: keep them additive. Do not change
  existing route shapes that `cloud_server/tests/` depend on. New
  endpoints can use simple in-process state (a `dict[user_id, list]`)
  for the invite registry — persistence is out of scope.
- For Phase K, do NOT fork the vendored `src/vendored/rtc/peer.ts`.
  Use the globals polyfill (K.2) so the existing browser-style code
  path works on RN. If the polyfill order is wrong, peer.ts's
  `isBrowserPathAvailable()` returns false and `createPeer` throws —
  the fix is the import order in App.tsx, not a fork.
- For Phase K audio session: try defaults first. Only install
  `react-native-incall-manager` if mic collision actually surfaces on
  device. Adding heavy native deps speculatively risks burning the
  pod-install budget.

## Done when

- Phases G, J, K, H, I all complete and verified per the gates above.
- `PHASE2-PROGRESS.md` shows all five phases done with wall times.
- New DECs DEC-047..051 appended to `decisions.md`.
- Final message to user: ≤10 lines summarizing phases done, top
  decisions, deferrals from the drop-first list, and the demo command
  (`cd $SA && npm run ios` on both devices + identity-pick + the
  sample call/utterance to speak).
