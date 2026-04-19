# Implementation research — Web / WebRTC

## Summary

For a hackathon P2P VOIP app, the path of least resistance is `react-native-webrtc` 124.0.7 + the Expo config plugin on iOS (Expo SDK 55+, prebuild + dev client — cannot use Expo Go), browser-native `RTCPeerConnection` on the desktop client, and a tiny FastAPI `/signaling/{call_id}` endpoint that blindly relays JSON between exactly two WebSocket peers in a room. On a single office WiFi, a public STUN server (e.g. `stun:stun.l.google.com:19302`) is enough and TURN is not needed — but if any peer is on cellular or a network that blocks UDP, calls will silently fail, so you'll want to detect and surface that explicitly. The biggest non-obvious risk is iOS audio session handling: `react-native-webrtc` manages `AVAudioSession` internally via `RTCAudioSession`, so app-level code that also sets the category/mode can deadlock the mic or drop remote audio — keep audio session config under the library's control and add `UIBackgroundModes = [audio, voip]` so the call survives screen lock.

## Per-requirement analysis

### R-01: P2P WebRTC audio (iOS ↔ iOS, iOS ↔ desktop, desktop ↔ desktop)

**Approach:**
- **iOS client:** `react-native-webrtc` **124.0.7** (tracks Chromium M124). This is the current stable line as of late 2025 / early 2026.
- **Install on Expo:** `npx expo install react-native-webrtc @config-plugins/react-native-webrtc`, add `"@config-plugins/react-native-webrtc"` to `plugins` in `app.json`, then `npx expo prebuild`. Must run in `expo-dev-client`, not Expo Go (native code).
- **Peer connection config:** single ICE server entry `{ urls: 'stun:stun.l.google.com:19302' }`. Use Unified Plan (default since 106.0.0). Add local mic track with `pc.addTrack(track, stream)`; attach remote via `ontrack`.
- **Lifecycle:** caller creates offer → `setLocalDescription` → POST via signaling → callee `setRemoteDescription` → `createAnswer` → `setLocalDescription` → send back. ICE candidates flow via `onicecandidate` both directions, added on the peer via `addIceCandidate`. Hang-up: `pc.getSenders().forEach(s => s.track?.stop()); pc.close();` and close the signaling socket.
- **Desktop:** browser-native `RTCPeerConnection` — identical API surface, no library needed. Adapter.js is optional for legacy browsers but Chrome/Safari/Firefox current versions don't need it for a hackathon.

**External references:**
- https://www.npmjs.com/package/react-native-webrtc — npm page, version/install info.
- https://github.com/react-native-webrtc/react-native-webrtc/blob/master/Documentation/iOSInstallation.md — official iOS install guide (min iOS 12.0, CocoaPods ≥1.10, Info.plist keys).
- https://github.com/react-native-webrtc/react-native-webrtc/blob/master/README.md — repo README, confirms M124 revision, Expo-Go not supported.
- https://www.npmjs.com/package/@config-plugins/react-native-webrtc — Expo config plugin docs; SDK 55 + RN-WebRTC 124.0.7 is the current pairing.
- https://github.com/expo/config-plugins/tree/main/packages/react-native-webrtc — config plugin source, shows permission plist defaults.
- https://webrtc.github.io/samples/src/content/peerconnection/audio/ — canonical audio-only two-peer sample (official WebRTC samples).
- https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Signaling_and_video_calling — MDN canonical signaling walkthrough.

**Gotchas:**
- `react-native-webrtc` **cannot run in Expo Go**; you must use a dev build (`expo-dev-client`). This means the RN sample app's "scan QR code" dev loop changes.
- Min iOS 12.0 in Podfile; bitcode must be disabled (the config plugin does this automatically).
- Info.plist must include `NSMicrophoneUsageDescription` (and `NSCameraUsageDescription` — config plugin adds both even though we only need mic).
- Add `UIBackgroundModes = [audio, voip]` to keep the call alive if the user locks the screen. Without this, iOS kills the audio pipeline within seconds.
- Unified Plan is the only mode since 106.0.0 — if any tutorial you find uses `createOffer({offerToReceiveAudio: true})` boolean flags, that's the old Plan B API; use `addTransceiver('audio', {direction: 'sendrecv'})` or just `addTrack` before creating the offer.
- `onnegotiationneeded` fires asynchronously when you `addTrack` — make sure your "create offer" code lives in that handler OR that you only addTrack once and then explicitly createOffer. Double-firing is a common hang-up source.
- **Don't manually call `setRemoteDescription` before you have the remote SDP** — candidates arrive before answer sometimes; queue them or use "perfect negotiation" pattern if you see ordering issues.
- For an MVP you can skip perfect negotiation (both peers are cooperating, one is clearly the caller).

