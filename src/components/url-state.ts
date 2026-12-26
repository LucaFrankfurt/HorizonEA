"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useSyncExternalStore, useTransition } from "react";

/**
 * Filters, sorting and similar settings live in the address bar, so that a view
 * survives a reload, the back button and being sent to a colleague.
 *
 * Changes take effect at once and normally reach the address bar right away.
 * Safari allows 100 of them in 30 seconds, so long typing is collected: after a
 * burst, one change per interval.
 *
 * Next.js cannot do two things at once here. A change of the address drops a
 * navigation that is under way, so a waiting change is written before a click or
 * Enter can start one. It also drops the data of a refresh, or loads the whole
 * page again, so while a refresh runs the address has to wait.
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
  if (refreshing) return; // `endRefresh` calls again
  clearTimeout(timer);
  const next = draft;
  draft = null;
  if (!next || next.path !== window.location.pathname) return;
  recentWrites.push(Date.now());
  // The router replaces this function to learn of changes. Before it has done so, its notes have to be kept,
  // or it could not go back to this page.
  const routerIsReady = window.history.replaceState !== History.prototype.replaceState;
  window.history.replaceState(routerIsReady ? null : window.history.state, "", addressOf(next));
}

const addressOf = ({ path, search }: { path: string; search: string }) => (search ? `?${search}` : path);

/** A click or Enter may leave the page. Going back should return to what was on the screen, also when a refresh is still running. */
function flushBeforeLeaving() {
  if (!refreshing) return flush();
  // Past the router, which would drop the refresh. The draft stays: if the page is not left, it is written properly afterwards.
  if (draft && draft.path === window.location.pathname) History.prototype.replaceState.call(window.history, window.history.state, "", addressOf(draft));
}

let refreshing = false;
let refreshTimeout: ReturnType<typeof setTimeout> | undefined;
let startRefresh: (() => void) | null = null;
/** Should the end of a refresh ever go unnoticed, the address does not wait for longer than this. */
const REFRESH_TIMEOUT_MS = 10_000;

function refresh() {
  refreshing = true;
  clearTimeout(refreshTimeout);
  refreshTimeout = setTimeout(endRefresh, REFRESH_TIMEOUT_MS);
  startRefresh?.();
}

function endRefresh() {
  if (!refreshing) return;
  refreshing = false;
  clearTimeout(refreshTimeout);
  flush();
}

/** Loads the data of the page again, e.g. after saving. Use this instead of `router.refresh()`, which gets lost when the address changes meanwhile. */
export const useRefresh = () => refresh;

/** Runs the refreshes and notices when the new data is on the screen. Has to be on every page, and outlives the dialog that asked for one. */
export function useRefreshHost() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  useEffect(() => {
    startRefresh = () => startTransition(() => router.refresh());
    return () => {
      startRefresh = null;
    };
  }, [router]);
  useEffect(() => {
    if (!pending) endRefresh();
  }, [pending]);
}

if (typeof window !== "undefined") {
  window.addEventListener("click", flushBeforeLeaving, true);
  window.addEventListener("keydown", (event) => event.key === "Enter" && flushBeforeLeaving(), true);
  // Going back or forward decides about the address; what was waiting belongs to the page before.
  window.addEventListener("popstate", () => (draft = null), true);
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
