"use client";

import { Check, Copy, KeyRound, Loader2, Pause, Pencil, Play, Plus, Send } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { DeleteButton } from "@/components/forms/delete-button";
import { EntityFormDialog, type FieldDef, type Option } from "@/components/forms/entity-form";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/client-api";
import type { DeliveryView, WebhookView } from "@/lib/webhook-admin";

const fields = (events: Option[]): FieldDef[] => [
  { name: "name", label: "Name", required: true, full: true, placeholder: "e.g. CMDB sync" },
  { name: "url", label: "Address", required: true, full: true, placeholder: "https://…", help: "Receives a POST request with JSON for every event." },
  { name: "events", label: "Events", type: "select", options: [{ value: "", label: "All events" }, ...events], full: true },
];

/** Shown once after the secret was generated; the server never returns it again. */
function SecretDialog({ secret, onClose }: { secret: string | null; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <Dialog open={!!secret} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Signing secret</DialogTitle>
          <DialogDescription>Copy it now, it is not shown again. The receiver uses it to check that an event really comes from HorizonEA.</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex gap-2">
          <Input readOnly value={secret ?? ""} aria-label="Signing secret" className="font-mono text-xs" onFocus={(e) => e.target.select()} />
          <Button
            variant="outline"
            onClick={async () => {
              // Not available on pages without HTTPS; the field can be copied by hand there.
              const done = await navigator.clipboard?.writeText(secret ?? "").then(() => true, () => false);
              if (done) setCopied(true);
              else toast.error("Copying is not possible here. Select the text and copy it.");
            }}
          >
            {copied ? <Check /> : <Copy />} {copied ? "Copied" : "Copy"}
          </Button>
        </DialogBody>
        <DialogFooter>
          <Button
            onClick={() => {
              setCopied(false);
              onClose();
            }}
          >
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function AddWebhook({ events }: { events: Option[] }) {
  const [secret, setSecret] = useState<string | null>(null);
  return (
    <>
      <EntityFormDialog
        trigger={
          <Button size="sm">
            <Plus /> Add webhook
          </Button>
        }
        title="New webhook"
        description="The signing secret is generated and shown after you create it."
        fields={fields(events)}
        endpoint="/api/webhooks"
        onSaved={(hook) => setSecret((hook as { id: string; secret: string }).secret)}
      />
      <SecretDialog secret={secret} onClose={() => setSecret(null)} />
    </>
  );
}

export function WebhookActions({ hook, events }: { hook: WebhookView; events: Option[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const url = `/api/webhooks/${hook.id}`;

  /** Runs one action at a time and refreshes the page afterwards. */
  async function run(action: string, work: () => Promise<void>) {
    setBusy(action);
    try {
      await work();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed");
    } finally {
      setBusy(null);
      router.refresh();
    }
  }
  const icon = (action: string, normal: React.ReactNode) => (busy === action ? <Loader2 className="animate-spin" /> : normal);

  return (
    <div className="flex flex-wrap gap-2">
      <Button
        variant="outline"
        size="sm"
        disabled={!!busy}
        onClick={() =>
          run("test", async () => {
            const delivery = await api<DeliveryView>("POST", `${url}/test`);
            if (delivery.status === "delivered") toast.success("Test event delivered");
            else toast.error(`Test event failed: ${delivery.lastError}`);
          })
        }
      >
        {icon("test", <Send />)} Send test
      </Button>
      <Button
        variant="outline"
        size="sm"
        disabled={!!busy}
        onClick={() =>
          run("pause", async () => {
            await api("PATCH", url, { active: !hook.active });
            toast.success(hook.active ? "Webhook paused" : "Webhook resumed");
          })
        }
      >
        {icon("pause", hook.active ? <Pause /> : <Play />)} {hook.active ? "Pause" : "Resume"}
      </Button>
      <EntityFormDialog
        trigger={
          <Button variant="outline" size="sm">
            <Pencil /> Edit
          </Button>
        }
        title={`Edit ${hook.name}`}
        fields={fields(events)}
        endpoint="/api/webhooks"
        recordId={hook.id}
        initial={{ ...hook, events: hook.events[0] ?? "" }}
      />
      <Button
        variant="outline"
        size="sm"
        disabled={!!busy}
        onClick={() => run("secret", async () => setSecret((await api<{ secret: string }>("POST", `${url}/secret`)).secret))}
      >
        {icon("secret", <KeyRound />)} New secret
      </Button>
      <DeleteButton url={url} name={hook.name} consequence="Events that are still waiting are not delivered any more." />
      <SecretDialog secret={secret} onClose={() => setSecret(null)} />
    </div>
  );
}
