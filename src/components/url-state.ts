"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useSyncExternalStore } from "react";

/**
 * Filters, sorting and similar settings live in the address bar, so that a view
 * survives a reload, the back button and being sent to a colleague.
 *
 * Changes take effect at once and reach the address bar a moment later: browsers
 * limit how often a page may change it, and typing would exceed that.
 */
const WRITE_DELAY_MS = 100;

let draft: { path: string; search: string } | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

const read = () => (draft && draft.path === window.location.pathname ? draft.search : window.location.search.slice(1));

function write(search: string) {
  draft = { path: window.location.pathname, search };
  notify();
  clearTimeout(timer);
  timer = setTimeout(() => {
    const next = draft;
    draft = null;
    if (next && next.path === window.location.pathname) window.history.replaceState(null, "", next.search ? `?${next.search}` : next.path);
  }, WRITE_DELAY_MS);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("popstate", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("popstate", listener);
  };
}

/** The current query string, without "?". */
export function useSearchString(): string {
  const params = useSearchParams();
  const search = useSyncExternalStore(subscribe, read, () => params.toString());
  // Next changes the address after rendering a navigation, so look again then.
  useEffect(notify, [params]);
  return search;
}

/** Sets query parameters; null or an empty string removes one. */
export function setUrlParams(changes: Record<string, string | null>) {
  const params = new URLSearchParams(read());
  for (const [key, value] of Object.entries(changes)) {
    if (value) params.set(key, value);
    else params.delete(key);
  }
  write(params.toString());
}

/** Like useState for a text or choice, kept in the query parameter `key`. The fallback is not written. */
export function useUrlState<T extends string = string>(key: string, fallback: T = "" as T, allowed?: readonly T[]): [T, (value: T) => void] {
  const stored = new URLSearchParams(useSearchString()).get(key) as T | null;
  const value = stored === null || (allowed && !allowed.includes(stored)) ? fallback : stored;
  const set = useCallback((next: T) => setUrlParams({ [key]: next === fallback ? null : next }), [key, fallback]);
  return [value, set];
}

/** Like useState for a checkbox, kept as 1 or 0. */
export function useUrlFlag(key: string, fallback = false): [boolean, (value: boolean) => void] {
  const [value, set] = useUrlState<"0" | "1">(key, fallback ? "1" : "0", ["0", "1"]);
  return [value === "1", useCallback((next: boolean) => set(next ? "1" : "0"), [set])];
}
