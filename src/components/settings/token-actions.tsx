"use client";

import { Check, Copy, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { EntityFormDialog } from "@/components/forms/entity-form";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Label } from "@/components/ui/input";
import { addMonths } from "@/lib/dates";
import { ROLE_OPTIONS } from "./roles";

export function CreateTokenButton({ today }: { today: string }) {
  const [token, setToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(token!);
      setCopied(true);
    } catch {
      toast.error("Copying is not possible here. Select the token and copy it yourself"); // e.g. without HTTPS
    }
  }

  return (
    <>
      <EntityFormDialog
        trigger={
          <Button>
            <Plus /> Create token
          </Button>
        }
        title="New API token"
        fields={[
          { name: "name", label: "Name", required: true, full: true, placeholder: "e.g. Nightly CMDB import", help: "Appears in the change history as the author." },
          { name: "role", label: "Role", type: "select", required: true, options: ROLE_OPTIONS, full: true },
          { name: "expiresOn", label: "Works until", type: "date", full: true, help: "Empty = until you revoke it." },
        ]}
        endpoint="/api/tokens"
        initial={{ expiresOn: addMonths(today, 12) }}
        submitLabel="Create token"
        onSaved={(record) => {
          setCopied(false);
          setToken((record as { token?: string }).token ?? null);
        }}
      />
      <Dialog open={token !== null} onOpenChange={(open) => !open && setToken(null)}>
        <DialogContent onInteractOutside={(e) => e.preventDefault()}>
          <DialogHeader>
            <DialogTitle>Copy your new token</DialogTitle>
            <DialogDescription>This is the only time it is shown.</DialogDescription>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-1.5">
            <Label htmlFor="new-token">Token</Label>
            <div className="flex gap-2">
              <Input id="new-token" readOnly value={token ?? ""} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
              <Button type="button" variant="outline" onClick={copy}>
                {copied ? <Check /> : <Copy />} {copied ? "Copied" : "Copy"}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Send it as <code>Authorization: Bearer …</code> to the REST API or to <code>/api/mcp</code>.
            </p>
          </DialogBody>
          <DialogFooter>
            <Button onClick={() => setToken(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
