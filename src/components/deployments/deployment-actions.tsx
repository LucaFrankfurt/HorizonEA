"use client";

import { Pencil, Plus } from "lucide-react";
import { DeleteButton } from "@/components/forms/delete-button";
import { EntityFormDialog, type Option } from "@/components/forms/entity-form";
import { appAssetFields } from "@/components/forms/fields";
import { useHasRole } from "@/components/layout/access";
import { Button } from "@/components/ui/button";
import type { ApplicationAsset } from "@/lib/db/schema";
import { isFoundLink } from "@/lib/runtime";
import type { Place } from "@/lib/runtime-view";

const ENDPOINT = "/api/application-assets";
const others = (applications: Option[], applicationId: string) => applications.filter((option) => option.value !== applicationId);

/** From the page of an application: choose the asset. */
export function AddDeployment({ applicationId, assets, applications }: { applicationId: string; assets: Option[]; applications: Option[] }) {
  return (
    <EntityFormDialog
      trigger={
        <Button variant="ghost" size="sm">
          <Plus /> Link IT asset
        </Button>
      }
      title="Add deployment"
      description="Record where this application runs: one entry for each IT asset and environment."
      fields={appAssetFields(others(applications, applicationId), { assets })}
      endpoint={ENDPOINT}
      extra={{ applicationId }}
      initial={{ architectureState: "Both" }}
      submitLabel="Add deployment"
      wide
    />
  );
}

/** From the page of an asset: choose the application. */
export function AddHostedApplication({ assetId, applications }: { assetId: string; applications: Option[] }) {
  return (
    <EntityFormDialog
      trigger={
        <Button variant="ghost" size="sm">
          <Plus /> Add
        </Button>
      }
      title="Add hosted application"
      description="Record an application that runs here: one entry for each environment."
      fields={appAssetFields(applications, { applications })}
      endpoint={ENDPOINT}
      extra={{ assetId }}
      initial={{ architectureState: "Both" }}
      submitLabel="Add deployment"
      wide
    />
  );
}

/** Edit and remove what somebody has entered, or add to what a connection has found. */
export function PlaceActions({ place, links, applications }: { place: Place; links: ApplicationAsset[]; applications: Option[] }) {
  const canEdit = useHasRole("editor");
  const { application, asset, environment } = place;
  if (!asset || !canEdit) return null;
  const name = `${application.name} on ${asset.name}`;
  const fields = appAssetFields(others(applications, application.id));
  const own = links.filter(({ id }) => id === place.linkId || place.furtherLinkIds?.includes(id));
  if (!own.length) {
    return (
      <EntityFormDialog
        trigger={
          <Button variant="ghost" size="icon-sm" title={`Add details to ${name}`} aria-label={`Add details to ${name} (${environment})`}>
            <Pencil className="text-muted-foreground" />
          </Button>
        }
        title="Add details"
        description={`A connection has found ${name}. Enter only what it cannot know.`}
        fields={fields}
        endpoint={ENDPOINT}
        extra={{ applicationId: application.id, assetId: asset.id }}
        initial={{ environment, architectureState: "Both" }}
        submitLabel="Save"
        wide
      />
    );
  }
  return (
    <span className="flex flex-col items-end">
      {own.length > 1 && (
        <span className="text-xs text-muted-foreground" title="These entries are about the same place, for example because the IT asset has another environment now. Complete the one you keep, and delete the others.">
          {own.length} entries: keep one
        </span>
      )}
      {own.map((link) => {
        const entry = own.length > 1 ? (link.environment ? `for ${link.environment}` : isFoundLink(link) ? "by a connection" : "as the asset") : null;
        const which = entry ? `${environment}, entered ${entry}` : environment;
        // The link of a connection names no environment. What somebody says about it is about the one in which it was found.
        const foundElsewhere = !link.environment && environment !== asset.environment ? { environment } : undefined;
        return (
          <span key={link.id} className="flex items-center">
            {entry && <span className="pr-1 text-xs">Entered {entry}</span>}
            <EntityFormDialog
              trigger={
                <Button variant="ghost" size="icon-sm" title={`Edit ${name}`} aria-label={`Edit ${name} (${which})`}>
                  <Pencil className="text-muted-foreground" />
                </Button>
              }
              title={`Edit ${name}`}
              description={place.found ? "A connection has found this place as well. It leaves alone what you enter here." : undefined}
              fields={fields}
              endpoint={ENDPOINT}
              recordId={link.id}
              extra={foundElsewhere}
              initial={{ ...link, ...foundElsewhere }}
              wide
            />
            <DeleteButton
              url={`${ENDPOINT}/${link.id}`}
              name={`deployment of ${name} (${which})`}
              consequence={place.found ? "A connection finds this place, so it stays in the list. Only what was entered about it is removed." : undefined}
              compact
            />
          </span>
        );
      })}
    </span>
  );
}
