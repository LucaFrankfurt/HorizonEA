"use client";

import { GitCompareArrows, History, Target } from "lucide-react";
import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { setUrlParams, useRefreshHost, useSearchString } from "@/components/url-state";
import { isViewMode, VIEW_MODE_COOKIE, VIEW_MODES, type ViewMode } from "@/lib/delta";
import { cn } from "@/lib/utils";
import { VIEW_PAGES } from "./view-pages";

const ViewModeContext = createContext<{ mode: ViewMode; setMode: (mode: ViewMode) => void }>({
  mode: "as-is",
  setMode: () => {},
});

/**
 * The person's own choice lives in a cookie. Pages that depend on the state also
 * carry it in their address, and there the address wins: opening somebody's link
 * shows what they saw, without changing the own choice for other pages.
 */
export function ViewModeProvider({ initial, children }: { initial: ViewMode; children: React.ReactNode }) {
  useRefreshHost(); // this component is on every page
  const [own, setModeState] = useState<ViewMode>(initial);
  const inAddress = !!VIEW_PAGES[usePathname()]?.mode;
  const linked = new URLSearchParams(useSearchString()).get("mode") ?? undefined;
  const mode = inAddress && isViewMode(linked) ? linked : own;
  useEffect(() => {
    if (!inAddress || linked === mode) return;
    // A moment later: on the first load the router is not ready for changes of the address
    // yet, and while going back the address is already the one of the next page.
    const timer = setTimeout(() => {
      const { pathname, search } = window.location;
      if (VIEW_PAGES[pathname]?.mode && !isViewMode(new URLSearchParams(search).get("mode") ?? undefined)) setUrlParams({ mode });
    });
    return () => clearTimeout(timer);
  }, [inAddress, linked, mode]);
  const setMode = useCallback((next: ViewMode) => {
    setModeState(next);
    if (VIEW_PAGES[window.location.pathname]?.mode) setUrlParams({ mode: next });
    document.cookie = `${VIEW_MODE_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax`;
  }, []);
  return <ViewModeContext.Provider value={{ mode, setMode }}>{children}</ViewModeContext.Provider>;
}

export const useViewMode = () => useContext(ViewModeContext);

const ICONS = { "as-is": History, "to-be": Target, delta: GitCompareArrows };

/** Global As-Is / To-Be / Delta switcher (persisted in a cookie so the server renders the same state). */
export function ViewModeSwitcher({ className }: { className?: string }) {
  const { mode, setMode } = useViewMode();
  return (
    <div role="radiogroup" aria-label="Architecture state" className={cn("inline-flex rounded-lg border bg-muted p-0.5", className)}>
      {VIEW_MODES.map((m) => {
        const Icon = ICONS[m.value];
        const active = mode === m.value;
        return (
          <button
            key={m.value}
            role="radio"
            aria-checked={active}
            title={m.label}
            onClick={() => setMode(m.value)}
            className={cn(
              "inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-xs font-medium transition-colors sm:px-2.5",
              active ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="hidden size-3.5 sm:block" />
            {m.short}
          </button>
        );
      })}
    </div>
  );
}
