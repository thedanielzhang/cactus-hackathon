/**
 * R-17 In-call screen container.
 *
 * Stitches the three pure regions:
 *   1. <CallHeader>      — peer name, duration, hang-up.
 *   2. <TranscriptPane>  — utterances FlatList with MVCP.
 *   3. <ToolPanel>       — staged/committed/discarded cards.
 *
 * Data plumbing:
 *   - `state` is read from a `MockDispatcher`-style snapshotting source
 *     via `useSyncExternalStore`. The default source is a per-mount
 *     `createMockDispatcher({})` (so the screen is renderable in the
 *     real app with no wiring); tests pass a pre-seeded mock through
 *     the `dispatcher` prop to drive specific UI states.
 *   - Phase 1.2 swap: replace `dispatcher` prop with WS-09's
 *     `useDispatcherState(callId)` registry call. The shape is
 *     identical so the swap is local.
 *
 * `useKeepAwake()` (no-op on web) keeps the iOS screen alive (R-17).
 *
 * `peerDisplayName` fetched lazily from the WS-04 msw stub if not
 * supplied; falls back to the `peerId` itself if the lookup 404s.
 */

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";
import { useKeepAwake } from "expo-keep-awake";
import {
  createMockDispatcher,
  type MockDispatcher,
} from "@cactus/dispatcher/test-utils";
import type { DispatcherState } from "@cactus/dispatcher";
import { CallHeader } from "./CallHeader";
import { TranscriptPane } from "./TranscriptPane";
import { ToolPanel } from "./ToolPanel";
import { fetchPeerDisplayName } from "../../lib/peerLookup";

export interface InCallScreenProps {
  callId: string;
  peerId: string;
  /**
   * Optional pre-built mock dispatcher. Tests pass a populated mock
   * here to drive transcript + panel snapshots; production passes
   * `undefined` and the screen builds an empty dispatcher locally
   * (Phase 1.2 swaps that for `useDispatcherState(callId)`).
   */
  dispatcher?: MockDispatcher;
  /** Optional pre-resolved peer display name (skips REST lookup in tests). */
  peerDisplayName?: string;
  /** Hang-up callback. Defaults to a no-op so unit-mounting doesn't crash. */
  onHangup?: () => void;
}

function useDispatcherSnapshot(dispatcher: MockDispatcher): DispatcherState {
  return useSyncExternalStore(
    (l) => dispatcher.subscribe(l),
    () => dispatcher.getSnapshot(),
    () => dispatcher.getSnapshot(),
  );
}

export function InCallScreen(props: InCallScreenProps): JSX.Element {
  useKeepAwake();
  const { callId, peerId, peerDisplayName: providedPeerName, onHangup } = props;

  const dispatcher = useMemo(
    () => props.dispatcher ?? createMockDispatcher({}),
    [props.dispatcher],
  );
  const state = useDispatcherSnapshot(dispatcher);

  const [resolvedPeerName, setResolvedPeerName] = useState<string>(
    providedPeerName ?? peerId,
  );
  useEffect(() => {
    if (providedPeerName) return;
    let cancelled = false;
    fetchPeerDisplayName(peerId)
      .then((name) => {
        if (!cancelled && name) setResolvedPeerName(name);
      })
      .catch(() => {
        // Swallow — fallback is the peerId itself.
      });
    return () => {
      cancelled = true;
    };
  }, [peerId, providedPeerName]);

  const safeHangup = onHangup ?? ((): void => {});

  return (
    <View style={styles.container} testID="incall-screen">
      <CallHeader
        peerDisplayName={resolvedPeerName}
        onHangup={safeHangup}
        subtitle={callId}
      />
      <TranscriptPane utterances={state.utterances} />
      <ToolPanel
        staged={state.staged}
        committed={state.committed}
        discarded={state.discarded}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#111" },
});
