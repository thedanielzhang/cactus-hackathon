# Phase 2 progress

| Phase | Status      | Wall time | Notes |
|-------|-------------|-----------|-------|
| G     | done        | 22 min    | expo-calendar added; create_calendar_event LocalTool + Zod manifest; heuristic appointment trigger; auto-commit shim @ 2.5s; tsc + pod install clean |
| J     | done        | 28 min    | cloud_server rendezvous (8001) + signaling mounted; useSelfUser/IdentityPicker/IncomingCallListener; ContactsScreen POSTs /calls/start; cross-device curl + tsc clean |
| K     | done        | 19 min    | signaling WS mounted on cloud_server; webrtc-globals polyfill; createPeer wired w/ RTCView audio sink; tsc + signaling handshake clean |
| H     | done        | 14 min    | hero avatar+name+duration; tool strip; hangup ring; DebugDrawer hides TranscriptPane behind chips; tsc clean |
| I     | done        | 36 min    | cactus-react-native 1.13.1 + modelRegistry patch (int4-only); audioPipeline.ts (4s sliding windows); CactusSTT dropped; runCommitLoop reuses Gemma 4 (text-only) at synthetic 30s topic boundaries; auto-commit shim removed; pod install + tsc clean |
