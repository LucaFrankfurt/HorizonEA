"use client";

import { KeyRound, Loader2, Pencil, UserCheck, UserPlus, UserX } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { DeleteButton } from "@/components/forms/delete-button";
import { EntityFormDialog, type FieldDef } from "@/components/forms/entity-form";
import { Button } from "@/components/ui/button";
import { useRefresh } from "@/components/url-state";
import type { VisibleUser } from "@/lib/auth/users";
import { api } from "@/lib/client-api";
import { ROLE_OPTIONS } from "./roles";

const profileFields = (roleHelp?: string): FieldDef[] => [
  { name: "name", label: "Name", required: true },
  { name: "email", label: "E-mail address", required: true },
  { name: "role", label: "Role", type: "select", required: true, options: ROLE_OPTIONS, full: true, help: roleHelp },
];

export function AddUserButton({ withSso }: { withSso: boolean }) {
  return (
    <EntityFormDialog
      trigger={
        <Button>
          <UserPlus /> Add user
        </Button>
      }
      title="Add user"
      description={withSso ? "Everybody who uses single sign-on gets an account at the first sign-in. Add people here to choose their role in advance, or to give them a password." : undefined}
      fields={[
        ...profileFields(),
        {
          name: "password",
          label: "Initial password",
          required: !withSso,
          full: true,
          help: `At least 8 characters. Hand it over in a safe way: it is not shown again.${withSso ? " Leave it empty for people who use single sign-on." : ""}`,
        },
      ]}
      endpoint="/api/users"
      submitLabel="Add user"
    />
  );
}

export function UserActions({ user, roleFromSso, withSso }: { user: VisibleUser; roleFromSso: boolean; withSso: boolean }) {
  const refresh = useRefresh();
  const [busy, setBusy] = useState(false);

  async function setActive(active: boolean) {
    setBusy(true);
    try {
      await api("PATCH", `/api/users/${user.id}`, { active });
      toast.success(active ? `${user.name} can sign in again` : `${user.name} is signed out and can no longer sign in`);
      refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Saving failed");
    } finally {
      setBusy(false);
    }
  }

  const toggle = `${user.active ? "Deactivate" : "Activate"} ${user.name}`;
  return (
    <span className="inline-flex">
      <EntityFormDialog
        trigger={
          <Button variant="ghost" size="icon-sm" title={`Edit ${user.name}`} aria-label={`Edit ${user.name}`}>
            <Pencil className="text-muted-foreground" />
          </Button>
        }
        title={`Edit ${user.name}`}
        fields={profileFields(roleFromSso ? "The identity provider decides the role of this account and sets it again at the next sign-in." : undefined)}
        endpoint="/api/users"
        recordId={user.id}
        initial={user}
      />
      <EntityFormDialog
        trigger={
          <Button variant="ghost" size="icon-sm" title={`Set a password for ${user.name}`} aria-label={`Set a password for ${user.name}`}>
            <KeyRound className="text-muted-foreground" />
          </Button>
        }
        title={user.hasPassword ? "Reset password" : "Set password"}
        description={`${user.name} is signed out everywhere and uses the new password from then on.`}
        fields={[{ name: "password", label: "New password", required: true, full: true, help: "At least 8 characters. Hand it over in a safe way: it is not shown again." }]}
        endpoint="/api/users"
        recordId={user.id}
        submitLabel="Set password"
      />
      <Button variant="ghost" size="icon-sm" title={toggle} aria-label={toggle} disabled={busy} onClick={() => setActive(!user.active)}>
        {busy ? <Loader2 className="animate-spin" /> : user.active ? <UserX className="text-muted-foreground" /> : <UserCheck className="text-muted-foreground" />}
      </Button>
      <DeleteButton
        url={`/api/users/${user.id}`}
        name={user.name}
        consequence={`The change history keeps the name.${withSso ? " The next single sign-on creates a new account, so deactivate people instead who must not come back." : ""}`}
        compact
      />
    </span>
  );
}
