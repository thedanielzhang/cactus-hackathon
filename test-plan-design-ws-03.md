# Test plan — Workstream WS-03 WebRTC transport

## Workstream summary

WS-03 owns **R-01**: the `RTCPeerConnection` lifecycle on both iOS (via
`react-native-webrtc@124.0.7` behind `expo-dev-client`) and desktop (browser
native). It exports a single entry point consumed by WS-14 (iOS in-call
screen) and WS-15 (desktop in-call screen):

```ts
// packages/rtc/src/peer.ts
export function createPeer(opts: {
  callId: string;
  role: "caller" | "callee";
  signalingUrl: string;
}): {
  pc: RTCPeerConnection;
  localStream: MediaStream;
  remoteStream$: Observable<MediaStream>;
  hangup(): void;
};
```

The single `localStream` handle is the sole mic source feeding both the STT
pipelines (WS-06 on iOS, WS-07/WS-15 on desktop) and the WebRTC sender — that
constraint keeps us out of the "two mic consumers" collision path flagged as
risk 4 in `plan.md`. Upstream dependency is WS-02's `SignalingMsg` TypeScript
union and the `/signaling/{call_id}` WebSocket URL contract. No other
workstream depends on WS-03 except the two leaf frontends.

Acceptance (per `workstreams.md`): two browser tabs at
`localhost:3000/call/test` exchange clean 30s audio via a stub signaling
server; iPhone dev-client ↔ desktop tab exchanges clean 30s with loudspeaker
routing and mic still capturing; hang-up tears down cleanly.

The test budget must respect two non-negotiable constraints: **autonomous-only
tests** (no "speak into the phone", no "verify by ear") and **regression
linkage into WS-02** (if WS-02 mutates the `SignalingMsg` union, WS-03's
parser tests must fail loudly at build-time, not at integration-time).

The sections below decompose the test layers. Files live under
`packages/rtc/test/{unit,contract,integration,acceptance}/…` with shared
fixtures in `packages/rtc/test/fixtures/`. Shared mock implementations live
in `packages/rtc/src/test-utils/` so consumers (WS-14, WS-15) can import them
from a stable path.

---

## Unit tests

Pure-function tests that do not boot a real `RTCPeerConnection`, do not touch
the DOM, and do not open a WebSocket. They run under Vitest in Node. Target
runtime: <500ms for the whole file.

**1. `createPeer` argument parsing**
File: `packages/rtc/test/unit/createPeer.args.test.ts`

Extract the argument-shape validation into a pure helper
`validateCreatePeerOpts(opts: unknown): CreatePeerOpts` that `createPeer`
delegates to. Tests:

- Accepts a well-formed `{callId:"c1", role:"caller", signalingUrl:"ws://…"}`.
- Rejects `role:"observer"` (not in the `"caller"|"callee"` union).
- Rejects empty `callId` (must be non-empty; signaling server uses it as a
  dict key and an empty string silently collides with a different room).
- Rejects `signalingUrl` that is neither `ws://` nor `wss://`.
- Rejects missing fields with an error message naming the missing field
  (so the consumer frontends get an actionable message, not `undefined is
  not a function`).

**2. Hang-up cleanup logic**
File: `packages/rtc/test/unit/hangup.test.ts`

Extract the cleanup sequence into a pure helper
`teardownPeer({pc, signalingWs}): void` and test against a hand-rolled fake
`pc` that records its own method calls:

```ts
const fakePc = {
  _calls: [] as string[],
  getSenders: () => [
    { track: { stop: vi.fn(function(this: any){ fakePc._calls.push("track.stop"); }) }},
    { track: null }, // sender with no track (recvonly transceiver) — must not NPE
  ],
  close: vi.fn(function(this: any){ fakePc._calls.push("pc.close"); }),
};
```

Assertions:

- Every sender's `.track.stop()` is called exactly once.
- Senders with `track: null` do NOT throw (the real code must use
  `s.track?.stop()` — this catches regressions where the optional chain
  is accidentally removed).
