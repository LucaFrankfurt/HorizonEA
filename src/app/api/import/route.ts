import type { NextRequest } from "next/server";
import { readBytes } from "@/lib/api/body";
import { ApiError, assertJson, errorResponse, json } from "@/lib/api/crud";
import { assertRole } from "@/lib/auth/principal";
import { authorize } from "@/lib/auth/request";
import { getDb } from "@/lib/db/client";
import { replaceImportAllowed } from "@/lib/env";
import { importData, readCollections, readCsv, resourceBySlug } from "@/lib/import-export";
import { MAX_IMPORT_BYTES, MAX_IMPORT_MB } from "@/lib/import-limit";

const TOO_LARGE = `The import is larger than ${MAX_IMPORT_MB} MB`;
/** Room for the form around the file. */
const FORM_BYTES = 1024 * 1024;

/**
 * POST /api/import
 *
 * multipart/form-data: file (.json snapshot or .csv), resource (slug, required for CSV)
 * application/json:    records by collection, e.g. a snapshot
 *
 * Options, as form fields or query parameters:
 * mode=merge|replace, dryRun=true|false, confirmDelete=<number of records a replace import deletes>
 *
 * All-or-nothing: if any record is invalid nothing is written (HTTP 422 with a report).
 */
export async function POST(req: NextRequest) {
  try {
    const by = await authorize(req, "editor");
    const contentType = req.headers.get("content-type") ?? "";
    let form: FormData | undefined;
    let upload: File | undefined;
    let content: ArrayBuffer | Uint8Array;
    if (/^multipart\/form-data\b/i.test(contentType)) {
      const body = await readBytes(req, MAX_IMPORT_BYTES + FORM_BYTES, TOO_LARGE);
      form = await new Response(body, { headers: { "Content-Type": contentType } }).formData().catch(() => {
        throw new ApiError(400, "The upload is damaged or incomplete");
      });
      const file = form.get("file");
      if (!(file instanceof File)) throw new ApiError(400, "Missing file");
      if (file.size > MAX_IMPORT_BYTES) throw new ApiError(413, TOO_LARGE);
      upload = file;
      content = await file.arrayBuffer();
    } else {
      assertJson(req);
      content = await readBytes(req, MAX_IMPORT_BYTES, TOO_LARGE);
    }

    const option = (name: string) => form?.get(name)?.toString() ?? req.nextUrl.searchParams.get(name);
    const mode = option("mode") ?? "merge";
    const dryRun = option("dryRun") ?? "false";
    const confirmDelete = option("confirmDelete") ?? "";
    if (mode !== "merge" && mode !== "replace") throw new ApiError(400, 'mode must be "merge" or "replace"');
    // Anything unclear, such as dryRun=1, must not end in a real import.
    if (dryRun !== "true" && dryRun !== "false") throw new ApiError(400, 'dryRun must be "true" or "false"');
    if (!/^\d*$/.test(confirmDelete)) throw new ApiError(400, "confirmDelete must be a number of records");
    if (mode === "replace") {
      assertRole(by, "admin");
      if (!replaceImportAllowed()) throw new ApiError(403, "Replace imports are switched off on this instance. Set ALLOW_REPLACE_IMPORT=true to allow them");
    }

    const text = decode(content);
    const isCsv = !!upload && (upload.name.toLowerCase().endsWith(".csv") || upload.type.includes("csv"));
    const resource = isCsv ? resourceBySlug(option("resource") ?? "") : undefined;
    if (isCsv && !resource) throw new ApiError(400, "Select the collection this CSV file contains");
    const file = resource ? readCsv(resource.key, text) : readCollections(parseJson(text));
    const report = await importData(
      await getDb(),
      file,
      { mode, dryRun: dryRun === "true", confirmDelete: confirmDelete === "" ? undefined : Number(confirmDelete) },
      by,
    );
    return json(report, report.errors.length ? 422 : 200);
  } catch (error) {
    return errorResponse(error);
  }
}

/** Other encodings would import with wrong letters, e.g. for umlauts in a CSV file saved by an older Excel. */
function decode(content: ArrayBuffer | Uint8Array) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(content);
  } catch {
    throw new ApiError(400, 'The import is not UTF-8 text. In Excel, save the file as "CSV UTF-8"');
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new ApiError(400, `The import is not valid JSON: ${error instanceof Error ? error.message : error}`);
  }
}
