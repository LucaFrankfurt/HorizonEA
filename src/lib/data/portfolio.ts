import { asc } from "drizzle-orm";
import type { Database } from "../db/client";
import { readConsistently } from "../db/collections";
import * as s from "../db/schema";
import { todayISO } from "../dates";
import { applicationDelta, modifiedApplicationIds, type DeltaStatus } from "../delta";
import { assessPortfolio, type ApplicationRisk, type PortfolioModel } from "../risk";

export interface LoadedModel extends PortfolioModel {
  initiativePhases: s.InitiativePhase[];
  capabilities: s.Capability[];
  applicationCapabilities: s.ApplicationCapability[];
  applicationCosts: s.ApplicationCost[];
  dataObjects: s.DataObject[];
  interfaceDataObjects: s.InterfaceDataObject[];
  flows: s.Flow[];
  flowSteps: s.FlowStep[];
  today: string;
  risks: Map<string, ApplicationRisk>;
  deltas: Map<string, DeltaStatus>;
}

/**
 * Loads the full portfolio in a handful of queries. EA repositories are small
 * (hundreds to low thousands of rows), so analysis runs in memory on top.
 */
export const loadModelFrom = (db: Database): Promise<LoadedModel> => readConsistently(db, loadModelIn);

/** The same inside a transaction, which has to make sure that all tables show one state. */
export async function loadModelIn(tx: Database): Promise<LoadedModel> {
  const applications = await tx.select().from(s.applications).orderBy(asc(s.applications.name));
  const technologies = await tx.select().from(s.technologies).orderBy(asc(s.technologies.name), asc(s.technologies.version));
  const assets = await tx.select().from(s.assets).orderBy(asc(s.assets.name));
  const interfaces = await tx.select().from(s.interfaces).orderBy(asc(s.interfaces.name));
  const applicationTechnologies = await tx.select().from(s.applicationTechnologies);
  const applicationAssets = await tx.select().from(s.applicationAssets);
  const initiatives = await tx.select().from(s.initiatives).orderBy(asc(s.initiatives.targetDate));
  const initiativeItems = await tx.select().from(s.initiativeItems).orderBy(asc(s.initiativeItems.createdAt));
  const initiativePhases = await tx.select().from(s.initiativePhases).orderBy(asc(s.initiativePhases.sortOrder), asc(s.initiativePhases.startDate), asc(s.initiativePhases.createdAt));
  const capabilities = await tx.select().from(s.capabilities).orderBy(asc(s.capabilities.sortOrder), asc(s.capabilities.name));
  const applicationCapabilities = await tx.select().from(s.applicationCapabilities);
  const applicationCosts = await tx.select().from(s.applicationCosts).orderBy(asc(s.applicationCosts.category), asc(s.applicationCosts.validFrom));
  const dataObjects = await tx.select().from(s.dataObjects).orderBy(asc(s.dataObjects.name));
  const interfaceDataObjects = await tx.select().from(s.interfaceDataObjects).orderBy(asc(s.interfaceDataObjects.createdAt));
  const flows = await tx.select().from(s.flows).orderBy(asc(s.flows.name));
  const flowSteps = await tx.select().from(s.flowSteps).orderBy(asc(s.flowSteps.flowId), asc(s.flowSteps.position), asc(s.flowSteps.createdAt));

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
  return { ...model, initiativePhases, capabilities, applicationCapabilities, applicationCosts, dataObjects, interfaceDataObjects, flows, flowSteps, today, risks, deltas };
}
