"use client";

import { CircleCheck, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useHasRole } from "@/components/layout/access";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useRefresh } from "@/components/url-state";
import { api, RequestError } from "@/lib/client-api";
import type { CompletionStep } from "@/lib/completion";

const GROUPS: CompletionStep["group"][] = ["Applications", "Technologies", "Platforms", "IT assets", "Interfaces", "Data objects", "Flows", "Run costs", "Phases"];

/** Shows what completing an initiative changes in the landscape. Single changes can be left out. */
export function CompleteInitiativeDialog({ initiative, onClose }: { initiative: { id: string; name: string } | null; onClose: () => void }) {
  return (
    <Dialog open={initiative !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent wide>{initiative && <Review key={initiative.id} initiative={initiative} onClose={onClose} />}</DialogContent>
    </Dialog>
  );
}

function Review({ initiative, onClose }: { initiative: { id: string; name: string }; onClose: () => void }) {
  const refresh = useRefresh();
  const url = `/api/initiatives/${initiative.id}/complete`;
  const [plan, setPlan] = useState<{ revision: number; steps: CompletionStep[] } | null>(null);
  /** What was ticked or unticked by hand. Kept when the changes are worked out again after a conflict. */
  const [choices, setChoices] = useState<Map<string, { ticked: boolean; id: string }>>(new Map());
  // Without the part that describes the content: a rename must not tick again what somebody has unticked.
  const nameOf = (step: CompletionStep) => step.id.slice(0, step.id.lastIndexOf(":"));
  const isAccepted = (step: CompletionStep) => {
    const choice = choices.get(nameOf(step));
    if (choice && (!choice.ticked || choice.id === step.id)) return choice.ticked;
    return !step.caution; // ticked against the caution, but it is another change now
  };
  const accepted = plan?.steps.filter(isAccepted) ?? [];
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    api<{ revision: number; steps: CompletionStep[] }>("GET", url)
      .then((result) => current && setPlan(result))
      .catch((e: Error) => current && setError(e.message));
    return () => {
      current = false;
    };
  }, [url, attempt]);

  async function complete(accept: string[]) {
    setBusy(true);
    setError(null);
    try {
      const { applied } = await api<{ applied: number }>("POST", url, { accept }, { revision: plan?.revision });
      toast.success(applied ? `${initiative.name} completed, ${applied} change${applied === 1 ? "" : "s"} applied` : `${initiative.name} completed`);
      onClose();
      refresh();
    } catch (e) {
      const refused = e instanceof RequestError && e.status < 500;
      const message = e instanceof Error ? e.message : "Completing failed";
      setError(refused ? `${message}. Nothing was changed. Check the list, then try again.` : `${message}. It is not known whether the changes were made; the list shows what is still open.`);
      if (!refused) refresh();
      setPlan(null);
      setAttempt((n) => n + 1); // show the current state again
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Complete {initiative.name}</DialogTitle>
        <DialogDescription>These changes bring the current landscape in line with the result. Untick what does not apply.</DialogDescription>
      </DialogHeader>
      <DialogBody className="flex flex-col gap-4 text-sm">
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {!plan && !error && (
          <p role="status" className="flex items-center gap-2 text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Working out the changes…
          </p>
        )}
        {plan?.steps.length === 0 && <p>The landscape already shows the result. Only the status changes.</p>}
        {GROUPS.map((group) => {
          const steps = plan?.steps.filter((step) => step.group === group) ?? [];
          if (!steps.length) return null;
          return (
            <fieldset key={group} className="flex flex-col gap-1">
              <legend className="mb-1 font-semibold">{group}</legend>
              {steps.map((step) => (
                <label key={step.id} className="flex cursor-pointer items-start gap-2.5 py-1">
                  <input type="checkbox" checked={isAccepted(step)} onChange={(e) => setChoices(new Map(choices).set(nameOf(step), { ticked: e.target.checked, id: step.id }))} className="mt-0.5 size-4 shrink-0 accent-[var(--primary)]" />
                  <span>
                    {step.text}
                    {step.caution && <span className="block text-xs text-muted-foreground">{step.caution}</span>}
                  </span>
                </label>
              ))}
            </fieldset>
          );
        })}
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        {!!plan?.steps.length && (
          <Button variant="outline" onClick={() => complete([])} disabled={busy}>
            Change only the status
          </Button>
        )}
        <Button onClick={() => complete(accepted.map((step) => step.id))} disabled={busy || !plan}>
          {busy ? <Loader2 className="animate-spin" /> : <CircleCheck />} Complete{accepted.length ? ` and apply ${accepted.length}` : ""}
        </Button>
      </DialogFooter>
    </>
  );
}

/** Opens the review; on a completed initiative it applies what is still missing. */
export function CompleteInitiativeButton({ initiative, label }: { initiative: { id: string; name: string }; label: string }) {
  const [open, setOpen] = useState(false);
  if (!useHasRole("editor")) return null;
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <CircleCheck /> {label}
      </Button>
      <CompleteInitiativeDialog initiative={open ? initiative : null} onClose={() => setOpen(false)} />
    </>
  );
}