**Open questions:**
- Does the Cactus STT pipeline on iOS want a `MediaStreamTrack` or raw PCM? If it needs PCM, you'll need to tap the WebRTC audio via `RTCAudioSession`/AVAudioEngine — confirm with the VAH expert.
- Do we care about echo cancellation for speakerphone demos? Default `.voiceChat` mode handles it but trade-off is quality.

---

### R-02: FastAPI WebSocket signaling endpoint `/signaling/{call_id}`

**Approach:**
A dead-simple "two-peer room" pattern. The server is a dumb relay — it never parses SDP or ICE, it just forwards JSON messages from one peer in a room to the other.

```python
# signaling.py
from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from collections import defaultdict

router = APIRouter()
rooms: dict[str, list[WebSocket]] = defaultdict(list)

@router.websocket("/signaling/{call_id}")
async def signaling(ws: WebSocket, call_id: str):
    await ws.accept()
    rooms[call_id].append(ws)
    # Notify the new peer whether it's the first or second in the room
    await ws.send_json({"type": "peer_count", "count": len(rooms[call_id])})
    # Tell the existing peer a new peer joined (so it can start the offer flow)
    for peer in rooms[call_id]:
        if peer is not ws:
            await peer.send_json({"type": "peer_joined"})
    try:
        while True:
            msg = await ws.receive_json()
            # Blind relay to the OTHER peer in this room
            for peer in rooms[call_id]:
                if peer is not ws:
                    await peer.send_json(msg)
    except WebSocketDisconnect:
        pass
    finally:
        rooms[call_id].remove(ws)
        if not rooms[call_id]:
            del rooms[call_id]
        else:
            for peer in rooms[call_id]:
                await peer.send_json({"type": "peer_left"})
```

Client-side convention: messages are `{type: "offer" | "answer" | "ice", sdp?: ..., candidate?: ...}`. Caller initiates when it sees `peer_joined` (or `peer_count: 2` on connect).

For call-state events (R-12: `ringing` / `connected` / `ended`), add a separate event bus that the signaling handler emits to — don't conflate the relay channel with the event store.

**External references:**
- https://dev.to/wassafshahzad/building-real-time-communication-harnessing-webrtc-with-fastapi-part-3-wrapping-every-thing-up-35fb — DEV Community tutorial with full `MeetingManager`/room pattern (blog post; pattern is sound but I'd trim it for two-peer case). Flagged as blog.
- https://fastapi.tiangolo.com/advanced/websockets/ — official FastAPI WebSocket docs. (Search didn't surface but is canonical — if not accessible, use starlette's WebSocket docs.)
- https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Signaling_and_video_calling — MDN shows the canonical message shapes (`offer`, `answer`, `new-ice-candidate`).
- https://webrtc.org/getting-started/peer-connections — authoritative overview of the offer/answer dance.

**Gotchas:**
- **FastAPI WebSockets are not reconnect-aware.** If the WS drops mid-call (e.g. desktop sleep), your signaling state is gone. For a hackathon this is fine because the ICE connection is direct peer-to-peer — the signaling channel can die after `connected` without breaking audio.
- Watch out for the **race where one peer sends ICE candidates before the other has called `setRemoteDescription(offer)`** — the receiver must queue early candidates. This is a client-side concern but the relay must not drop them.
- If you enable CORS on FastAPI, remember WebSockets bypass CORS headers in most browsers — but your same-origin policy on the desktop client still matters. For a hackathon, serve the Next.js desktop client from a different port and use `wss://<same-host>:<port>/signaling/...` with no CORS config needed.
- Use `websocket.receive_json()` and `send_json()` rather than text — simpler, and FastAPI handles it.
- If you use a reverse proxy (nginx) at any point, you must enable WebSocket upgrade headers.

**Open questions:**
- Do we want `call_id` to be pre-allocated by a REST endpoint (caller POSTs to `/calls` first, gets an ID, then connects) or ad-hoc (any string works)? Pre-allocated is cleaner for R-12's event store keying; ad-hoc is fine for CP1.
- How does the callee know a call is ringing? For a hackathon, the simplest answer is that both clients open the WebSocket on the same `call_id` — but that means someone (the dashboard? a push?) has to tell the callee which `call_id` to connect to. If no push infra, the callee can long-poll a REST endpoint or the caller can trigger a pre-existing long-lived "presence" WebSocket.

---

### R-18 (partial): Desktop parity client (browser `RTCPeerConnection`)

