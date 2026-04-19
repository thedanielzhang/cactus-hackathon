// Storybook-only shim for `next/navigation`. The dashboard pages don't
// currently call any of these hooks (Phase 1.3 will); we stub the
// surface so imports don't break if a story author adds one.

export function useRouter() {
  return {
    push: (_href: string) => {},
    replace: (_href: string) => {},
    back: () => {},
    forward: () => {},
    refresh: () => {},
    prefetch: (_href: string) => {},
  };
}

export function usePathname() {
  return "/";
}

export function useSearchParams() {
  return new URLSearchParams();
}