- `pc.close()` is called exactly once, AFTER all `track.stop()` calls (the
  ordering matters: Chromium will log "InvalidStateError: The
  RTCPeerConnection's signalingState is 'closed'" if you stop tracks
  after closing, which spams production logs even though the call
  has already torn down).
- The signaling WebSocket `.close(1000, "hangup")` is invoked.
- Calling `teardownPeer` twice is idempotent (double-hangup from React
  StrictMode effect cleanup must not throw).

**3. Signaling message handler routing**
File: `packages/rtc/test/unit/signaling-router.test.ts`

Extract the `onmessage` body into a pure router
`routeSignalingMsg(msg: SignalingMsg, handlers: SignalingHandlers): void`
that dispatches each variant to a named handler. `SignalingHandlers` is:

```ts
interface SignalingHandlers {
  onOffer(sdp: string): void;
  onAnswer(sdp: string): void;
  onIce(candidate: RTCIceCandidateInit): void;
  onPeerCount(count: 1 | 2): void;
  onPeerJoined(): void;
  onPeerLeft(): void;
}
```

Tests use `SignalingMsg` imported from `@cactus/api-types/signaling` (the
WS-02-owned type). Each fixture message is parsed through the Zod schema
owned by WS-02 before being passed to `routeSignalingMsg`. Cases:

- `{type:"offer",sdp:"v=0…"}` → `onOffer` called with the sdp string, no
  other handler called.
- `{type:"answer",sdp:"v=0…"}` → `onAnswer` called.
- `{type:"ice",candidate:{candidate:"candidate:…",sdpMid:"0",sdpMLineIndex:0}}`
  → `onIce` called with the `RTCIceCandidateInit` object unchanged.
- `{type:"peer_count",count:2}` → `onPeerCount(2)` called.
- `{type:"peer_joined"}` → `onPeerJoined` called (this is the signal the
  existing peer uses to start the offer flow, so regressions here break
  CP1 silently — assert specifically).
- `{type:"peer_left"}` → `onPeerLeft` called.
- Unknown `type: "relay"` → throws `UnhandledSignalingMsg` with the full
  payload stringified in the message. Important: we want this to fail at
  runtime in tests and in dev-client, not silently drop, because WS-02
  might add a new variant and WS-03 must surface the gap.
- Non-object input (`"hello"`, `null`, `[1,2]`) → throws `MalformedSignalingMsg`.

**4. Early-ICE queue logic**
File: `packages/rtc/test/unit/ice-queue.test.ts`

The research file (`implementation-research-web-webrtc.md:35,96`) flags the
race where ICE candidates can arrive before `setRemoteDescription(offer)`
has completed. Extract the queue behavior into
`IceCandidateQueue.add(candidate)` / `.flushTo(pc)` / `.setRemoteReady()`.
Tests:

- Candidates added before `setRemoteReady()` are buffered.
- After `setRemoteReady()`, buffered candidates are added to `pc` in
  FIFO order.
- Candidates added after `setRemoteReady()` bypass the buffer and go
  directly to `pc.addIceCandidate`.

**Why these are useful.** Every case above is a silent failure mode in
production that would present at CP1 demo as "audio doesn't start" with no
obvious stack trace. Pulling them into pure functions means we can cover
them without a real peer connection.

---

## Contract tests

These verify the **wire contract** WS-03 owes to consumers, both as a
producer (WS-03 returns the right shape) and as a consumer (WS-03 accepts
the shape WS-02 produces). They run under Vitest.

**1. `createPeer` export signature matches the TS type in workstreams.md**
File: `packages/rtc/test/contract/createPeer.signature.test-d.ts`

Type-only test using `expectTypeOf` from Vitest's type-testing helpers.
The signature from `workstreams.md` is copied into a reference type inside
the test file and we assert structural equality against the actual export:

```ts
import { expectTypeOf } from "vitest";
import { createPeer } from "../../src/peer";

type ExpectedCreatePeer = (opts: {
  callId: string;
  role: "caller" | "callee";
  signalingUrl: string;
}) => {
  pc: RTCPeerConnection;
  localStream: MediaStream;
  remoteStream$: Observable<MediaStream>;
  hangup(): void;
};

expectTypeOf(createPeer).toEqualTypeOf<ExpectedCreatePeer>();
```

