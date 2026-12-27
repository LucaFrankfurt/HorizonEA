"use client";

import { useSyncExternalStore } from "react";
import type { Drafts } from "@/lib/connections/drafts";

/**
 * Decisions that are not saved yet are kept in this tab, so that a link, the back
 * button or a reload does not lose them. Where the browser refuses to store
 * anything, they last until the page is loaded again.
 */
const NONE: Drafts = {};
const drafts = new Map<string, Drafts>();
const listeners = new Set<() => void>();
const keyOf = (connectionId: string) => `horizon-decisions:${connectionId}`;

function read(connectionId: string): Drafts {
  let kept = drafts.get(connectionId);
  if (!kept) {
    try {
      kept = JSON.parse(sessionStorage.getItem(keyOf(connectionId)) ?? "{}") as Drafts;
    } catch {
      kept = NONE;
    }
    drafts.set(connectionId, kept);
  }
  return kept;
}

function write(connectionId: string, next: Drafts) {
  drafts.set(connectionId, next);
  listeners.forEach((listener) => listener());
  try {
    if (Object.keys(next).length) sessionStorage.setItem(keyOf(connectionId), JSON.stringify(next));
    else sessionStorage.removeItem(keyOf(connectionId));
  } catch {
    // No storage, or it is full.
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Like useState. The server knows no drafts, so they appear right after the page has loaded. */
export function useStoredDrafts(connectionId: string): [Drafts, (change: (all: Drafts) => Drafts) => void] {
  const stored = useSyncExternalStore(subscribe, () => read(connectionId), () => NONE);
  return [stored, (change) => write(connectionId, change(read(connectionId)))];
}
