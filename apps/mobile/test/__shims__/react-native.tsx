/**
 * Lightweight `react-native` shim for WS-14 vitest tests.
 *
 * Why a shim and not jest-expo / RNTL: the autonomous regression suite
 * (test-plan-design-ws-14.md §Autonomy notes) explicitly excludes the
 * Metro bundler + iOS native runtime + react-native-webrtc native module
 * from CI. WS-14's tests assert React-component behaviour: prop wiring
 * from `DispatcherState` to render output, fixture-driven FlatList rows,
 * `testID`/`accessibilityRole`/`accessibilityLabel` presence, hang-up
 * callback firing, duration formatting. Every one of those bugs is
 * reproducible against web-DOM equivalents of the RN primitives.
 *
 * The shim maps `react-native` exports to `react`-rendered web nodes:
 *   - `<View>`     → `<div>`
 *   - `<Text>`     → `<span>`
 *   - `<Pressable>`/`<TouchableOpacity>` → `<button>` (so `fireEvent.click`
 *     and `accessibilityRole="button"` line up with the host node).
 *   - `<TextInput>` → `<input>`/`<textarea>`
 *   - `<Modal>`    → conditionally-rendered `<div>`
 *   - `<ScrollView>` → `<div>` with overflow scroll. `horizontal` prop
 *     ignored (no layout assertions).
 *   - `<FlatList>` → maps `data` through `renderItem` into a `<div>`.
 *   - `<StyleSheet.create>` → identity (returns the input object).
 *
 * Accessibility props (`accessibilityRole`, `accessibilityLabel`,
 * `testID`) are forwarded to the host node via `role`, `aria-label`,
 * `data-testid` so RTL queries work without per-test bridges.
 *
 * This is a TEST-ONLY shim. Production code still imports `react-native`
 * from the real package at runtime (Metro / Expo handle that). The shim
 * is selected via `vitest.config.ts` `resolve.alias`.
 */

import {
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
  createElement,
} from "react";

// ----------------------------------------------------------------------
// Style passthrough — RN style objects flatten to inline CSS. We do
// only the minimum needed for tests that snapshot opacity / visibility.
// ----------------------------------------------------------------------

type StyleObj = Record<string, unknown> | undefined | false | null;
type StyleProp = StyleObj | StyleObj[];

function flattenStyle(style: StyleProp): Record<string, unknown> {
  if (!style) return {};
  if (Array.isArray(style)) {
    return style.reduce<Record<string, unknown>>(
      (acc, s) => ({ ...acc, ...flattenStyle(s) }),
      {},
    );
  }
  return style as Record<string, unknown>;
}

function styleToCss(style: StyleProp): Record<string, unknown> {
  // RN uses camelCase like opacity, fontSize already; React's inline
  // style accepts camelCase too — pass through with minimal massage.
  const flat = flattenStyle(style);
  const css: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(flat)) {
    css[k] = v;
  }
  return css;
}

// ----------------------------------------------------------------------
// Common prop translation: testID → data-testid, accessibilityRole →
// role, accessibilityLabel → aria-label. RN onPress → web onClick.
// ----------------------------------------------------------------------

interface CommonProps {
  testID?: string;
  accessibilityRole?: string;
  accessibilityLabel?: string;
  style?: StyleProp;
  children?: ReactNode;
  // Catch-all for arbitrary props (RN allows extras silently).
  [key: string]: unknown;
}

interface PressableProps extends CommonProps {
  onPress?: () => void;
  disabled?: boolean;
}

interface TextInputProps extends CommonProps {
  value?: string;
  onChangeText?: (s: string) => void;
  placeholder?: string;
  multiline?: boolean;
  autoCapitalize?: string;
  autoCorrect?: boolean;
}

function commonHostProps(p: CommonProps): Record<string, unknown> {
  const { testID, accessibilityRole, accessibilityLabel, style, children: _c, ...rest } = p;
  // Strip any RN-specific props that don't make sense on the DOM.
  delete (rest as { onPress?: unknown }).onPress;
  delete (rest as { onChangeText?: unknown }).onChangeText;
  delete (rest as { onValueChange?: unknown }).onValueChange;
  delete (rest as { showsHorizontalScrollIndicator?: unknown }).showsHorizontalScrollIndicator;
  delete (rest as { showsVerticalScrollIndicator?: unknown }).showsVerticalScrollIndicator;
  delete (rest as { keyboardType?: unknown }).keyboardType;
  delete (rest as { autoCapitalize?: unknown }).autoCapitalize;
  delete (rest as { autoCorrect?: unknown }).autoCorrect;
  delete (rest as { multiline?: unknown }).multiline;
  delete (rest as { numberOfLines?: unknown }).numberOfLines;
  delete (rest as { maintainVisibleContentPosition?: unknown }).maintainVisibleContentPosition;
  delete (rest as { ListEmptyComponent?: unknown }).ListEmptyComponent;
  delete (rest as { ListFooterComponent?: unknown }).ListFooterComponent;
  delete (rest as { ListHeaderComponent?: unknown }).ListHeaderComponent;
  delete (rest as { keyExtractor?: unknown }).keyExtractor;
  delete (rest as { renderItem?: unknown }).renderItem;
  delete (rest as { data?: unknown }).data;
  delete (rest as { horizontal?: unknown }).horizontal;
  delete (rest as { animationType?: unknown }).animationType;
  delete (rest as { transparent?: unknown }).transparent;
  delete (rest as { presentationStyle?: unknown }).presentationStyle;
  delete (rest as { onRequestClose?: unknown }).onRequestClose;
  delete (rest as { visible?: unknown }).visible;

  const out: Record<string, unknown> = { ...rest };
  if (testID !== undefined) out["data-testid"] = testID;
  if (accessibilityRole !== undefined) out.role = accessibilityRole;
  if (accessibilityLabel !== undefined) out["aria-label"] = accessibilityLabel;
  if (style) out.style = styleToCss(style);
  return out;
}

