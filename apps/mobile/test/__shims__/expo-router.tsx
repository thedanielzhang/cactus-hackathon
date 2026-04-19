/**
 * `expo-router` shim for WS-14 vitest tests.
 *
 * The real Expo Router pulls in the iOS native runtime and Metro
 * config. WS-14's tests don't need actual screen-stack navigation;
 * they need:
 *
 *   - `useRouter()` returning a stub with `push`/`back`/`replace` that
 *     records calls so tests can assert navigation targets.
 *   - `useLocalSearchParams()` returning an in-memory params bag.
 *   - `<Stack>` / `<Stack.Screen>` / `<Tabs>` / `<Link>` rendering
 *     children inertly (no native navigator).
 *   - `useFocusEffect()` running the effect callback once.
 *
 * Tests inject the params + capture nav calls via the helpers exported
 * here (`__setSearchParams`, `__getRouterCalls`, `__resetRouter`).
 */

import { type ReactNode, createElement, useEffect } from "react";

// ----------------------------------------------------------------------
// Mutable state — reset between tests.
// ----------------------------------------------------------------------

interface RouterCall {
  method: "push" | "back" | "replace" | "navigate" | "dismiss";
  href?: string;
}

let routerCalls: RouterCall[] = [];
let searchParams: Record<string, string> = {};

export function __resetRouter(): void {
  routerCalls = [];
  searchParams = {};
}

export function __getRouterCalls(): readonly RouterCall[] {
  return routerCalls.slice();
}

export function __setSearchParams(params: Record<string, string>): void {
  searchParams = { ...params };
}

// ----------------------------------------------------------------------
// Hooks
// ----------------------------------------------------------------------

export interface Router {
  push(href: string): void;
  back(): void;
  replace(href: string): void;
  navigate(href: string): void;
  dismiss(): void;
}

export function useRouter(): Router {
  return {
    push(href: string): void {
      routerCalls.push({ method: "push", href });
    },
    back(): void {
      routerCalls.push({ method: "back" });
    },
    replace(href: string): void {
      routerCalls.push({ method: "replace", href });
    },
    navigate(href: string): void {
      routerCalls.push({ method: "navigate", href });
    },
    dismiss(): void {
      routerCalls.push({ method: "dismiss" });
    },
  };
}

export function useLocalSearchParams<
  T extends Record<string, string | undefined> = Record<string, string | undefined>,
>(): T {
  return searchParams as unknown as T;
}

export function useFocusEffect(callback: () => void | (() => void)): void {
  // Run once on mount, capture cleanup like a regular effect.
  useEffect(() => {
    return callback() as void | (() => void);
  }, []);
}

// ----------------------------------------------------------------------
// Components
// ----------------------------------------------------------------------

interface ChildrenProp {
  children?: ReactNode;
  [key: string]: unknown;
}

export function StackComponent(props: ChildrenProp): JSX.Element {
  return createElement("div", { "data-testid": "expo-router-stack" }, props.children);
}

(StackComponent as unknown as { Screen: (p: ChildrenProp) => JSX.Element }).Screen = (
  p: ChildrenProp,
): JSX.Element =>
  createElement("div", { "data-testid": "expo-router-screen" }, p.children ?? null);

export const Stack = StackComponent as unknown as ((props: ChildrenProp) => JSX.Element) & {
  Screen: (props: ChildrenProp) => JSX.Element;
};

export function Tabs(props: ChildrenProp): JSX.Element {
  return createElement("div", { "data-testid": "expo-router-tabs" }, props.children);
}

(Tabs as unknown as { Screen: (p: ChildrenProp) => JSX.Element }).Screen = (
  p: ChildrenProp,
): JSX.Element =>
  createElement("div", { "data-testid": "expo-router-tab-screen" }, p.children ?? null);

interface LinkProps extends ChildrenProp {
  href?: string;
}

export function Link(props: LinkProps): JSX.Element {
  return createElement("a", { href: props.href ?? "#" }, props.children);
}

export default {
  useRouter,
  useLocalSearchParams,
  useFocusEffect,
  Stack,
  Tabs,
  Link,
};