If someone renames a field (e.g. `remoteStream$` → `remoteStreams$`), this
fails at `tsc --noEmit` time, before any integration test runs.

**2. `remoteStream$` Observable emits in expected order**
File: `packages/rtc/test/contract/remote-stream-observable.test.ts`

Use a hand-rolled `FakeRTCPeerConnection` that lets the test manually fire
`ontrack` events. Assertions:

- Before any `ontrack` fires, `remoteStream$` has emitted zero values.
- When `ontrack` fires with `event.streams[0] = streamA`, the Observable
  emits `streamA` exactly once.
- When `ontrack` fires a second time with the same stream reference,
  the Observable does NOT re-emit (dedup by stream id — prevents the
  double-audio-element bug on the consumer side).
- On `hangup()`, the Observable completes (consumers doing
  `remoteStream$.subscribe` need to be able to use `takeUntil(hangup)`
  patterns cleanly).
- The Observable is cold in the sense that late subscribers get the most
  recent stream (BehaviorSubject semantics) — WS-14/WS-15 mount their
  `<RTCView>` / `<audio>` component after `createPeer` returns, so a
  cold Observable would race them.

The third bullet (late-subscriber semantics) is load-bearing and WS-14/15
will rely on it.

**3. Consumer-side import smoke (WS-14/WS-15 compile)**
File: `packages/rtc/test/contract/consumer-imports.test.ts`

Two tiny consumer stubs live under `packages/rtc/test/contract/consumers/`:

- `ws14-consumer.ts` — mimics iOS usage. Imports `createPeer`, wires up
  the returned `remoteStream$` to a fake `<RTCView streamURL={…}>` stub,
  calls `hangup()` on unmount.
- `ws15-consumer.ts` — mimics desktop usage. Imports `createPeer`, wires
  `remoteStream$` into a fake `<audio srcObject={…} autoPlay>` stub,
  calls `hangup()` on unmount.

The test imports both stubs and asserts (a) they type-check under strict
mode, (b) calling them with `createPeerMock` produces no runtime errors.
If we break the export shape, the consumer stubs fail to compile and the
test fails at `tsc --noEmit`.

This is cheap insurance that "we didn't notice we broke our consumers"
never happens. Both consumers are ~20 lines; maintenance cost is trivial.

**4. `SignalingMsg` parser regression — producer side (WS-02)**
File: `packages/rtc/test/contract/signaling-msg-regression.test.ts`

See "Regression hooks" below for the mechanism. The short version: the
test imports every example in `packages/api-types/fixtures/signaling.json`
(committed by WS-02) and runs it through `routeSignalingMsg`. If WS-02
adds a new variant without updating WS-03, this test breaks.

---

## Mock contract

Per `workstreams.md` WS-03 mock contract: *"`createPeerMock({onLocalStream,
onRemoteStream})` returns fake `MediaStream` with a silent tone; WS-14/WS-15
UI work develops without real WebRTC."*

**Concrete implementation file:**
`packages/rtc/src/test-utils/createPeerMock.ts`

Published under the existing `@cactus/rtc` package. Exposed via a subpath
export `@cactus/rtc/test-utils` in `packages/rtc/package.json`:

```json
"exports": {
  ".": "./src/peer.ts",
  "./test-utils": "./src/test-utils/index.ts"
}
```

**Implementation sketch:**

```ts
// packages/rtc/src/test-utils/createPeerMock.ts
import { BehaviorSubject } from "rxjs";

export interface CreatePeerMockOpts {
  /** If true, localStream carries a 440 Hz sine at -30 dBFS (default true). */
  silentTone?: boolean;
  /** Synthetic latency before remoteStream$ first emits, ms (default 50). */
  remoteStreamLatencyMs?: number;
  /** Optional pre-recorded PCM fixture to use as the remote stream's audio. */
  remoteFixturePath?: string;
}

