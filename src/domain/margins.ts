// Margins: selling price against cost, planned (standard cost roll-up) and actual (what completed builds
// really cost at weighted average). Percentages are integer basis points (1 % = 100), never floats.
import { and, asc, eq, inArray } from "drizzle-orm";
import { assemblies, type BuildStatus, buildComponentChoices, builds, type PartKind, parts } from "../db/schema";
import { chunks } from "../lib/sql";
import { basisPoints, roundDiv } from "../lib/units";
import type { Db } from "../types";
import { loadGraph } from "./assemblies";
import { CostCalculator, centsOf } from "./assembly-graph";
import { compositionText, slotLines } from "./builds";
import { buildUnitCents } from "./costing";
import { idsOf } from "./option-keys";
import { averageCosts } from "./stock";

export type Margin = {
	/** Price − cost, in cents. */
	marginCents: number;
	/** Margin over the selling price ("taux de marque"), in basis points. */
	rateBp: number | null;
	/** Margin over the cost ("taux de marge", markup), in basis points. */
	markupBp: number | null;
};

/** Margin of a price over a cost; null when either is unknown. */
export function marginOf(priceCents: number | null, costCents: number | null): Margin | null {
	if (priceCents === null || costCents === null) return null;
	const marginCents = priceCents - costCents;
	return { marginCents, rateBp: basisPoints(marginCents, priceCents), markupBp: basisPoints(marginCents, costCents) };
}

/** Selling price of an assembly variant: its own price, else the part's. */
export function salePriceOf(part: { salePriceCents: number | null }, assembly?: { salePriceCents: number | null }) {
	return assembly?.salePriceCents ?? part.salePriceCents;
}

/** One composition in use on a variant (D227): the builds that chose exactly these parts, and what it costs and earns. */
export type CompositionMargin = {
	/** The parts of the positions in order, runs grouped: "SHELF-L · 3 × SHELF-M · SHELF-S" (D225). */
	text: string;
	/** Its planned, in-progress and completed builds, by id. */
	builds: { id: number; number: string; status: BuildStatus }[];
	/** Planned unit cost of this composition on the variant's active revision at today's standard costs. */
	plannedCostCents: number;
	plannedIncomplete: boolean;
	planned: Margin | null;
	/** Its completed builds, and their average actual unit cost (as for the variant). */
	doneBuilds: number;
	actualCostCents: number | null;
	actualIncomplete: boolean;
	actual: Margin | null;
};

export type MarginRow = {
	part: { id: number; ref: string; name: string; kind: PartKind; unit: string };
	/** The active assembly variant priced (null for a part sold without assembly, e.g. a resold buy part). */
	assembly: { id: number; code: string; revision: string; ownPrice: boolean } | null;
	priceCents: number | null;
	/** Planned unit cost: the assembly roll-up at standard costs (or the standard cost without assembly). */
	plannedCostCents: number | null;
	plannedIncomplete: boolean;
	planned: Margin | null;
	/**
	 * The planned cost the components a build may choose allow, and the margins it gives at its lowest and its highest end
	 * (D222); null without alternatives, or when they cannot change the cost. The stat cards stay on `planned`.
	 */
	plannedRange: { minCents: number; maxCents: number; atMin: Margin | null; atMax: Margin | null } | null;
	/** Completed builds of this variant, and their average actual unit cost (weighted average costing). */
	doneBuilds: number;
	actualCostCents: number | null;
	actualIncomplete: boolean;
	actual: Margin | null;
	/**
	 * The compositions its builds use, cheapest first (D227); empty for a part without assembly and for a variant whose
	 * recipe has no line with alternatives.
	 */
	compositions: CompositionMargin[];
};

/**
 * One row per sellable item: each active assembly variant of a part that has a selling price (its own or the
 * part's), and each part with a price but no active assembly. Actual cost = the average, over completed builds
 * of that variant, of their output value at weighted average cost.
 */
