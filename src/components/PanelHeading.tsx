"use client";

import { type ReactNode, useLayoutEffect, useRef } from "react";
import { focusPanel } from "@/lib/a11y/focus";

/** The heading of a panel. It takes the focus when the panel opens and every time `on`, what the panel is about, changes. */
export default function PanelHeading({ on, children }: { on: unknown; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  // Before the browser paints: keepFocus must find the focus already here when the previous panel goes.
  useLayoutEffect(() => focusPanel(heading.current!), [on]);
  return (
    <h2 ref={heading} tabIndex={-1} className="text-base font-semibold focus:outline-hidden">
      {children}
    </h2>
  );
}