export function createPeerMock(opts: CreatePeerMockOpts = {}) {
  const localStream = buildFakeMediaStream({
    kind: "audio",
    source: opts.silentTone !== false ? "tone-440hz" : "silence",
  });
  const remoteStream$ = new BehaviorSubject<MediaStream | null>(null);

  setTimeout(() => {
    remoteStream$.next(
      opts.remoteFixturePath
        ? buildFakeMediaStreamFromFixture(opts.remoteFixturePath)
        : buildFakeMediaStream({ kind: "audio", source: "silence" })
    );
  }, opts.remoteStreamLatencyMs ?? 50);

  const pc = buildFakeRTCPeerConnection();
  let hungUp = false;
  return {
    pc,
    localStream,
    remoteStream$: remoteStream$.asObservable().pipe(filter((s): s is MediaStream => s !== null)),
    hangup() {
      if (hungUp) return;
      hungUp = true;
      localStream.getTracks().forEach(t => t.stop());
      remoteStream$.complete();
      pc.close();
    },
  };
}
```

`buildFakeMediaStream` branches on environment:

- **Browser / Playwright:** `AudioContext` → `OscillatorNode` (440 Hz) →
  `MediaStreamAudioDestinationNode` → `.stream`. This is the path used by
  acceptance tests.
- **Node (unit / integration in Node):** polyfill via `wrtc` or
  `@roamhq/wrtc` (the maintained fork of the node-webrtc bindings) —
  build a `nonstandard.RTCAudioSource`, push synthetic PCM frames, wrap
  in a `MediaStream`. The PCM frames come from a committed WAV fixture
  so sample-level assertions downstream are deterministic.

**Usage example — WS-14 (iOS UI test):**

```ts
// apps/mobile/src/screens/InCall.test.tsx
import { createPeerMock } from "@cactus/rtc/test-utils";
import { render } from "@testing-library/react-native";
import { InCallScreen } from "./InCall";

