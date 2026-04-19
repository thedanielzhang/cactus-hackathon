# Graft progress

| Phase | Status      | Wall time | Notes |
|-------|-------------|-----------|-------|
| 0     | done        | 2 min     | sample-app baseline OK; npm install no-op + tsc clean; Podfile.lock present |
| A     | done        | 12 min    | 4 pkgs vendored; rewriter strips `.js` ext + path-rewrites; PeerHandle inlined; zod added; tsc clean |
| B     | done        | 7 min     | rn-webrtc 124 + @config-plugins/rn-webrtc@13 + expo-keep-awake 15.0.8; prebuild --clean OK; pod install OK; webrtc/cactus/keepawake all in Podfile.lock |
| C     | done        | 9 min     | InCallScreen+CallHeader+TranscriptPane+ToolPanel+useCallStore copied; ContactsScreen rewritten (no expo-router); App.tsx is a useState switcher; JSX.Element shim added for React 19; tsc clean |
| D     | done        | 14 min    | agent + lib/agent + tools copied; SttHandle/LM adapters; Dispatcher+LocalToolExecutor wired; eventSink applies locally + POSTs to cloud; mount/unmount lifecycle clean; tsc clean |
| D2    | done        | 6 min     | LOCAL_LM_MODEL → google/gemma-4-E2B-it; PREFERS_TOOL_CALLS extended; single CactusLM already from D; live `cactus run` probe deferred to user (no `-p` flag in CLI; first-launch download on iPhone validates) |
| E     | done        | 9 min     | API_BASE=192.168.1.9:8000 (en0); eventSink POSTs (from D); WS subscriber to /calls/:id/events/ws applies into dispatcher; full createPeer deferred (RN globals polyfill needed; not demo-critical) |
| F     | ready       | 1 min     | build prepared; user runs `cd voice-agents-hack/sample/sample-app && npm run ios` |