export async function marginReport(db: Db): Promise<MarginRow[]> {
	const [graph, partRows, assemblyRows, used, average] = await Promise.all([
		loadGraph(db),
		db
			.select({
				id: parts.id,
				ref: parts.ref,
				name: parts.name,
				kind: parts.kind,
				unit: parts.unit,
				costCents: parts.costCents,
				salePriceCents: parts.salePriceCents,
				archived: parts.archived,
			})
			.from(parts),
		db
			.select({
				id: assemblies.id,
				parentPartId: assemblies.parentPartId,
				code: assemblies.code,
				revision: assemblies.revision,
				salePriceCents: assemblies.salePriceCents,
			})
			.from(assemblies)
			.where(eq(assemblies.status, "active"))
			.orderBy(asc(assemblies.code)),
		db
			.select({
				id: builds.id,
				number: builds.number,
				status: builds.status,
				partId: builds.partId,
				code: assemblies.code,
			})
			.from(builds)
			.innerJoin(assemblies, eq(builds.assemblyId, assemblies.id))
			.where(inArray(builds.status, ["planned", "in_progress", "done"]))
			.orderBy(asc(builds.id)),
		averageCosts(db),
	]);
	const done = used.filter((b) => b.status === "done");
	const choices = await storedComponents(
		db,
		used.map((b) => b.id),
	);
	const calc = new CostCalculator(graph);
	const assembliesByPart = new Map<number, typeof assemblyRows>();
	for (const b of assemblyRows)
		assembliesByPart.set(b.parentPartId, [...(assembliesByPart.get(b.parentPartId) ?? []), b]);

	/** Average actual unit cost of these done builds. */
	const actualOf = (list: { id: number }[]) => {
		const costs = list.map((b) => average.builds.get(b.id));
		const known = costs.flatMap((c) => {
			const u = buildUnitCents(c);
			return u === null ? [] : [u];
		});
		return {
			count: costs.length,
			cost: known.length
				? roundDiv(
						known.reduce((s, v) => s + v, 0),
						known.length,
					)
				: null,
			incomplete: costs.some((c) => !c || c.incomplete),
		};
	};
	/** Actual unit costs of the done builds of a part's variant (any revision of that code). */
	const actualFor = (partId: number, code: string | null) =>
		actualOf(done.filter((b) => b.partId === partId && (code === null || b.code === code)));

	/** The compositions in use on a variant (D227), cheapest first. */
	const compositionsOf = (partId: number, variant: { id: number; code: string }, price: number | null) => {
		const slots = slotLines(graph, variant.id);
		if (slots.length === 0) return [];
		const groups = new Map<string, { lists: number[][]; builds: typeof used }>();
		for (const b of used.filter((u) => u.partId === partId && u.code === variant.code)) {
			// Every position of every line with alternatives: the part chosen, else the component (as the explosion does).
			const stored = choices.get(b.id);
			const lists = slots.map((s) => {
				const chosen = stored?.get(s.part.id) ?? [];
				return Array.from({ length: s.count }, (_, i) => {
					const wanted = chosen[i];
					return wanted !== undefined && s.candidates.some((c) => c.id === wanted) ? wanted : s.part.id;
				});
			});
			const key = lists.map((l) => l.join(",")).join(";");
			const group = groups.get(key) ?? { lists, builds: [] };
			group.builds.push(b);
			groups.set(key, group);
		}
		return [...groups.values()]
			.map(({ lists, builds: list }): CompositionMargin => {
				const cost = calc.assemblyWith(variant.id, new Map(slots.map((s, i) => [s.part.id, lists[i] ?? []])));
				const plannedCost = centsOf(cost.millicents);
				const actual = actualOf(list.filter((b) => b.status === "done"));
				return {
					text: compositionText(lists.map((l) => l.map((id) => graph.parts.get(id)?.ref ?? String(id)))),
					builds: list.map((b) => ({ id: b.id, number: b.number, status: b.status })),
					plannedCostCents: plannedCost,
					plannedIncomplete: cost.incomplete,
					planned: marginOf(price, plannedCost),
					doneBuilds: actual.count,
					actualCostCents: actual.cost,
					actualIncomplete: actual.incomplete,
					actual: marginOf(price, actual.cost),
				};
			})
			.sort((a, b) => a.plannedCostCents - b.plannedCostCents || a.text.localeCompare(b.text));
	};

	const rows: MarginRow[] = [];
	for (const p of partRows) {
		if (p.archived) continue;
		const variants = assembliesByPart.get(p.id) ?? [];
		const part = { id: p.id, ref: p.ref, name: p.name, kind: p.kind, unit: p.unit };
		if (variants.length === 0) {
			if (p.salePriceCents === null) continue;
			const actual = actualFor(p.id, null);
			rows.push({
				part,
				assembly: null,
				priceCents: p.salePriceCents,
				plannedCostCents: p.costCents,
				plannedIncomplete: p.costCents === null,
				planned: marginOf(p.salePriceCents, p.costCents),
				plannedRange: null,
				doneBuilds: actual.count,
				actualCostCents: actual.cost,
				actualIncomplete: actual.incomplete,
				actual: marginOf(p.salePriceCents, actual.cost),
				compositions: [],
			});
			continue;
		}
		for (const b of variants) {
			const price = salePriceOf(p, b);
			if (price === null) continue;
			const cost = calc.assembly(b.id);
			const plannedCost = centsOf(cost.millicents);
			const range = calc.costRange(b.id);
			const minCents = centsOf(range.minMillicents);
			const maxCents = centsOf(range.maxMillicents);
			const actual = actualFor(p.id, b.code);
			rows.push({
				part,
				assembly: { id: b.id, code: b.code, revision: b.revision, ownPrice: b.salePriceCents !== null },
				priceCents: price,
				plannedCostCents: plannedCost,
				plannedIncomplete: cost.incomplete,
				planned: marginOf(price, plannedCost),
				plannedRange:
					minCents === maxCents
						? null
						: { minCents, maxCents, atMin: marginOf(price, minCents), atMax: marginOf(price, maxCents) },
				doneBuilds: actual.count,
				actualCostCents: actual.cost,
				actualIncomplete: actual.incomplete,
				actual: marginOf(price, actual.cost),
				compositions: compositionsOf(p.id, b, price),
			});
		}
	}
	return rows.sort(
		(a, b) => a.part.ref.localeCompare(b.part.ref) || (a.assembly?.code ?? "").localeCompare(b.assembly?.code ?? ""),
	);
}

