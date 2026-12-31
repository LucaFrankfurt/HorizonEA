"use client";

import { Loader2, Pencil, Plus, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { DeleteButton } from "@/components/forms/delete-button";
import { EntityFormDialog, type FieldDef } from "@/components/forms/entity-form";
import { Button } from "@/components/ui/button";
import { useRefresh } from "@/components/url-state";
import { api } from "@/lib/client-api";
import type { ConnectionDetails, ConnectionView } from "@/lib/connections/store";
import { CONNECTION_KINDS, type ConnectionKind } from "@/lib/connections/types";
import { pluralize } from "@/lib/utils";
import { KIND_LABELS } from "./labels";

const PATH = "/settings/connections";

const EXAMPLE_NAME: Record<ConnectionKind, string> = { coolify: "e.g. Production servers", github: "e.g. Product repositories", grafana: "e.g. Production traces" };

const TOKEN_HELP: Record<ConnectionKind, string> = {
  coolify: "In Coolify under Keys & Tokens → API tokens. The permission “read” is enough, unless you also read addresses (see below).",
  github: "On GitHub under Settings → Developer settings → Fine-grained tokens. Give it access to these repositories with the permission “Contents: Read-only”.",
  grafana: "In Grafana under Administration → Users and access → Service accounts: add an account with the role “Viewer”, then a token for it.",
};

/** Where the source is. For GitHub that is known, but not which of its repositories count. */
function sourceFields(kind: ConnectionKind, stored: boolean, token: FieldDef): FieldDef[] {
  if (kind === "github") {
    return [
      { name: "repositories", label: "Repositories", type: "textarea", required: true, placeholder: "acme/shop", help: "One per line, as owner/name." },
      token,
      { name: "url", label: "Address of the API", full: true, placeholder: "https://api.github.com", help: "Only for a GitHub Enterprise Server of your own. Leave blank for github.com." },
    ];
  }
  const address: FieldDef = { name: "url", label: "Address", required: true, full: true, placeholder: `https://${kind}.example.com` };
  if (kind === "grafana") return [{ ...address, help: "Grafana needs a data source of the type Tempo, to which your applications send their traces." }, token];
  return [
    address,
    token,
    {
      name: "readAddresses",
      label: "Also read addresses from environment variables",
      type: "checkbox",
      help: `Finds out which other systems your applications are really set up to call. It needs a token with the permission “read:sensitive”, which can also read passwords. HorizonEA keeps only scheme, host and port of an address. In Coolify you can limit a token to single projects.${stored ? " When you switch this off, the next read removes the addresses." : ""}`,
    },
  ];
}

function fields(kind: ConnectionKind, stored: boolean): FieldDef[] {
  const token: FieldDef = {
    name: "token",
    label: "Access token",
    type: "password",
    required: !stored,
    full: true,
    help: `${stored ? "Leave blank to keep the stored one. " : ""}${TOKEN_HELP[kind]}`,
  };
  return [
    { name: "name", label: "Name", required: true, full: true, placeholder: EXAMPLE_NAME[kind] },
    ...sourceFields(kind, stored, token),
    kind === "grafana"
      ? { name: "automatic", label: "Read every day", type: "checkbox", help: "Traces are read for the last 24 hours, so a daily read also catches rare calls. It never adds an interface by itself." }
      : { name: "automatic", label: "Read every day and apply the changes", type: "checkbox", help: "Follows what you have decided. New items always wait for a decision." },
  ];
}

/** One button for each kind, so that the form asks only for what that kind needs. */
export function AddConnection() {
  const router = useRouter();
  return CONNECTION_KINDS.map((kind) => (
    <EntityFormDialog
      key={kind}
      trigger={
        <Button size="sm">
          <Plus /> Connect {KIND_LABELS[kind]}
        </Button>
      }
      title={`New ${KIND_LABELS[kind]} connection`}
      description="It only reads. The token is stored encrypted and never shown again."
      fields={fields(kind, false)}
      endpoint="/api/connections"
      extra={{ kind }}
      submitLabel="Connect"
      onSaved={({ id }) => router.push(`${PATH}/${id}`)}
    />
  ));
}

export function ManageConnection({ connection }: { connection: ConnectionView }) {
  return (
    <>
      <EntityFormDialog
        trigger={
          <Button variant="outline" size="sm">
            <Pencil /> Edit
          </Button>
        }
        title={`Edit ${connection.name}`}
        fields={fields(connection.kind, true)}
        endpoint="/api/connections"
        recordId={connection.id}
        initial={{ ...connection, repositories: connection.repositories.join("\n") }}
      />
      <DeleteButton
        url={`/api/connections/${connection.id}`}
        name={connection.name}
        redirectTo={PATH}
        consequence="Your decisions about its items are lost. The applications, IT assets, technologies and interfaces stay, together with their links."
      />
    </>
  );
}

export function ReadButton({ id }: { id: string }) {
  const refresh = useRefresh();
  const [busy, setBusy] = useState(false);

  async function read() {
    setBusy(true);
    try {
      const { connection } = await api<ConnectionDetails>("POST", `/api/connections/${id}/read`);
      toast.success(connection.items.new ? `Done. ${pluralize(connection.items.new, "item waits", "items wait")} for a decision` : "Done. There is nothing new to decide");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Reading failed");
    } finally {
      setBusy(false);
      refresh(); // a failure is stored with the connection as well
    }
  }

  return (
    <Button size="sm" onClick={read} disabled={busy}>
      {busy ? <Loader2 className="animate-spin" /> : <RefreshCw />} {busy ? "Reading…" : "Read now"}
    </Button>
  );
}
