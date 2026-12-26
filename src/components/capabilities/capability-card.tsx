import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { capabilityPath } from "@/lib/capabilities";
import type { LoadedModel } from "@/lib/data/portfolio";
import { capabilityOptions } from "@/lib/data/options";
import type { Application } from "@/lib/db/schema";
import { AddSupportButton, SupportActions } from "./capability-actions";

/** Business capabilities an application supports. */
export function CapabilityCard({ app, model }: { app: Application; model: Pick<LoadedModel, "capabilities" | "applicationCapabilities"> }) {
  const links = model.applicationCapabilities.filter((l) => l.applicationId === app.id);
  const linked = new Set(links.map((l) => l.capabilityId));
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between">
        <div className="flex flex-col gap-1">
          <CardTitle>Capabilities</CardTitle>
          <CardDescription>What the business does with this application.</CardDescription>
        </div>
        <AddSupportButton applicationId={app.id} options={capabilityOptions(model.capabilities.filter((c) => !linked.has(c.id)))} />
      </CardHeader>
      <CardContent>
        {links.length === 0 ? (
          <p className="text-sm text-muted-foreground">Not linked to a capability.</p>
        ) : (
          <ul className="flex flex-col divide-y">
            {links.map((link) => {
              const path = capabilityPath(model.capabilities, link.capabilityId);
              const own = path.at(-1)!;
              return (
                <li key={link.id} className="flex items-center justify-between gap-3 py-2">
                  <span className="min-w-0">
                    <Link href={`/capabilities/${own.id}`} className="text-sm font-medium hover:text-primary hover:underline">
                      {own.name}
                    </Link>
                    <span className="block text-xs text-muted-foreground">
                      {[path.slice(0, -1).map((c) => c.name).join(" › "), `${link.supportLevel} support`, link.notes].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  <SupportActions link={link} name={own.name} />
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
