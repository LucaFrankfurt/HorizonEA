import { completable, ProtocolError, ProtocolErrorCode, type GetPromptResult, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Application } from "../db/schema";
import { MIGRATION_STRATEGIES, STRATEGY_DESCRIPTIONS } from "../domain";
import { errorText, loadContextDeployments, loadContextModel, type McpContext } from "./context";
import { findRecord } from "./lookup";
import { completeName, recordUri } from "./resources";
import { applicationDetail } from "./views";

const user = (text: string) => ({ role: "user" as const, content: { type: "text" as const, text } });

/** Ready-made analyses people can pick from their client's prompt menu. */
export function registerPrompts(server: McpServer, ctx: McpContext) {
  const model = () => loadContextModel(ctx);
  const domains = async (typed: string) => {
    const all = [...new Set((await model()).applications.map((a) => a.businessDomain))].sort();
    return all.filter((domain) => domain.toLowerCase().includes(typed.trim().toLowerCase()));
  };
  const domainArg = completable(z.string().describe("Limit to one business domain"), domains).optional();

  server.registerPrompt(
    "eol_review",
    {
      title: "End-of-life review",
      description: "Which end-of-life dates need action, who is affected and what to do first",
      argsSchema: z.object({
        months: z
          .string()
          .regex(/^([1-9]\d?|1[01]\d|120)$/, "Use a whole number of months from 1 to 120")
          .optional()
          .describe("Look ahead this many months, 1 to 120 (default 12)"),
      }),
    },
    ({ months }) => ({
      messages: [
        user(
          `Review the end-of-life exposure of our application landscape in HorizonEA for the next ${months ?? 12} months.

1. Call get_eol_report with months=${months ?? 12}.
2. For the entries that affect the most applications or Tier 1 applications, call get_technology or get_asset to see who depends on them.
3. Check with list_initiatives and get_initiative whether an open initiative already covers them and finishes before the date.

Answer with a table (what, date, affected applications, covered by, action), the most urgent first. Then name the gaps no initiative covers. Use only data from HorizonEA and say so where information is missing.`,
        ),
      ],
    }),
  );

  server.registerPrompt(
    "assess_application",
    {
      title: "Assess an application",
      description: "Recommends a migration strategy for one application, based on its risk, dependencies and lifecycle",
      argsSchema: z.object({
        application: completable(z.string().describe("Application name"), async (value) => completeName(await model(), "application", value)),
      }),
    },
    async ({ application }): Promise<GetPromptResult> => {
      const m = await model();
      let app: Application;
      try {
        app = findRecord(m, "application", application) as unknown as Application;
      } catch (error) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, errorText(error));
      }
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "resource",
              resource: { uri: recordUri("application", app.id), mimeType: "application/json", text: JSON.stringify(applicationDetail(m, app, await loadContextDeployments(ctx, m)), null, 2) },
            },
          },
          user(
            `Assess the application "${app.name}" using the attached HorizonEA record.

Recommend one of these strategies and justify it with facts from the record:
${MIGRATION_STRATEGIES.map((s) => `- ${s}: ${STRATEGY_DESCRIPTIONS[s]}`).join("\n")}

Cover the risk findings, the technologies and assets that drive them, the interfaces that would be affected and how confidential the data on them is, and whether an existing initiative already addresses this. Close with the next three steps. State which information is missing for a confident decision. Do not change any data unless I ask for it.`,
          ),
        ],
      };
    },
  );

  server.registerPrompt(
    "transformation_status",
    {
      title: "Transformation status report",
      description: "Management summary of all initiatives: progress, delays, blockers and budget",
    },
    () => ({
      messages: [
        user(
          `Write a one-page status report on our transformation initiatives in HorizonEA.

Use list_initiatives for the overview, and get_initiative for every initiative that is not completed (its phases carry the milestones). Report: overall progress, blocked and overdue initiatives with the reason where recorded, milestones in the next three months, budget and effort by status. Lead with what needs a decision. Use only data from HorizonEA.`,
        ),
      ],
    }),
  );

  server.registerPrompt(
    "target_state_gaps",
    {
      title: "Target state gap analysis",
      description: "Compares the current with the target landscape and finds changes no initiative delivers",
      argsSchema: z.object({ businessDomain: domainArg }),
    },
    ({ businessDomain }) => ({
      messages: [
        user(
          `Compare our current (As-Is) with our target (To-Be) landscape in HorizonEA${businessDomain ? ` for the business domain "${businessDomain}"` : ""}.

Call compare_states${businessDomain ? ` with businessDomain="${businessDomain}"` : ""}. Then report:
1. What is introduced, decommissioned and modified, in one short table.
2. Applications that are introduced or decommissioned without an open initiative.
3. Interfaces of decommissioned applications that have no successor in the target state (check with list_interfaces).
4. Applications in phase-out or at high risk that the target state leaves unchanged (check with get_risk_report).

Order the gaps by business impact.`,
        ),
      ],
    }),
  );
}
