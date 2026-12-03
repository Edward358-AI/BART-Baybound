"use client";

import { Moon, Sun } from "lucide-react";
import { flushSync } from "react-dom";

import { IconButton } from "@/components/ui/Button";
import { applyResolvedTheme, usePreferences } from "@/lib/preferences";

/** One-click dark/light switch with a 500ms crossfade (DESIGN.md §10.1). */
export function ThemeToggle() {
  const { resolvedTheme, setThemeMode } = usePreferences();
  const next = resolvedTheme === "light" ? "dark" : "light";

  const toggle = () => {
    const swap = () => {
      // The view transition snapshots the page right after this returns, so the new theme
      // must already be on the DOM rather than waiting for React's effect.
      applyResolvedTheme(next);
      flushSync(() => setThemeMode(next));
    };
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced || typeof document.startViewTransition !== "function") {
      swap();
      return;
    }
    document.startViewTransition(swap);
  };

  return (
    <IconButton aria-label={`Switch to ${next} theme`} onClick={toggle}>
      {resolvedTheme === "light" ? (
        <Sun size={20} strokeWidth={1.5} />
      ) : (
        <Moon size={20} strokeWidth={1.5} />
      )}
    </IconButton>
  );
}
