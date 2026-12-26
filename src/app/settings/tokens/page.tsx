import type { Metadata } from "next";
import { DeleteButton } from "@/components/forms/delete-button";
import { EmptyState } from "@/components/layout/page-header";
import { AdminPage } from "@/components/settings/admin-page";
import { RoleBadge } from "@/components/settings/role-badge";
import { CreateTokenButton } from "@/components/settings/token-actions";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { pagePrincipal } from "@/lib/auth/page";
import { hasRole } from "@/lib/auth/principal";
import { listTokens } from "@/lib/auth/tokens";
import { addDays, formatDate, todayISO } from "@/lib/dates";
import { getDb } from "@/lib/db/client";

export const metadata: Metadata = { title: "API tokens" };

const day = (date: Date) => date.toISOString().slice(0, 10);

export default async function TokensPage() {
  const principal = await pagePrincipal();
  const tokens = hasRole(principal, "admin") ? await listTokens(await getDb()) : [];
  const today = todayISO();
  return (
    <AdminPage
      principal={principal}
      tab="/settings/tokens"
      description="For scripts and AI assistants that use the REST API or /api/mcp. A token belongs to no person: it keeps working when its creator leaves."
      actions={<CreateTokenButton today={today} />}
    >
      {tokens.length === 0 ? (
        <EmptyState title="No API tokens yet" description="Create one for each script or assistant, so that you can revoke it alone and recognise its changes in the history." />
      ) : (
        <Card>
          <Table>
            <THead>
              <TR className="hover:bg-transparent">
                <TH>Name</TH>
                <TH>Role</TH>
                <TH>Created</TH>
                <TH>Last used</TH>
                <TH>Works until</TH>
                <TH className="text-right">Revoke</TH>
              </TR>
            </THead>
            <TBody>
              {tokens.map((token) => {
                // `expiresAt` is the midnight after the last day.
                const lastDay = token.expiresAt && addDays(day(token.expiresAt), -1);
                return (
                  <TR key={token.id}>
                    <TD>
                      <span className="block font-medium">{token.name}</span>
                      <code className="text-xs text-muted-foreground">{token.prefix}…</code>
                    </TD>
                    <TD>
                      <RoleBadge role={token.role} />
                    </TD>
                    <TD className="whitespace-nowrap text-muted-foreground">
                      {formatDate(day(token.createdAt))}
                      {token.createdBy && ` by ${token.createdBy}`}
                    </TD>
                    <TD className="whitespace-nowrap text-muted-foreground">{token.lastUsedAt ? formatDate(day(token.lastUsedAt)) : "Never"}</TD>
                    <TD className="whitespace-nowrap">
                      {lastDay && lastDay < today ? <Badge tone="red">Expired {formatDate(lastDay)}</Badge> : <span className="text-muted-foreground">{formatDate(lastDay, "No end date")}</span>}
                    </TD>
                    <TD className="text-right">
                      <DeleteButton url={`/api/tokens/${token.id}`} name={token.name} consequence="Whoever uses this token loses access at once." compact />
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </Card>
      )}
    </AdminPage>
  );
}