// ----------------------------------------------------------------------
// Components
// ----------------------------------------------------------------------

export function View(props: CommonProps): JSX.Element {
  return createElement("div", commonHostProps(props), props.children);
}

export function Text(props: CommonProps): JSX.Element {
  return createElement("span", commonHostProps(props), props.children);
}

export function ScrollView(props: CommonProps): JSX.Element {
  const hostProps = commonHostProps(props);
  hostProps.style = {
    overflow: "auto",
    ...(hostProps.style as Record<string, unknown> | undefined),
  };
  return createElement("div", hostProps, props.children);
}

export function Pressable(props: PressableProps): JSX.Element {
  const { onPress, disabled, ...common } = props;
  const hostProps = commonHostProps(common);
  hostProps.onClick = (): void => {
    if (!disabled && onPress) onPress();
  };
  if (disabled) hostProps.disabled = true;
  // If no role was set, default to button so RTL `getByRole('button')`
  // works on the bare <Pressable>.
  if (!("role" in hostProps)) hostProps.role = "button";
  return createElement("button", hostProps, props.children);
}

export const TouchableOpacity = Pressable;
export const TouchableHighlight = Pressable;

export function TextInput(props: TextInputProps): JSX.Element {
  const { value, onChangeText, placeholder, multiline, ...common } = props;
  const hostProps = commonHostProps(common);
  hostProps.value = value ?? "";
  hostProps.placeholder = placeholder ?? "";
  hostProps.onChange = (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>): void => {
    onChangeText?.(e.target.value);
  };
  return createElement(multiline ? "textarea" : "input", hostProps);
}

interface ModalProps extends CommonProps {
  visible?: boolean;
  onRequestClose?: () => void;
}

export function Modal(props: ModalProps): JSX.Element | null {
  if (!props.visible) return null;
  const hostProps = commonHostProps(props);
  return createElement("div", hostProps, props.children);
}

interface FlatListProps<T> extends CommonProps {
  data: readonly T[] | null | undefined;
  keyExtractor: (item: T, index: number) => string;
  renderItem: (info: { item: T; index: number }) => ReactNode;
  ListEmptyComponent?: ReactNode | (() => ReactNode);
  ListFooterComponent?: ReactNode | (() => ReactNode);
  ListHeaderComponent?: ReactNode | (() => ReactNode);
  maintainVisibleContentPosition?:
    | { minIndexForVisible: number; autoscrollToTopThreshold?: number }
    | undefined;
}

function renderListSlot(slot: ReactNode | (() => ReactNode) | undefined): ReactNode {
  if (slot === undefined || slot === null) return null;
  if (typeof slot === "function") return (slot as () => ReactNode)();
  return slot;
}

export function FlatList<T>(props: FlatListProps<T>): JSX.Element {
  const { data, keyExtractor, renderItem, ListEmptyComponent, ListFooterComponent, ListHeaderComponent, maintainVisibleContentPosition, ...common } = props;
  const hostProps = commonHostProps(common);
  // Surface MVCP as a data attribute so contract tests can assert it
  // is set (R-17 acceptance + test_transcript_maintainVisibleContentPosition).
  if (maintainVisibleContentPosition) {
    hostProps["data-maintain-visible-content-position"] =
      JSON.stringify(maintainVisibleContentPosition);
  }
  const items = data ?? [];
  const isEmpty = items.length === 0;
  const children = isEmpty
    ? renderListSlot(ListEmptyComponent)
    : items.map((item, index) =>
        createElement(
          "div",
          { key: keyExtractor(item, index), "data-flatlist-item": "true" },
          renderItem({ item, index }),
        ),
      );
  return createElement(
    "div",
    hostProps,
    renderListSlot(ListHeaderComponent),
    children,
    renderListSlot(ListFooterComponent),
  );
}

// ----------------------------------------------------------------------
// StyleSheet
// ----------------------------------------------------------------------

export const StyleSheet = {
  create<T extends Record<string, unknown>>(styles: T): T {
    return styles;
  },
  hairlineWidth: 1,
  flatten<T>(s: T): T {
    return s;
  },
  absoluteFillObject: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
  },
};

// ----------------------------------------------------------------------
// Misc
// ----------------------------------------------------------------------

export const Platform = { OS: "ios" as const, select: <T,>(opts: { ios?: T; default?: T }): T | undefined => opts.ios ?? opts.default };
export const Dimensions = {
  get(): { width: number; height: number } {
    return { width: 390, height: 844 };
  },
  addEventListener(): { remove(): void } {
    return { remove(): void {} };
  },
};
export const Keyboard = {
  dismiss(): void {},
};
export const Alert = {
  alert(): void {},
};

// Default export — some code does `import RN from "react-native"`.
export default {
  View,
  Text,
  Pressable,
  TouchableOpacity,
  TouchableHighlight,
  TextInput,
  Modal,
  ScrollView,
  FlatList,
  StyleSheet,
  Platform,
  Dimensions,
  Keyboard,
  Alert,
};

// Re-emit fake form types for callers that import them.
export type GestureResponderEvent = FormEvent<HTMLElement>;
