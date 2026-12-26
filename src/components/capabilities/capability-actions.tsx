"use client";

import { Pencil, Plus } from "lucide-react";
import { DeleteButton } from "@/components/forms/delete-button";
import { EntityFormDialog, type Option } from "@/components/forms/entity-form";
import { appCapabilityFields, capabilityFields } from "@/components/forms/fields";
import { Button } from "@/components/ui/button";
import type { ApplicationCapability } from "@/lib/db/schema";

/** `parentId` preselects where the new capability belongs. */
export function NewCapabilityButton({ parents, parentId, label = "New capability", size }: { parents: Option[]; parentId?: string; label?: string; size?: "sm" }) {
  return (
    <EntityFormDialog
      trigger={
        <Button size={size} variant={size ? "outline" : undefined}>
          <Plus /> {label}
        </Button>
      }
      title="New capability"
      fields={capabilityFields(parents)}
      endpoint="/api/capabilities"
      initial={{ parentId }}
    />
  );
}

export function CapabilityHeaderActions({ capability, parents }: { capability: { id: string; name: string; revision: number }; parents: Option[] }) {
  return (
    <>
      <EntityFormDialog
        trigger={
          <Button variant="outline" size="sm">
            <Pencil /> Edit
          </Button>
        }
        title={`Edit ${capability.name}`}
        fields={capabilityFields(parents)}
        endpoint="/api/capabilities"
        recordId={capability.id}
        initial={capability}
      />
      <DeleteButton
        url={`/api/capabilities/${capability.id}`}
        name={capability.name}
        redirectTo="/capabilities"
        consequence="Its links to applications are removed. Capabilities below it move to the top level."
      />
    </>
  );
}

/** Adds a link from the application or from the capability side, whichever is fixed. */
export function AddSupportButton({ applicationId, capabilityId, options }: { applicationId?: string; capabilityId?: string; options: Option[] }) {
  return (
    <EntityFormDialog
      trigger={
        <Button variant="outline" size="sm">
          <Plus /> {applicationId ? "Capability" : "Application"}
        </Button>
      }
      title={applicationId ? "Add capability" : "Add application"}
      fields={appCapabilityFields(applicationId ? { capabilities: options } : { applications: options })}
      endpoint="/api/application-capabilities"
      extra={applicationId ? { applicationId } : { capabilityId }}
    />
  );
}

export function SupportActions({ link, name }: { link: ApplicationCapability; name: string }) {
  return (
    <span className="flex items-center">
      <EntityFormDialog
        trigger={
          <Button variant="ghost" size="icon-sm" title={`Edit ${name}`} aria-label={`Edit ${name}`}>
            <Pencil className="text-muted-foreground" />
          </Button>
        }
        title={`Edit ${name}`}
        fields={appCapabilityFields()}
        endpoint="/api/application-capabilities"
        recordId={link.id}
        initial={link}
      />
      <DeleteButton url={`/api/application-capabilities/${link.id}`} name={name} compact />
    </span>
  );
}
