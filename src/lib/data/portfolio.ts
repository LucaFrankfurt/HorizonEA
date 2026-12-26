import { asc } from "drizzle-orm";
import type { Database } from "../db/client";
import * as s from "../db/schema";
import { todayISO } from "../dates";
import { applicationDelta, modifiedApplicationIds, type DeltaStatus } from "../delta";
import { assessPortfolio, type ApplicationRisk, type PortfolioModel } from "../risk";

export interface LoadedModel extends PortfolioModel {
  initiativePhases: s.InitiativePhase[];
  capabilities: s.Capability[];
  applicationCapabilities: s.ApplicationCapability[];
  applicationCosts: s.ApplicationCost[];
  today: string;
  risks: Map<string, ApplicationRisk>;
  deltas: Map<string, DeltaStatus>;
}

/**
 * Loads the full portfolio in a handful of queries. EA repositories are small
 * (hundreds to low thousands of rows), so analysis runs in memory on top.
 */
export async function loadModelFrom(db: Database): Promise<LoadedModel> {
  const [
    applications,
    technologies,
    assets,
    interfaces,
    applicationTechnologies,
    applicationAssets,
    initiatives,
    initiativeItems,
    initiativePhases,
    capabilities,
    applicationCapabilities,
    applicationCosts,
  ] = await Promise.all([
    db.select().from(s.applications).orderBy(asc(s.applications.name)),
    db.select().from(s.technologies).orderBy(asc(s.technologies.name), asc(s.technologies.version)),
    db.select().from(s.assets).orderBy(asc(s.assets.name)),
    db.select().from(s.interfaces).orderBy(asc(s.interfaces.name)),
    db.select().from(s.applicationTechnologies),
    db.select().from(s.applicationAssets),
    db.select().from(s.initiatives).orderBy(asc(s.initiatives.targetDate)),
    db.select().from(s.initiativeItems).orderBy(asc(s.initiativeItems.createdAt)),
    db.select().from(s.initiativePhases).orderBy(asc(s.initiativePhases.sortOrder), asc(s.initiativePhases.startDate), asc(s.initiativePhases.createdAt)),
    db.select().from(s.capabilities).orderBy(asc(s.capabilities.sortOrder), asc(s.capabilities.name)),
    db.select().from(s.applicationCapabilities),
    db.select().from(s.applicationCosts).orderBy(asc(s.applicationCosts.category), asc(s.applicationCosts.validFrom)),
  ]);

  const model: PortfolioModel = {
    applications,
    technologies,
    assets,
    interfaces,
    applicationTechnologies,
    applicationAssets,
    initiatives,
    initiativeItems,
  };
  const today = todayISO();
  const risks = assessPortfolio(model, today);
  const modified = modifiedApplicationIds(model);
  const deltas = new Map(applications.map((a) => [a.id, applicationDelta(a, modified)]));
  return { ...model, initiativePhases, capabilities, applicationCapabilities, applicationCosts, today, risks, deltas };
}
