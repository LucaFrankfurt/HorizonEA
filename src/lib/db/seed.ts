import type { Database } from "./client";
import { clearDatabase } from "./collections";
import * as s from "./schema";
import { seedCapabilities, type SeedCapability } from "./seed-capabilities";
import { seedCosts } from "./seed-costs";
import { seedDataObjects } from "./seed-data-objects";
import { seedFlows } from "./seed-flows";
import { seedApplications, seedAssets, seedInitiatives, seedInterfaces, seedTechnologies } from "./seed-data";

export async function seedDatabase(db: Database, options: { reset?: boolean } = {}) {
  return db.transaction(async (tx) => {
    // In the same transaction: a seed that fails halfway keeps the previous data.
    if (options.reset) await clearDatabase(tx as unknown as Database);
    const techRows = await tx
      .insert(s.technologies)
      .values(
        seedTechnologies.map((t) => ({
          name: t.name,
          version: t.version,
          category: t.category,
          vendor: t.vendor,
          releaseDate: t.releaseDate ?? null,
          eolDate: t.eolDate ?? null,
          extendedSupportEndDate: t.extendedSupportEndDate ?? null,
          standardizationStatus: t.standardizationStatus,
          notes: t.notes ?? null,
        })),
      )
      .returning({ id: s.technologies.id });
    const techId = new Map(seedTechnologies.map((t, i) => [t.key, techRows[i].id]));
    const tech = (key: string) => {
      const id = techId.get(key);
      if (!id) throw new Error(`Seed: unknown technology key ${key}`);
      return id;
    };

    const assetRows = await tx
      .insert(s.assets)
      .values(
        seedAssets.map((a) => ({
          name: a.name,
          assetType: a.assetType,
          environment: a.environment,
          location: a.location,
          operatingSystemId: a.os ? tech(a.os) : null,
          owner: a.owner,
          eolDate: a.eolDate ?? null,
          description: a.description ?? null,
        })),
      )
      .returning({ id: s.assets.id, name: s.assets.name });
    const assetId = new Map(assetRows.map((a) => [a.name, a.id]));

    const appRows = await tx
      .insert(s.applications)
      .values(
        seedApplications.map((a) => ({
          name: a.name,
          description: a.description,
          businessDomain: a.businessDomain,
          criticality: a.criticality,
          owner: a.owner,
          lifecycleStatus: a.lifecycleStatus,
          architectureState: a.architectureState,
          goLiveDate: a.goLiveDate ?? null,
          plannedEolDate: a.plannedEolDate ?? null,
          hostingModel: a.hostingModel,
        })),
      )
      .returning({ id: s.applications.id, name: s.applications.name });
    const appIdByName = new Map(appRows.map((a) => [a.name, a.id]));
    const app = (name: string) => {
      const id = appIdByName.get(name);
      if (!id) throw new Error(`Seed: unknown application ${name}`);
      return id;
    };

    const appTech = seedApplications.flatMap((a) =>
      (a.tech ?? []).map(([key, usage]) => ({ applicationId: app(a.name), technologyId: tech(key), usage })),
    );
    if (appTech.length) await tx.insert(s.applicationTechnologies).values(appTech);

    const appAssets = seedApplications.flatMap((a) =>
      (a.assets ?? []).map(([name, role, { entry, ...place } = {}]) => {
        const id = assetId.get(name);
        if (!id) throw new Error(`Seed: unknown asset ${name}`);
        return { applicationId: app(a.name), assetId: id, role, entryApplicationId: entry && app(entry), ...place };
      }),
    );
    if (appAssets.length) await tx.insert(s.applicationAssets).values(appAssets);

    const costs = Object.entries(seedCosts).flatMap(([name, lines]) =>
      lines.map(([category, annualAmount, validFrom, validTo, notes]) => ({ applicationId: app(name), category, annualAmount, validFrom, validTo, notes })),
    );
    await tx.insert(s.applicationCosts).values(costs);

    let capabilityCount = 0;
    const addCapabilities = async (nodes: SeedCapability[], parentId: string | null) => {
      for (const [sortOrder, node] of nodes.entries()) {
        const [{ id }] = await tx.insert(s.capabilities).values({ name: node.name, description: node.description ?? null, parentId, sortOrder }).returning({ id: s.capabilities.id });
        capabilityCount++;
        const links = Object.entries(node.apps ?? {}).map(([name, supportLevel]) => ({ applicationId: app(name), capabilityId: id, supportLevel }));
        if (links.length) await tx.insert(s.applicationCapabilities).values(links);
        await addCapabilities(node.children ?? [], id);
      }
    };
    await addCapabilities(seedCapabilities, null);

    const interfaceRows = await tx
      .insert(s.interfaces)
      .values(
        seedInterfaces.map((i) => ({
          name: i.name,
          sourceApplicationId: app(i.source),
          targetApplicationId: app(i.target),
          viaApplicationId: i.via && app(i.via),
          dataFlow: i.dataFlow,
          protocol: i.protocol,
          integrationPattern: i.integrationPattern,
          direction: i.direction ?? "Unidirectional",
          architectureState: i.architectureState,
        })),
      )
      .returning({ id: s.interfaces.id, name: s.interfaces.name });
    const interfaceIds = new Map(interfaceRows.map((i) => [i.name, i.id]));
    const iface = (name: string) => {
      const id = interfaceIds.get(name);
      if (!id) throw new Error(`Seed: unknown interface ${name}`);
      return id;
    };

    const objectRows = await tx
      .insert(s.dataObjects)
      .values(
        seedDataObjects.map((o) => ({
          name: o.name,
          description: o.description,
          classification: o.classification,
          personalData: o.personalData ?? false,
          leadingApplicationId: app(o.leading),
          owner: o.owner,
        })),
      )
      .returning({ id: s.dataObjects.id });
    const carried = seedDataObjects.flatMap((object, i) => object.interfaces.map(([name, direction, notes]) => ({ interfaceId: iface(name), dataObjectId: objectRows[i].id, direction, notes })));
    await tx.insert(s.interfaceDataObjects).values(carried);

    const flowRows = await tx.insert(s.flows).values(seedFlows.map(({ name, description, trigger, owner }) => ({ name, description, trigger, owner }))).returning({ id: s.flows.id });
    const objectId = new Map(seedDataObjects.map((object, i) => [object.name, objectRows[i].id]));
    const steps = seedFlows.flatMap((flow, i) =>
      flow.steps.map(({ name, position, over, in: inside, object, direction, notes }) => {
        if (object && !objectId.has(object)) throw new Error(`Seed: unknown data object ${object}`);
        return { flowId: flowRows[i].id, name, position, interfaceId: over && iface(over), applicationId: inside && app(inside), dataObjectId: object && objectId.get(object), direction, notes };
      }),
    );
    await tx.insert(s.flowSteps).values(steps);

    for (const init of seedInitiatives) {
      const [row] = await tx
        .insert(s.initiatives)
        .values({
          name: init.name,
          description: init.description,
          strategy: init.strategy,
          status: init.status,
          owner: init.owner,
          startDate: init.startDate,
          targetDate: init.targetDate,
          budget: init.budget,
          effortPersonDays: init.effortPersonDays,
          riskLevel: init.riskLevel,
          riskNotes: init.riskNotes ?? null,
        })
        .returning({ id: s.initiatives.id });

      const items = [
        ...(init.apps ?? []).map(([src, tgt, notes]) => ({
          initiativeId: row.id,
          kind: "Application" as const,
          sourceApplicationId: src ? app(src) : null,
          targetApplicationId: tgt ? app(tgt) : null,
          notes: notes ?? null,
        })),
        ...(init.techs ?? []).map(([src, tgt, notes]) => ({
          initiativeId: row.id,
          kind: "Technology" as const,
          sourceTechnologyId: src ? tech(src) : null,
          targetTechnologyId: tgt ? tech(tgt) : null,
          notes: notes ?? null,
        })),
      ];
      if (items.length) await tx.insert(s.initiativeItems).values(items);

      await tx.insert(s.initiativePhases).values(
        init.phases.map(([name, startDate, endDate, status], index) => ({
          initiativeId: row.id,
          name,
          startDate,
          endDate,
          status,
          sortOrder: index,
        })),
      );
    }

    // Under the names of the collections, as the history shows them.
    return {
      applications: appRows.length,
      technologies: techRows.length,
      assets: assetRows.length,
      interfaces: seedInterfaces.length,
      "data-objects": objectRows.length,
      flows: flowRows.length,
      "application-costs": costs.length,
      capabilities: capabilityCount,
      initiatives: seedInitiatives.length,
    };
  });
}