it("renders hang-up button and remote audio element on mount", async () => {
  const peer = createPeerMock();
  jest.mock("@cactus/rtc", () => ({ createPeer: () => peer }));
  const { getByTestId } = render(<InCallScreen callId="test" peerId="bob" />);
  expect(getByTestId("hangup-button")).toBeTruthy();
  expect(getByTestId("remote-audio-view")).toBeTruthy();
  // advance mock's 50ms remote-stream latency
  await act(async () => { await new Promise(r => setTimeout(r, 60)); });
  expect(getByTestId("remote-audio-view").props.streamURL).toBeDefined();
});
```

**Usage example — WS-15 (desktop):**

```ts
// apps/desktop/src/app/call/[id]/page.test.tsx
import { createPeerMock } from "@cactus/rtc/test-utils";
import { render, screen } from "@testing-library/react";
vi.mock("@cactus/rtc", () => ({ createPeer: () => createPeerMock() }));
// ...
```

**Fixture file for "real" PCM acceptance:**
`packages/rtc/test/fixtures/sine-440hz-1s-mono-16khz.wav` — a 1-second 16 kHz
mono 16-bit PCM sine wave at -30 dBFS. Re-generatable by a committed script
`packages/rtc/test/fixtures/generate.mjs` so the binary is not mysterious.

---

## Integration tests

Two headless peers in Node exchanging real WebRTC audio through a real
signaling server. Runs under Vitest in Node, with the `@roamhq/wrtc` package
providing `RTCPeerConnection`, `MediaStream`, and the `nonstandard`
`RTCAudioSource` / `RTCAudioSink` APIs.

**1. Two-peer loopback with PCM fixture — sample-level equality**
File: `packages/rtc/test/integration/two-peer-loopback.test.ts`

Setup:

- Boot WS-02's signaling server in-process on an ephemeral port using
  Uvicorn via `python -m`. The test runner calls
  `scripts/spawn-signaling.mjs` which waits on a health-check line on
  stdout. This is the *real* signaling server from WS-02 — not a stub —
  because we want this test to break if WS-02 changes the wire format.
- Peer A (caller): `@roamhq/wrtc` `RTCPeerConnection`, local audio source =
  `nonstandard.RTCAudioSource` pushing PCM frames from the
  `sine-440hz-1s-mono-16khz.wav` fixture at 10ms-frame cadence.
- Peer B (callee): `@roamhq/wrtc` `RTCPeerConnection`, `ontrack` handler
  attaches a `nonstandard.RTCAudioSink` that collects every PCM frame
  into a buffer.
- Both peers use `createPeer({...})` from WS-03 — we do not reimplement
  the offer/answer flow in the test. That way the integration test
  exercises `createPeer` end-to-end.

Flow:

- Peer A joins `/signaling/e2e-test` first (sends nothing yet).
- Peer B joins. Peer A sees `peer_joined` → starts offer.
- Wait for ICE `connected` on both sides (timeout 10s; if the machine is
  blocking UDP we fail loudly, not silently).
- Peer A feeds fixture PCM for 1.0s of audio (100 × 10ms frames).
- Peer B accumulates received PCM. After A stops pushing, wait 500ms for
  jitter-buffer drain.
- `hangup()` both sides.

Assertions (no "sounds right"):

- Peer B received ≥ 95 frames (some frame loss acceptable; 100% would
  require bit-exact transport which WebRTC doesn't guarantee over Opus).
- **Cross-correlation** between the fixture signal and the received
  signal (after aligning for a known one-frame delay + Opus group
  delay, ~20ms) is ≥ 0.85. We're tolerant of Opus's lossy encoding but
  the sine structure must survive or something is fundamentally wrong.
  Helper: `packages/rtc/test/fixtures/xcorr.mjs` (pure-JS discrete
  cross-correlation, ~20 lines).
- Dominant frequency of received signal, measured by a simple
  Goertzel filter at 440 Hz vs neighboring bins, is highest at the 440 Hz
  bin (confirms we received the sine not noise).
- `hangup()` on both peers cleanly completes the `remoteStream$`
  observable (reusing the assertion from the unit tests, now against
  the real implementation).

Runtime budget: <15s. If this grows past 30s we move it to a separate
`test:integration:slow` target so it doesn't bottleneck CI.

**2. Hang-up cleanup end-to-end**
File: `packages/rtc/test/integration/hangup.test.ts`

Same two-peer setup; after 100ms, caller calls `hangup()`. Assert:

- The signaling WebSocket on the caller side closes with code 1000.
- The callee's `remoteStream$` completes.
- Both `pc.iceConnectionState` transition to `"closed"` within 1s.
- No `UnhandledPromiseRejection` in either process (node test runner
  fails on these by default).

**3. Early-ICE race**
File: `packages/rtc/test/integration/early-ice.test.ts`

Construct the race deliberately: peer B joins, sends ICE candidates with
an artificial 50ms delay BEFORE sending its answer. The `IceCandidateQueue`
from the unit tests should buffer them and flush after setRemoteDescription.
Assert ICE eventually reaches `"connected"`.

---

## Acceptance test

The PRD CP1 dry-run line is: *"Open two desktop tabs at `localhost:3000/call/test`,
exchange clean 30s audio via stub signaling server."* Rewritten autonomously:

**1. Desktop: two-Chrome-tabs 30-second audio test (Playwright)**
File: `packages/rtc/test/acceptance/two-tabs-30s.spec.ts`

Single command: `pnpm --filter @cactus/rtc test:acceptance`.

Runtime: Playwright orchestrates two Chromium contexts pointed at a running
`apps/desktop` dev server + the real WS-02 signaling server. Playwright
contexts are launched with the **fake media device** flags so there is no
microphone-attached requirement on the CI host:

```ts
const browser = await chromium.launch({
  args: [
    "--use-fake-ui-for-media-stream",
    "--use-fake-device-for-media-stream",
    "--use-file-for-fake-audio-capture=/abs/path/to/sine-440hz-30s-mono-16khz.wav",
    "--autoplay-policy=no-user-gesture-required",
  ],
});
```

Per Chromium docs, `--use-file-for-fake-audio-capture` wires the fake audio
device to a WAV file (must be 16 kHz mono or the flag warns and falls back).
This replaces "speak into the mic" with a deterministic signal source in
every Chromium process Playwright launches. No "speak into the phone"
instruction anywhere in the test.

Flow:

- Context A navigates to `http://localhost:3000/call/accept-test?role=caller`.
- Context B navigates to `http://localhost:3000/call/accept-test?role=callee`.
- Wait on a `data-ice-connected="true"` attribute on both pages' in-call
  root element. The in-call screen sets that attribute on
  `pc.oniceconnectionstatechange === "connected"`.