**Approach:**
- Pure browser-native `RTCPeerConnection` in a Next.js page. No library dependency.
- `getUserMedia({audio: true, video: false})` → addTrack on pc → createOffer / setLocalDescription → send via WS → on answer receive, setRemoteDescription.
- Remote audio: attach `event.streams[0]` from `ontrack` to a hidden `<audio autoPlay />` element. **You MUST have a DOM element consume the stream** — modern browsers won't play audio from a MediaStream that isn't attached to a media element.
- ICE config mirrors iOS: `{iceServers: [{urls: 'stun:stun.l.google.com:19302'}]}`.
- Same message protocol as iOS side — the signaling endpoint doesn't care who's who.

**External references:**
- https://webrtc.github.io/samples/src/content/peerconnection/pc1/ — canonical same-page two-peer sample (read source for the exact API sequence).
- https://webrtc.github.io/samples/src/content/peerconnection/audio/ — audio-only variant with codec picker.
- https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Signaling_and_video_calling — MDN's two-page signaling walkthrough; use as the reference implementation to mirror.
- https://webrtc.org/getting-started/peer-connections — WebRTC.org official quickstart.

**Gotchas:**
- **`getUserMedia` requires secure context** (HTTPS or `localhost`). During dev, `http://localhost:3000` works. On LAN IPs like `http://192.168.x.x:3000` it will **silently fail** on Chrome. For cross-machine desktop testing either (a) stay on localhost with port-forwarding, (b) set up `mkcert` for a local cert, or (c) add the IP to Chrome's "insecure origins treated as secure" flag per browser.
- Safari has historically been stricter about autoplay — ensure user gesture (button click) before `getUserMedia` + before attaching remote stream.
- Don't forget `playsinline` on `<audio>` element for iOS Safari (desktop-browser-on-iPad scenario).
- Strict Mode in React 18 will mount effects twice — peer connections created in `useEffect` without cleanup will double up. Wrap the pc creation in a `useRef` and only instantiate once.

**Open questions:**
- Will two desktop tabs on the same machine actually produce useful audio (echo)? For demos, mute one side's speaker or use headphones.
- Does browser `RTCPeerConnection` Unified Plan interop cleanly with `react-native-webrtc` 124? Empirically yes, both are Unified Plan only in current versions, but worth a 10-minute interop smoke test.

---

## Notes for tech lead

**Decisions I'd make without further research:**
1. **STUN only, no TURN.** PRD §6 is explicit. Use `stun:stun.l.google.com:19302` as the single server. On same office WiFi, ICE will typically resolve to host (LAN) candidates and bypass STUN entirely anyway — the STUN server is only needed if one peer somehow can't see the other directly. If you're worried about the Google STUN going down on demo day, add `stun:stun.cloudflare.com:3478` as a second entry.
2. **Version pinning:** `react-native-webrtc@124.0.7`, `@config-plugins/react-native-webrtc@latest`, Expo SDK 55. Don't try to jump to a newer minor version mid-hackathon.
3. **Signaling server:** keep it in the same FastAPI app as the rest of R-12/R-13/R-14. One router file, one WebSocket endpoint, ~50 lines. Don't over-engineer with message validation Pydantic schemas for CP1 — blindly relay JSON.
4. **Audio session on iOS:** let `react-native-webrtc` own `AVAudioSession`. Don't call `AVAudioSession.sharedInstance().setCategory(...)` from your own code. If you need to integrate CallKit later, wire `CXProviderDelegate` → `RTCAudioSession.sharedInstance().audioSessionDidActivate/Deactivate` as the iOS install guide describes. For CP1 you can skip CallKit entirely.
5. **iOS background:** add to `Info.plist` (or via config plugin's `infoPlist` option):
   ```xml
   <key>UIBackgroundModes</key>
   <array><string>audio</string><string>voip</string></array>
   ```

**Risks worth calling out explicitly:**
- **Expo Go breaks the moment you add `react-native-webrtc`.** The team needs to adopt `expo-dev-client` workflow day 1. This is a known friction point that can burn hours if discovered late.
- **Browser HTTPS requirement for mic.** Plan to test desktop-desktop on `localhost` only, OR invest 30 minutes in `mkcert` early.
- **Race on first-connect:** if both peers connect to `/signaling/{call_id}` at the same time, neither knows which should be caller. The `peer_count` message in the sample code above solves this — "if you're peer #1, wait; if you're peer #2, send offer."
- **Cross-origin WebSocket from Next.js dev server (port 3000) to FastAPI (port 8000)** is fine — WS doesn't enforce CORS — but if you proxy through Next.js's `rewrites`, make sure `ws://` upgrade is preserved.

**Things I didn't research but the tech lead should:**
- iOS-side integration between `react-native-webrtc`'s audio session and the Cactus STT input pipeline (VAH territory).
- Whether the RN sample app's existing build config is already on Expo SDK 55 — if not, upgrading that is a separate cost.
- Dashboard (Next.js) package layout for code-sharing with RN (monorepo / workspace) — orthogonal to WebRTC.
