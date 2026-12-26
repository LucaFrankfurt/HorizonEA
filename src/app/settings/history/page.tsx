import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import { HistoryList } from "@/components/history/history-list";
import { EmptyState, PageHeader, SubNav } from "@/components/layout/page-header";
import { SETTINGS_TABS } from "@/components/settings/tabs";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input, Label, NativeSelect } from "@/components/ui/input";
import { ApiError } from "@/lib/api/errors";
import { nounOf } from "@/lib/api/nouns";
import { IMPORT_ORDER, RESOURCES } from "@/lib/api/resources";
import { listHistory, listPeople, parseHistoryQuery } from "@/lib/audit";
import { pagePrincipal } from "@/lib/auth/page";
import { hasRole } from "@/lib/auth/principal";
import { getDb } from "@/lib/db/client";
import { ACTION_META, AUDIT_ACTIONS } from "@/lib/history-labels";
import { pluralize } from "@/lib/utils";

export const metadata: Metadata = { title: "Change history" };

type Params = Record<string, string>;
const PATH = "/settings/history";
const COLLECTIONS = IMPORT_ORDER.map((key) => ({ value: RESOURCES[key].slug, label: nounOf(key)[0].toUpperCase() + nounOf(key).slice(1) }));

/** What a wrong filter in a link is about; everything the form sends is valid. */
async function load(params: Params) {
  // Consequences only fill the list, unless someone looks for exactly those: the entry of the cause counts them.
  const all = ["collection", "record", "change"].some((name) => params[name]);
  try {
    return await listHistory(await getDb(), parseHistoryQuery(Object.entries({ ...(all ? {} : { cascaded: "false" }), ...params })));
  } catch (error) {
    if (error instanceof ApiError && error.issues) return Object.entries(error.issues).map(([field, issue]) => (field === "_" ? issue : `${field}: ${issue}`));
    throw error;
  }
}

function Filter({ label, name, children }: { label: string; name: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`filter-${name}`}>{label}</Label>
      {children}
    </div>
  );
}

function Choice({ name, label, params, options }: { name: string; label: string; params: Params; options: { value: string; label: string }[] }) {
  return (
    <Filter name={name} label={label}>
      <NativeSelect id={`filter-${name}`} name={name} defaultValue={params[name] ?? ""}>
        <option value="">All</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </NativeSelect>
    </Filter>
  );
}

export default async function HistoryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const viewer = await pagePrincipal();
  const params = Object.fromEntries(Object.entries(await searchParams).flatMap(([name, value]) => (value ? [[name, String(value)]] : []))) as Params;
  const [result, people] = await Promise.all([load(params), listPeople(await getDb())]);
  const { cursor, ...filters } = params;
  const linkTo = (more: Params) => `${PATH}?${new URLSearchParams({ ...filters, ...more })}`;

  return (
    <>
      <PageHeader title="Settings" description="Who changed what and when. Deleted records can be restored from here.">
        <div className="overflow-x-auto whitespace-nowrap scrollbar-thin">
          <SubNav items={SETTINGS_TABS.filter((tab) => hasRole(viewer, tab.role))} active={PATH} />
        </div>
      </PageHeader>

      {/* The key gives the fields their new default values after "Reset". */}
      <Form key={JSON.stringify(filters)} action={PATH} className="mb-4 grid grid-cols-2 items-end gap-3 md:grid-cols-4 xl:grid-cols-7">
        <Filter name="q" label="Record name">
          <Input id="filter-q" name="q" type="search" defaultValue={params.q} placeholder="Contains…" />
        </Filter>
        <Choice name="collection" label="Type" params={params} options={COLLECTIONS} />
        <Choice name="action" label="Change" params={params} options={AUDIT_ACTIONS.map((value) => ({ value, label: ACTION_META[value].label }))} />
        <Choice name="person" label="Person" params={params} options={people.map((name) => ({ value: name, label: name }))} />
        <Filter name="from" label="From (UTC)">
          <Input id="filter-from" name="from" type="date" defaultValue={params.from} />
        </Filter>
        <Filter name="to" label="To (UTC)">
          <Input id="filter-to" name="to" type="date" defaultValue={params.to} />
        </Filter>
        {params.record && <input type="hidden" name="record" value={params.record} />}
        <div className="col-span-2 flex gap-2 md:col-span-1">
          <Button type="submit">Filter</Button>
          {Object.keys(filters).length > 0 && (
            <Button asChild variant="outline">
              <Link href={PATH}>Reset</Link>
            </Button>
          )}
        </div>
      </Form>

      {Array.isArray(result) ? (
        <EmptyState title="These filters do not work" description={result.join(". ")} />
      ) : result.total === 0 ? (
        <EmptyState title="No changes found" description={Object.keys(filters).length ? "Nothing matches these filters." : "Changes appear here as soon as someone adds, edits or deletes a record."} />
      ) : (
        <Card>
          <CardContent className="pt-5">
            <p className="mb-4 text-sm text-muted-foreground">
              {pluralize(result.total, "change")}
              {params.change ? " made in one step" : params.record ? " of one record and what belongs to it" : ""}, newest first
            </p>
            <HistoryList entries={result.entries} canRestore={hasRole(viewer, "editor")} />
          </CardContent>
        </Card>
      )}

      {!Array.isArray(result) && (cursor || result.nextCursor) && (
        <nav aria-label="Pages" className="mt-4 flex justify-between gap-2">
          {cursor ? (
            <Button asChild variant="outline" size="sm">
              <Link href={linkTo({})}>← Newest</Link>
            </Button>
          ) : (
            <span />
          )}
          {result.nextCursor && (
            <Button asChild variant="outline" size="sm">
              <Link href={linkTo({ cursor: String(result.nextCursor) })}>Older →</Link>
            </Button>
          )}
        </nav>
      )}
    </>
  );
}