- Instead of a wall-clock 30s wait, the callee page evaluates in-browser JS
  that taps the remote `MediaStream` via a `MediaStreamAudioSourceNode`
  → `AudioWorkletNode` PCM capture. It accumulates received PCM for 30s
  and posts it back via `page.exposeBinding("pcmChunk", …)`.
- After the 30s capture, the test computes cross-correlation between the
  captured PCM and the source WAV, asserts ≥ 0.80 (slightly looser than
  the node-loopback bar because the full browser stack adds a bit more
  latency jitter / Opus quirk).
- Assert the session carried zero `iceConnectionState === "failed"`
  transitions during the 30s window (intermittent failure would quietly
  reduce the correlation and hide a transport bug).
- Assert the signaling WebSocket frames logged by the server match the
  happy-path sequence: `peer_count(1) → peer_count(2) → offer → answer →
  ≥1 ice → peer_left`. The `offer` and `answer` must each appear exactly
  once (a double `offer` would indicate the `onnegotiationneeded` double-fire
  regression called out in the research file).
- Caller tab closes. Assert callee's `peer_left` arrived and hang-up
  cleanup ran (no leaked `RTCPeerConnection`, `localStream` tracks all
  `readyState === "ended"`).

Runtime budget: ~45s including startup.

**Fake-media fixture:**
`packages/rtc/test/fixtures/sine-440hz-30s-mono-16khz.wav` (re-generated
by `generate.mjs`).

**2. iOS native-module case — acceptance is "build succeeds + module loads"**

iOS UI tests cannot be autonomous in CI without a device farm. We do not
attempt device UI tests on the iPhone build. Instead, acceptance for the
iOS half of WS-03 is broken into two autonomous pieces:

**(a) Module-load smoke test**
File: `apps/mobile/test/acceptance/rtc-module-load.test.ts`

Runs under Jest in the RN / Metro test environment. The test imports the
mock-linked `react-native-webrtc` bindings and asserts:

- `require("react-native-webrtc")` returns a module with the expected
  named exports (`RTCPeerConnection`, `mediaDevices`, `RTCSessionDescription`,
  `RTCIceCandidate`, `MediaStream`, `RTCView`).
- `createPeer` from `@cactus/rtc` (imported via the RN
  Metro resolver with the React Native-targeted build) produces an object
  with the four expected keys when called with `createPeerMock` injected.

This is the "module loads" acceptance called for in the brief. It does not
boot a real peer connection because that requires native iOS.

**(b) Build smoke in CI**
Workflow: `.github/workflows/ios-build-smoke.yml` (or equivalent).

Runs `npx expo prebuild --platform ios` + `xcodebuild -workspace … -scheme
sample-app build` on a macOS runner. Pass/fail is compilation. This catches:

- `react-native-webrtc` version drift vs `@config-plugins/react-native-webrtc`.
- Missing `NSMicrophoneUsageDescription` in `Info.plist` (the config plugin
  should add it; a missing entry would fail App Store validation but also
  silently disables mic at runtime).
- `UIBackgroundModes = [audio, voip]` present (linted by a committed
  script `scripts/check-info-plist.mjs` — the script fails if either
  string is missing from the compiled `Info.plist`).
- Podfile minimum iOS 12.0 and bitcode disabled.

**(c) Optional: Detox + simulator + fake media (flagged but not required)**

