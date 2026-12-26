import type { Metadata } from "next";
import { ImportExportPanel, type CollectionInfo } from "@/components/import-export/import-export-panel";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { IMPORT_ORDER, RESOURCES } from "@/lib/api/resources";
import { pagePrincipal } from "@/lib/auth/page";
import { hasRole } from "@/lib/auth/principal";
import { loadModel } from "@/lib/data/model";
import { demoResetAllowed, replaceImportAllowed } from "@/lib/env";
import { csvColumns } from "@/lib/import-export";
import { rowsOf } from "@/lib/mcp/lookup";

export const metadata: Metadata = { title: "Import / Export" };

export default async function ImportExportPage() {
  const [model, principal] = await Promise.all([loadModel(), pagePrincipal()]);
  const isAdmin = hasRole(principal, "admin");
  const collections: CollectionInfo[] = IMPORT_ORDER.map((key) => ({
    key,
    slug: RESOURCES[key].slug,
    label: RESOURCES[key].label,
    count: rowsOf(model, key).length,
    columns: csvColumns(key),
  }));

  return (
    <>
      <PageHeader title="Import / Export" description="Bulk backup, reporting and integration via JSON and CSV." />
      <ImportExportPanel
        collections={collections}
        allowImport={hasRole(principal, "editor")}
        allowReplace={isAdmin && replaceImportAllowed()}
        allowReset={isAdmin && demoResetAllowed()}
      />
      <Card className="mt-4">
        <CardHeader>
          <CardTitle>REST API</CardTitle>
          <CardDescription>
            Described for tools and code generators in the{" "}
            <a href="/api/openapi.json" target="_blank" className="font-medium text-primary underline-offset-4 hover:underline">
              OpenAPI document
            </a>
            . Lists take filters, <code>sort</code>, <code>limit</code> and <code>offset</code>.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-x-8 gap-y-1 font-mono text-xs text-muted-foreground lg:grid-cols-2">
          {IMPORT_ORDER.map((k) => (
            <p key={k}>
              GET · POST /api/{RESOURCES[k].slug} &nbsp;|&nbsp; GET · PATCH · DELETE /api/{RESOURCES[k].slug}/:id
            </p>
          ))}
          <p>GET /api/export · GET /api/export/:collection?format=csv|json</p>
          <p>POST /api/import (multipart or JSON, mode=merge|replace, dryRun, confirmDelete)</p>
          <p>GET /api/dashboard · GET /api/impact · GET /api/health</p>
          <p>POST /api/demo-data[?empty=1]</p>
        </CardContent>
      </Card>
    </>
  );
}