/** The parts stored as chosen for the positions of these builds, per build and component part (a few queries, D1's limit). */
async function storedComponents(db: Db, buildIds: number[]): Promise<Map<number, Map<number, number[]>>> {
	const byBuild = new Map<number, Map<number, number[]>>();
	for (const ids of chunks(buildIds)) {
		const rows = await db
			.select({
				buildId: buildComponentChoices.buildId,
				partId: buildComponentChoices.partId,
				chosen: buildComponentChoices.chosenPartIds,
			})
			.from(buildComponentChoices)
			.where(inArray(buildComponentChoices.buildId, ids));
		for (const r of rows) {
			const m = byBuild.get(r.buildId) ?? new Map<number, number[]>();
			m.set(r.partId, idsOf(r.chosen));
			byBuild.set(r.buildId, m);
		}
	}
	return byBuild;
}

/** Actual unit cost of one completed build at weighted average cost (null when not done or unknown). */
export async function buildActualCost(db: Db, buildId: number) {
	const [b] = await db
		.select({ id: builds.id })
		.from(builds)
		.where(and(eq(builds.id, buildId), eq(builds.status, "done")));
	if (!b) return null;
	const average = await averageCosts(db);
	const cost = average.builds.get(buildId);
	return { unitCents: buildUnitCents(cost), incomplete: cost?.incomplete ?? true };
}
