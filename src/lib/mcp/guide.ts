import { z } from "zod";
import { IMPORT_ORDER, RESOURCES } from "../api/resources";
import { DELTA_META } from "../delta";
import { CLASSIFICATION_DESCRIPTIONS, STANDARDIZATION_DESCRIPTIONS, STRATEGY_DESCRIPTIONS } from "../domain";
import { CRITICALITY_FACTOR, EOL_STATUS_META, SEVERITY_WEIGHT } from "../risk";
import { createSchema } from "./schemas";

type Property = { description?: string; enum?: string[]; default?: unknown };

const list = (entries: Record<string, string>) => Object.entries(entries).map(([name, text]) => `- **${name}**: ${text}`);

/** Markdown reference generated from the schemas and rule tables, so it cannot drift from the code. */
export function dataModelGuide(): string {
  const collections = IMPORT_ORDER.flatMap((key) => {
    const { properties, required = [] } = z.toJSONSchema(createSchema(key), { io: "input" }) as { properties: Record<string, Property>; required?: string[] };
    return [
      `### ${RESOURCES[key].label} (\`${RESOURCES[key].slug}\`)`,
      "",
      ...Object.entries(properties).map(([name, p]) => {
        const facts = [
          required.includes(name) ? "required" : null,
          p.enum ? `one of: ${p.enum.join(", ")}` : null,
          p.default !== undefined && p.default !== "" ? `default: ${p.default}` : null,
        ].filter(Boolean);
        return `- \`${name}\`: ${p.description}${facts.length ? ` (${facts.join("; ")})` : ""}`;
      }),
      "",
    ];
  });

  return [
    "# HorizonEA data model",
    "",
    "HorizonEA documents an application landscape, the data that flows between the applications, the technologies and IT assets they run on, and the initiatives that move all of it from the current state (As-Is) to the target state (To-Be).",
    "",
    "## Collections",
    "",
    ...collections,
    "## EOL status",
    "",
    ...list(Object.fromEntries(Object.entries(EOL_STATUS_META).map(([key, meta]) => [key, meta.label]))),
    "",
    "## Risk",
    "",
    "Findings come from the technologies an application uses, the assets it runs on (including their operating system), interfaces to retired or phased-out applications, an overdue planned EOL, and a phase-out without an open initiative. Retired applications carry no risk.",
    "",
    `Level = worst finding. Score = sum of severity weights (${Object.entries(SEVERITY_WEIGHT).map(([k, v]) => `${k} ${v}`).join(", ")}) times criticality factor (${Object.entries(CRITICALITY_FACTOR).map(([k, v]) => `${k} = ${v}`).join(", ")}).`,
    "",
    "## Impact",
    "",
    "analyze_impact follows who depends on whom over any number of steps. The caller of a Synchronous API depends on the called application. For every other integration pattern the receiver depends on the sender; with a Database Integration the owner of the database may depend on the reader as well. A bidirectional interface makes both sides depend on each other. Losing the application an interface is passed on by (viaApplication) breaks it for whoever depends on it. Applications depend on their technologies, on the assets they run on and on the application in front of them (entryApplication); assets depend on their platform. Losing an asset is certain to affect an application only when it runs there in production, and losing the entry application only when every place in production is reached through it. The environment is that of the link, or of the asset; a link that a connection has added counts for the environments the application was found in. Links with the state As-Is or To-Be count only in that landscape. The As-Is and the To-Be landscape are analysed separately, and retired applications are left out. A flow stops when one of its steps needs the start itself, or an application that goes down with the technology it uses or the asset it runs on in production: at either end, in between or because it happens in there. When a step only needs an application that is affected in another way, e.g. because it calls the start, or that only may be affected itself, the flow may be affected (certain = false).",
    "",
    "## Where applications run",
    "",
    "It is derived, not entered: a connection finds servers, environments and addresses by itself. Create an application-asset link only for what no connection knows, one per environment: leave out environment when it is that of the asset (naming it is the same, and a second link is refused), and record a planned move as two links, As-Is for the old place and To-Be for the new one. When such a link names a place that a connection knows as well, it adds to it and the connection leaves it alone. Imports match a link by application, asset and environment; without the environment field, the only link between the two is meant. An asset with the role Database or Storage, or of the type Storage, only keeps data, and a network device only passes calls on: interfaces lead to the other places of the application.",
    "",
    "## Data flows",
    "",
    "An interface is one record with three views, all returned by get_interface:",
    "",
    "- **What flows** (`dataObjects`): the data objects linked to it, each with a direction of its own, because source and target of a Synchronous API are caller and called, not the way of the data.",
    "- **How it runs** (`paths`): the way it takes in each environment, worked out from where its two ends run.",
    "- **What was seen** (`observed`): seen = a call was recorded within the last 30 days; configured = an address for it is set, but no call was recorded in that time; not seen = the caller sends traces, and none of that time shows this call; not checked = nothing that could have seen it is connected, or it is only planned. lastSeenAt names the last recorded call, also an older one. Not seen is a hint and no proof: a call may be rare or leave no trace, so it is no reason on its own to delete an interface.",
    "",
    "A data object is business information such as Customer or Invoice, not a table or a file. Reuse an existing one instead of adding a variant of its name. list_data_objects says who holds it. Applications with the hosting model SaaS count as outside and are named as externalRecipients. Classifications:",
    "",
    ...list(CLASSIFICATION_DESCRIPTIONS),
    "",
    "A flow puts steps in order that belong together from beginning to end, e.g. Customer books an appointment. A step goes over one interface, or happens inside one application; it never repeats what the interface says about protocol or servers. Its direction is the way of the data in this step, so a call and its answer are two steps over the same interface. Number the positions 1, 2, 3: steps with the same position happen at the same time. A flow exists once for both landscapes: get_flow returns the steps of the chosen one and names the missingSteps. For a planned change, add the step over the To-Be interface at the position of the one it replaces, with the same dataObject or the same name. Completing an initiative removes the old step then, and moves the other steps of a removed interface to the one that takes its place.",
    "",
    "## Delta",
    "",
    ...list(Object.fromEntries(Object.entries(DELTA_META).map(([key, meta]) => [key, `${meta.label}. ${meta.description}`]))),
    "",
    "## Run costs",
    "",
    "A cost line counts from validFrom to validTo, both days included; the yearly cost of an application is the sum of the lines valid today. No valid line means that the cost is unknown, not zero; a line of 0 says that it costs nothing. When an amount changes, end the line and add a new one. Imports match a line by application, category and validFrom.",
    "",
    "An initiative compares the applications it maps from with those it maps to: before = the day it started, or today if it has not; after = the day after the target completion, or today once that has passed. Payback = budget divided by the yearly savings. It is not calculated while a cost is missing or when run costs do not fall.",
    "",
    "## Connections",
    "",
    "A connection reads from Coolify, GitHub or Grafana which servers, applications and technologies exist. read_connection lists what was found, decide_connection_items says which record each item is, apply_connection updates the linked records. Applying never deletes a record or overwrites entered values: it adds technologies and links, fills in empty support dates, moves a server to a newer version of the same operating system, and removes only links it has added itself. Several items can belong to one application. An automatic connection is read every day and applies what follows by itself, decisions within the hour. An admin sets connections up in the app.",
    "",
    "Grafana (traces in Tempo) and, on request, Coolify (addresses in environment variables) also tell who calls whom. The items are then services that send traces (telemetry) and called addresses (host). A host is linked to the application or IT asset that answers there; a new record for it is a SaaS application. compare_data_flows counts the interfaces by what was seen of them and lists the calls between linked records that nobody has documented; decide_data_flows adds these or ignores them. Nothing of this happens by itself.",
    "",
    "## Migration strategies",
    "",
    ...list(STRATEGY_DESCRIPTIONS),
    "",
    "## Standardization status",
    "",
    ...list(STANDARDIZATION_DESCRIPTIONS),
    "",
  ].join("\n");
}