For teams that want a stronger autonomy signal than "module loads", Detox
on an iOS simulator can run the in-call screen against the same stub
signaling server used by the desktop acceptance test. Fake media on the
simulator side comes from setting the simulator's audio input to "None" and
having `createPeer` detect `__DEV__ && expo-constants.isIosSimulator` and
substitute `createPeerMock` — this keeps the UI test autonomous without
needing a real mic. **We do not ship Detox as part of the WS-03 deliverable**
(it's a day of setup that conflicts with the CP1 date, and the build-smoke
+ module-load pair satisfies the brief's "we can't run iOS UI tests
without a device in CI" acknowledgement). Noted here for WS-14/WS-15 to
pick up if they want screen-level autonomy. We do NOT use Maestro —
Maestro's YAML-driven flows don't give us sample-level audio assertions,
and the brief's non-negotiable constraint is "known PCM test signals +
cross-correlation assertions".

**Single command.** `pnpm -r test:acceptance` runs the desktop Playwright
acceptance + the iOS module-load smoke. The iOS build smoke runs in CI as
its own workflow because `xcodebuild` only runs on macOS runners; the CI
job is named `ws-03-ios-build-smoke` so it can be required as a merge gate.

---

## Regression hooks

Non-negotiable constraint 2: *"when WS-02 changes `SignalingMsg`, WS-03's
signaling parser tests fail loudly."*

Mechanism:

**1. Fixture file owned by WS-02, consumed by WS-03**
Path: `packages/api-types/fixtures/signaling.json`

WS-02 commits one example of every `SignalingMsg` variant. The file has
the shape:

```json
{
  "offer": {"type":"offer","sdp":"v=0\r\no=- 0 0 IN IP4 0.0.0.0\r\n…"},
  "answer": {"type":"answer","sdp":"v=0\r\no=- 0 0 IN IP4 0.0.0.0\r\n…"},
  "ice":   {"type":"ice","candidate":{"candidate":"candidate:…","sdpMid":"0","sdpMLineIndex":0}},
  "peer_count": {"type":"peer_count","count":2},
  "peer_joined": {"type":"peer_joined"},
  "peer_left":   {"type":"peer_left"}
}
```

**2. Contract test `signaling-msg-regression.test.ts` (above)**

Iterates over every variant in `SignalingMsg` (derived from the Zod schema
via `z.infer` + the union's discriminator key) and asserts each has a
corresponding entry in `signaling.json`. If WS-02 adds a new variant to
the union without updating the fixture, this test fails loudly with the
message:

> Signaling variant `<new_type>` exists in the TS union but is missing
> from `signaling.json`. WS-02 owners must add an example. WS-03 parser
> may also need a new branch in `routeSignalingMsg`.

And a separate assertion: every fixture entry parses cleanly through
`SignalingMsgSchema.parse()` AND routes cleanly through
`routeSignalingMsg`. If WS-02 changes `peer_count` from `count: 1|2` to
`count: number`, the parser's `count` narrowing fails and this test
catches it before integration.

**3. Exhaustiveness guard**

Inside `routeSignalingMsg`, the default branch is
`const _exhaustive: never = msg;` — `tsc` fails at compile time if WS-02
adds a new variant without WS-03 updating the switch. The runtime test
above is belt-and-suspenders; the TS exhaustiveness check is the primary
mechanism.

**4. Additional regression hooks WS-03 owes:**

- **Integration test uses the real WS-02 server**, not a stub. So any
  WS-02 change that breaks the wire format (field renames, enum additions
  that are now required) breaks the two-peer loopback test.
- **Acceptance test ingests server frame logs** and asserts the happy-path
  sequence `peer_count(1) → peer_count(2) → offer → answer → ≥1 ice →
  peer_left`. If WS-02 renames `peer_count` to `peer_num`, the log
  matcher fails.
- **Consumer-side contract test** (WS-14/WS-15 import stubs) breaks if
  the exported type from `createPeer` changes, catching regressions that
  would otherwise only surface at WS-14/15 merge time.

---

## Autonomy notes

**The user's #1 worry: "speak into the mic" tests.** Explicit mitigation at
every layer.

- **Unit tests:** no media at all. Pure functions (`validateCreatePeerOpts`,
  `teardownPeer`, `routeSignalingMsg`, `IceCandidateQueue`). Zero
  microphone, zero audio fixture needed.
- **Contract tests:** no media beyond the `MediaStream` type. Type-only
  tests, plus a `FakeRTCPeerConnection` that fires synthetic `ontrack`
  events with stub `MediaStream` objects. No mic, no speaker.
- **Mock contract `createPeerMock`:** uses Web Audio API
  `OscillatorNode` → `MediaStreamAudioDestinationNode` to synthesize a
  440 Hz tone in-browser / Playwright. In Node, `@roamhq/wrtc`'s
  `nonstandard.RTCAudioSource` pushes PCM frames read from a committed
  WAV fixture (`sine-440hz-1s-mono-16khz.wav`). **No `getUserMedia`
  prompt ever shows up. No microphone on the host machine is touched.**
  If someone runs the test suite on a laptop that has no mic, every test
  still passes.
- **Integration tests (Node):** two `@roamhq/wrtc` peers. Source audio is
  a committed WAV fixture piped through `RTCAudioSource`, sink is
  `RTCAudioSink` accumulating PCM frames. Audio assertions are **sample-level
  cross-correlation** + **Goertzel 440 Hz bin check**, not "listened to
  it" or "sounds right". The cross-correlation lower bound (≥ 0.85) is
  calibrated against a no-op pass-through run and is tight enough to
  catch Opus-profile regressions while lenient enough to tolerate
  expected lossy-codec drift.
- **Acceptance test (Playwright):** two Chromium contexts, launched with
  `--use-fake-device-for-media-stream` + `--use-file-for-fake-audio-capture=<WAV>`.
  Per Chromium's documented dev flags, this pipes the WAV file into
  `getUserMedia()` as if it were the mic — every `RTCPeerConnection`
  sending from that tab emits the fixture's audio. The callee tab taps
  the remote `MediaStream` via `MediaStreamAudioSourceNode` →
  `AudioWorkletNode` that extracts Int16 PCM, posts it back to Node via
  Playwright's `exposeBinding`. Cross-correlation runs in Node on the
  collected PCM vs the source WAV, same assertion as the integration
  test but slightly looser (≥ 0.80). **No prompt to speak. No human in
  the loop. Single command (`pnpm --filter @cactus/rtc test:acceptance`).**
- **iOS device UI tests: acknowledged as not autonomous in CI.** We do
  not attempt them. The autonomous substitutes are (a) module-load smoke
  in the RN / Metro Jest environment and (b) `expo prebuild` + `xcodebuild`
  on a macOS CI runner. Together they cover "build succeeds + module
  loads" which is the brief's explicit acceptance bar for the iOS native
  piece. Detox + simulator + fake media is noted as an option for teams
  wanting more signal, but not on the WS-03 critical path. **Maestro is
  not used** — its flow-based model doesn't support the sample-level
  audio assertions the autonomy constraint demands.

**Web Audio plumbing details, for reference when implementing:**

The "WAV fixture piped via BufferSourceNode to a MediaStreamTrackGenerator"
pattern from the brief is one viable shape. We use a near-equivalent that
works across more Chromium versions: `AudioContext.decodeAudioData(wav)` →
`AudioBufferSourceNode` → `MediaStreamAudioDestinationNode.stream` (exposes
a `MediaStream` with a single audio track carrying the buffer's samples).
`MediaStreamTrackGenerator` (Insertable Streams) is available on Chromium
but is behind the `EnableExperimentalWebPlatformFeatures` flag in some
channels, so we prefer `MediaStreamAudioDestinationNode` for stability.
For the fake-media-from-command-line path in Playwright, we do not need
the Web Audio detour at all — Chromium's `--use-file-for-fake-audio-capture`
handles it, and that's the path the acceptance test takes.

**What this test plan deliberately does NOT do:**

- Does not run on a physical iPhone. Physical-iPhone verification is a
  manual demo-prep step owned by whoever runs the CP1 dry-run, not a CI
  acceptance gate. The physical-iPhone steps in `plan.md`'s CP1 checklist
  (loudspeaker routing, bluetooth, mic under loudspeaker) are
  human-observation steps by construction and live outside this test
  plan.
- Does not assert audio quality subjectively. Every audio assertion is
  a number (frame count, cross-correlation coefficient, Goertzel bin
  ratio) with an explicit threshold.
- Does not depend on the demo Mac's microphone being connected. Fake
  media everywhere.
