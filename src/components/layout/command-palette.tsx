"use client";

import { Loader2, Search } from "lucide-react";
import { useTheme } from "next-themes";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { Dialog as D } from "radix-ui";
import { useViewMode } from "@/components/layout/view-mode";
import { api } from "@/lib/client-api";
import type { SearchHit } from "@/lib/data/search";
import { VIEW_MODES } from "@/lib/delta";
import { cn } from "@/lib/utils";

interface Entry {
  id: string;
  group: string;
  label: string;
  detail?: string;
  run: () => void;
}

/** Search across all records plus frequent commands. Opens with Ctrl/Cmd+K or the button in the header. */
export function CommandPalette({ pages }: { pages: { href: string; label: string }[] }) {
  const router = useRouter();
  const { setMode } = useViewMode();
  const { setTheme, resolvedTheme } = useTheme();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [found, setFound] = useState<{ query: string; hits: SearchHit[]; error?: string }>({ query: "", hits: [] });
  /** Enter was pressed before the results were there. */
  const waiting = useRef(false);
  /** The selected entry was picked with the arrow keys or the mouse, so Enter means exactly this one. */
  const picked = useRef(false);
  const firstCommand = useRef<Entry | undefined>(undefined);
  const text = query.trim();
  const loading = open && !!text && found.query !== text;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "k" || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
      event.preventDefault();
      waiting.current = false;
      setOpen((value) => !value);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!open || !text) return;
    let current = true;
    const timer = setTimeout(() => {
      api<{ hits: SearchHit[] }>("GET", `/api/search?q=${encodeURIComponent(text)}`)
        .then(({ hits }) => {
          if (!current) return;
          setFound({ query: text, hits });
          if (!waiting.current) return;
          waiting.current = false;
          const run = hits.length ? () => router.push(hits[0].href) : firstCommand.current?.run;
          if (!run) return;
          setOpen(false);
          run();
        })
        .catch((error: Error) => {
          if (!current) return;
          waiting.current = false;
          setFound({ query: text, hits: [], error: error.message });
        });
    }, 150);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [open, text, router]);

  const go = (href: string) => () => router.push(href);
  const commands: Entry[] = [
    ...pages.map((page) => ({ id: `page:${page.href}`, group: "Go to", label: page.label, run: go(page.href) })),
    ...VIEW_MODES.map((mode) => ({ id: `mode:${mode.value}`, group: "Show", label: mode.label, run: () => setMode(mode.value) })),
    { id: "theme", group: "Show", label: resolvedTheme === "dark" ? "Light theme" : "Dark theme", run: () => setTheme(resolvedTheme === "dark" ? "light" : "dark") },
  ].filter((entry) => text.toLowerCase().split(/\s+/).every((word) => entry.label.toLowerCase().includes(word)));
  useEffect(() => {
    firstCommand.current = commands[0];
  });
  const hits: Entry[] = text ? found.hits.map((hit) => ({ id: `${hit.type}:${hit.id}`, group: hit.type, label: hit.name, detail: hit.detail, run: go(hit.href) })) : [];
  const entries = [...hits, ...commands];
  const selected = Math.min(active, entries.length - 1);

  function choose(entry: Entry | undefined) {
    if (!entry) return;
    waiting.current = false;
    setOpen(false);
    entry.run();
  }
  function onKeyDown(event: React.KeyboardEvent) {
    const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (move && entries.length) {
      event.preventDefault();
      const next = (selected + move + entries.length) % entries.length;
      setActive(next);
      picked.current = true;
      document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (loading && !picked.current) waiting.current = true; // what is on the screen belongs to the text before
      else choose(entries[selected]);
    }
  }

  return (
    <D.Root
      open={open}
      onOpenChange={(next) => {
        waiting.current = false;
        picked.current = false;
        setOpen(next);
        setQuery("");
        setActive(0);
      }}
    >
      <D.Trigger className="flex h-8 items-center gap-2 rounded-lg border bg-muted/50 px-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:w-48">
        <Search className="size-4" />
        <span className="sr-only sm:not-sr-only">Search</span>
        <kbd aria-hidden className="ml-auto hidden rounded border bg-card px-1 font-sans text-[10px] sm:inline">Ctrl K</kbd>
      </D.Trigger>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[1px]" />
        <D.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-[10dvh] z-50 flex max-h-[75dvh] w-[calc(100vw-2rem)] max-w-xl -translate-x-1/2 flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-xl outline-none"
        >
          <D.Title className="sr-only">Search and commands</D.Title>
          <div className="flex items-center gap-2 border-b px-4">
            {loading ? <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" /> : <Search className="size-4 shrink-0 text-muted-foreground" />}
            <input
              value={query}
              onChange={(e) => {
                waiting.current = false;
                picked.current = false;
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={onKeyDown}
              maxLength={200}
              placeholder="Search applications, interfaces, data objects…"
              className="h-12 w-full bg-transparent text-base outline-none placeholder:text-muted-foreground"
              role="combobox"
              aria-label="Search and commands"
              aria-expanded={entries.length > 0}
              aria-controls={listId}
              aria-activedescendant={entries.length ? `${listId}-${selected}` : undefined}
              aria-autocomplete="list"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <div id={listId} role="listbox" aria-label="Results" aria-busy={loading} className={cn("overflow-y-auto p-2", loading && "opacity-60")}>
            {entries.map((entry, i) => (
              <div key={entry.id} role="presentation">
                {entry.group !== entries[i - 1]?.group && (
                  <p role="presentation" className="px-2 pb-1 pt-2 text-xs font-medium text-muted-foreground">
                    {entry.group}
                  </p>
                )}
                <div
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === selected}
                  onClick={() => choose(entry)}
                  onMouseMove={() => {
                    setActive(i);
                    picked.current = true;
                  }}
                  className={cn("flex cursor-pointer items-baseline justify-between gap-3 rounded-md px-2 py-2 text-sm", i === selected && "bg-accent")}
                >
                  <span className="min-w-0 truncate font-medium">{entry.label}</span>
                  {entry.detail && <span className="max-w-[50%] shrink-0 truncate text-xs text-muted-foreground">{entry.detail}</span>}
                </div>
              </div>
            ))}
          </div>
          <p role="status" className={cn("px-4 pb-3 text-sm text-muted-foreground", (loading || hits.length > 0 || !text) && "sr-only")}>
            {loading ? "Searching" : found.error ? found.error : text ? `${hits.length || "No"} records found` : ""}
          </p>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
