import { annualCost, costStatus, initiativeCosts, nextCostChange, type CostOverview } from "../costs";
import type { LoadedModel } from "../data/portfolio";
import type { Application, Initiative } from "../db/schema";
import { CURRENCY } from "../utils";

/** Run costs as returned to MCP clients. Amounts are whole currency units per year. */
export const portfolioCostView = (costs: CostOverview) => ({ currency: CURRENCY, ...costs });

export function applicationCostView(model: LoadedModel, app: Application) {
  const lines = model.applicationCosts.filter((line) => line.applicationId === app.id);
  return {
    currency: CURRENCY,
    annualTotal: annualCost(lines, model.today),
    nextChange: nextCostChange(lines, model.today),
    lines: lines.map((line) => ({
      id: line.id,
      category: line.category,
      annualAmount: line.annualAmount,
      status: costStatus(line, model.today),
      validFrom: line.validFrom,
      validTo: line.validTo,
      notes: line.notes,
    })),
  };
}

/** Null when the initiative maps no application, e.g. because it only replaces technologies. */
export function initiativeCostView(model: LoadedModel, initiative: Initiative) {
  const costs = initiativeCosts(model, initiative);
  return costs && { currency: CURRENCY, ...costs, payback: { ...costs.payback, years: costs.payback.years && Math.round(costs.payback.years * 100) / 100 } };
}
