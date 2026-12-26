"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useSyncExternalStore } from "react";

/**
 * Filters, sorting and similar settings live in the address bar, so that a view
 * survives a reload, the back button and being sent to a colleague.
 *
 * Changes take effect at once and normally reach the address bar right away.
 * Safari allows 100 of them in 30 seconds, so long typing is collected: after a
 * burst, one change per interval. Next.js drops a navigation that is under way
 * when the address changes, so a waiting change is written before a click or
 * Enter can start one.
 */
const WRITE_INTERVAL_MS = 400;
const BURST = 10;

let draft: { path: string; search: string } | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let recentWrites: number[] = [];
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

const read = () => (draft && draft.path === window.location.pathname ? draft.search : window.location.search.slice(1));

function write(search: string) {
  draft = { path: window.location.pathname, search };
  notify();
  clearTimeout(timer);
  const now = Date.now();
  recentWrites = recentWrites.filter((at) => at > now - BURST * WRITE_INTERVAL_MS);
  if (recentWrites.length < BURST) flush();
  else timer = setTimeout(flush, WRITE_INTERVAL_MS);
}

function flush() {
  clearTimeout(timer);
  const next = draft;
  draft = null;
  if (!next || next.path !== window.location.pathname) return;
  recentWrites.push(Date.now());
  // The router replaces this function to learn of changes. Before it has done so, its notes have to be kept,
  // or it could not go back to this page.
  const routerIsReady = window.history.replaceState !== History.prototype.replaceState;
  window.history.replaceState(routerIsReady ? null : window.history.state, "", next.search ? `?${next.search}` : next.path);
  repeatRefresh();
}

/** A refresh takes a moment. For this long after the last one, a change of the address may have cancelled it. */
const REFRESH_MS = 10_000;
const REPEAT_DELAY_MS = 300;
let lastRefresh: { at: number; run: () => void } | null = null;
let repeatTimer: ReturnType<typeof setTimeout> | undefined;

/** Next.js drops a refresh that is under way when the address changes, and the page would go on showing old data. */
function repeatRefresh() {
  if (!lastRefresh || Date.now() - lastRefresh.at > REFRESH_MS) return;
  clearTimeout(repeatTimer);
  repeatTimer = setTimeout(lastRefresh.run, REPEAT_DELAY_MS);
}

/** Loads the data of the page again, e.g. after saving. Use this instead of `router.refresh()`, see `repeatRefresh`. */
export function useRefresh(): () => void {
  const router = useRouter();
  return useCallback(function run() {
    lastRefresh = { at: Date.now(), run };
    router.refresh();
  }, [router]);
}

if (typeof window !== "undefined") {
  window.addEventListener("click", flush, true);
  window.addEventListener("keydown", (event) => event.key === "Enter" && flush(), true);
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
