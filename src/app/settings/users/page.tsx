import type { Metadata } from "next";
import { EmptyState } from "@/components/layout/page-header";
import { AdminPage } from "@/components/settings/admin-page";
import { AddUserButton, UserActions } from "@/components/settings/user-actions";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { RoleBadge } from "@/components/settings/role-badge";
import { authSettings } from "@/lib/auth/config";
import { pagePrincipal } from "@/lib/auth/page";
import { hasRole } from "@/lib/auth/principal";
import { listUsers, type VisibleUser } from "@/lib/auth/users";
import { formatDate } from "@/lib/dates";
import { getDb } from "@/lib/db/client";

export const metadata: Metadata = { title: "Users" };

const signsInWith = (user: VisibleUser) => [user.hasSso && "Single sign-on", user.hasPassword && "Password"].filter(Boolean).join(", ") || "Waits for the first sign-in";

export default async function UsersPage() {
  const principal = await pagePrincipal();
  const settings = authSettings();
  const accounts = settings.mode === "accounts" ? settings : null;
  const google = accounts?.oidc?.google;
  // With Google, people from outside its allowed domains do not come back by themselves.
  const anybodyJoins = !!accounts?.oidc && (!google || google.allowedDomains.length > 0);
  const users = accounts && hasRole(principal, "admin") ? await listUsers(await getDb()) : [];
  return (
    <AdminPage
      principal={principal}
      tab="/settings/users"
      description="Viewers read, editors change records, admins also replace or reset all data and manage users and tokens."
      actions={accounts && <AddUserButton withSso={!!accounts.oidc} google={google} />}
    >
      {!accounts ? (
        <EmptyState
          title="User accounts are switched off"
          description="Everybody shares one login with all rights. Set ADMIN_EMAIL and ADMIN_PASSWORD, or the GOOGLE_… variables to sign in with Google, or the OIDC_… variables for another single sign-on, and restart the app to give each person an account and a role."
        />
      ) : (
        <Card>
          <Table>
            <THead>
              <TR className="hover:bg-transparent">
                <TH>Name</TH>
                <TH>Role</TH>
                <TH>Signs in with</TH>
                <TH>Last sign-in</TH>
                <TH>Status</TH>
                <TH className="text-right">Actions</TH>
              </TR>
            </THead>
            <TBody>
              {users.map((user) => (
                <TR key={user.id}>
                  <TD>
                    <span className="block font-medium">
                      {user.name}
                      {user.id === principal.id && <span className="font-normal text-muted-foreground"> (you)</span>}
                    </span>
                    <span className="text-xs text-muted-foreground">{user.email}</span>
                  </TD>
                  <TD>
                    <RoleBadge role={user.role} />
                  </TD>
                  <TD className="text-muted-foreground">{signsInWith(user)}</TD>
                  <TD className="tabular whitespace-nowrap text-muted-foreground">{formatDate(user.lastLoginAt?.toISOString().slice(0, 10), "Never")}</TD>
                  <TD>
                    <Badge tone={user.active ? "green" : "gray"}>{user.active ? "Active" : "Deactivated"}</Badge>
                  </TD>
                  <TD className="text-right">
                    <UserActions user={user} roleFromSso={user.hasSso && !!accounts.oidc?.roleClaim} anybodyJoins={anybodyJoins} />
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
          {users.length === 0 && <p className="px-5 py-8 text-center text-sm text-muted-foreground">Nobody has signed in yet.</p>}
        </Card>
      )}
    </AdminPage>
  );
}
