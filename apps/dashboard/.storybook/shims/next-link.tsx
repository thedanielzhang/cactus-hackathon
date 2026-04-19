// Storybook-only shim for `next/link`. Renders a plain `<a>`; the
// Playwright acceptance specs that exercise real navigation run
// against the real Next server, not Storybook.
import type { AnchorHTMLAttributes, ReactNode } from "react";

type Props = AnchorHTMLAttributes<HTMLAnchorElement> & {
  href: string;
  children?: ReactNode;
};

export default function Link({ href, children, ...rest }: Props) {
  return (
    <a href={href} {...rest}>
      {children}
    </a>
  );
}
