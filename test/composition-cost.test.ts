// The cost of a composition (D227): `assembly()` with the parts a build chose, pure over an in-memory graph.
import { describe, expect, it } from "vitest";
import { buildGraph, CostCalculator, type GraphPart } from "../src/domain/assembly-graph";

const part = (id: number, ref: string, kind: GraphPart["kind"] = "buy", costCents: number | null = 100): GraphPart => ({
	id,
	ref,
	name: ref,
	kind,
	unit: "pcs",
	costCents,
	trackSerial: false,
	archived: false,
	options: [],
});

const S = 2;
const M = 3;
const L = 4;

/** BOOKCASE (1) = FRAME x1 (10.00), SHELF-M x5 with alternatives SHELF-S (2.00) and SHELF-L (4.50); M costs 3.00. */
function bookcaseGraph(opts: { batchMilli?: number; machine?: boolean; lCost?: number | null } = {}) {
	return buildGraph(
		[
			part(1, "BOOKCASE", "make"),
			part(S, "SHELF-S", "buy", 200),
			part(M, "SHELF-M", "buy", 300),
			part(L, "SHELF-L", "buy", opts.lCost === undefined ? 450 : opts.lCost),
			part(5, "FRAME", "buy", 1000),
		],
		[
			{
				id: 10,
				parentPartId: 1,
				code: "std",
				revision: "R1",
				status: "active",
				batchMilli: opts.batchMilli,
				machineTypeId: opts.machine ? 1 : null,
				machineMinutes: opts.machine ? 30 : 0,
			},
		],
		[
			{ id: 100, assemblyId: 10, componentPartId: 5, qtyMilli: opts.batchMilli ?? 1000, position: 1, notes: "" },
			{
				id: 101,
				assemblyId: 10,
				componentPartId: M,
				qtyMilli: opts.batchMilli ? opts.batchMilli * 5 : 5000,
				position: 2,
				notes: "",
				alternativeIds: [S, L],
			},
		],
		opts.machine ? [{ id: 1, name: "Saw", rateCents: 6000 }] : [],
	);
}

describe("assemblyWith", () => {
	it("equals assembly() without a choice, and with a choice that changes nothing", () => {
		const calc = new CostCalculator(bookcaseGraph());
		expect(calc.assemblyWith(10, new Map())).toEqual(calc.assembly(10));
		// 10.00 + 5 x 3.00 = 25.00
		expect(calc.assembly(10).millicents).toBe(2_500_000);
		expect(calc.assemblyWith(10, new Map([[M, [M, M, M, M, M]]]))).toEqual(calc.assembly(10));
		// A component that has no alternatives is not read.
		expect(calc.assemblyWith(10, new Map([[5, [S]]]))).toEqual(calc.assembly(10));
	});

	it("costs each position at the part it holds", () => {
		const calc = new CostCalculator(bookcaseGraph());
		// L, M, M, S, S: 4.50 + 2 x 3.00 + 2 x 2.00 = 14.50, plus the frame.
		const mixed = calc.assemblyWith(10, new Map([[M, [L, M, M, S, S]]]));
		expect(mixed).toMatchObject({ millicents: 2_450_000, incomplete: false, missing: [] });
		expect(calc.assemblyWith(10, new Map([[M, [L, L, L, L, L]]])).millicents).toBe(3_250_000);
		expect(calc.assemblyWith(10, new Map([[M, [S, S, S, S, S]]])).millicents).toBe(2_000_000);
	});

	it("fills the positions a shorter list leaves with the component", () => {
		const calc = new CostCalculator(bookcaseGraph());
		// S, S then M, M, M: 4.00 + 9.00 + 10.00.
		expect(calc.assemblyWith(10, new Map([[M, [S, S]]])).millicents).toBe(2_300_000);
		expect(calc.assemblyWith(10, new Map([[M, []]]))).toEqual(calc.assembly(10));
	});

	it("takes the component where the line does not accept the part", () => {
		const calc = new CostCalculator(bookcaseGraph());
		// 5 (FRAME) is not a candidate of the shelf line, a part id that is no part neither.
		const refused = calc.assemblyWith(10, new Map([[M, [5, 999, S, M, M]]]));
		// M, M, S, M, M: 4 x 3.00 + 2.00, plus the frame.
		expect(refused.millicents).toBe(2_400_000);
	});

	it("marks the cost incomplete when a chosen part has none", () => {
		const calc = new CostCalculator(bookcaseGraph({ lCost: null }));
		expect(calc.assemblyWith(10, new Map([[M, [S, S, S, S, S]]])).incomplete).toBe(false);
		const withL = calc.assemblyWith(10, new Map([[M, [L, S, S, S, S]]]));
		expect(withL).toMatchObject({ incomplete: true, missing: [L] });
		expect(withL.millicents).toBe(1_000_000 + 4 * 200_000);
	});

	it("divides a batch and adds the machine time as assembly() does", () => {
		// A batch of 4 bookcases: the lines are for the whole batch (4 frames, 20 shelves), 30 minutes at 60.00 an hour.
		const calc = new CostCalculator(bookcaseGraph({ batchMilli: 4000, machine: true }));
		expect(calc.assemblyWith(10, new Map())).toEqual(calc.assembly(10));
		// The line has 20 positions here: 5 of them take S, the rest M.
		const chosen = Array.from({ length: 20 }, (_, i) => (i < 5 ? S : M));
		const cost = calc.assemblyWith(10, new Map([[M, chosen]]));
		// Per batch: 4 x 10.00 + 5 x 2.00 + 15 x 3.00 + 30.00 = 125.00; per unit 31.25.
		expect(cost.millicents).toBe(3_125_000);
		expect(cost.incomplete).toBe(false);
	});

	it("follows the same choice through a kit and a sub-assembly with alternatives of their own", () => {
		// BOOKCASE = DOOR-KIT (kit) x1 ; DOOR-KIT = SHELF-M x2 (alternatives SHELF-S).
		const graph = buildGraph(
			[
				part(1, "BOOKCASE", "make"),
				part(6, "DOOR-KIT", "kit"),
				part(S, "SHELF-S", "buy", 200),
				part(M, "SHELF-M", "buy", 300),
			],
			[
				{ id: 10, parentPartId: 1, code: "std", revision: "R1", status: "active" },
				{ id: 11, parentPartId: 6, code: "std", revision: "R1", status: "active" },
			],
			[
				{ id: 100, assemblyId: 10, componentPartId: 6, qtyMilli: 1000, position: 1, notes: "" },
				{ id: 110, assemblyId: 11, componentPartId: M, qtyMilli: 2000, position: 1, notes: "", alternativeIds: [S] },
			],
		);
		const calc = new CostCalculator(graph);
		expect(calc.assembly(10).millicents).toBe(600_000);
		expect(calc.assemblyWith(10, new Map([[M, [S, M]]])).millicents).toBe(500_000);
		expect(calc.assemblyWith(10, new Map([[M, [S, S]]])).millicents).toBe(400_000);
	});

	it("guards a cycle as part() does", () => {
		const graph = buildGraph(
			[part(1, "A", "make", null), part(2, "B", "make", null)],
			[
				{ id: 10, parentPartId: 1, code: "std", revision: "R1", status: "active" },
				{ id: 11, parentPartId: 2, code: "std", revision: "R1", status: "active" },
			],
			[
				{ id: 100, assemblyId: 10, componentPartId: 2, qtyMilli: 1000, position: 1, notes: "" },
				{ id: 110, assemblyId: 11, componentPartId: 1, qtyMilli: 1000, position: 1, notes: "" },
			],
		);
		const cost = new CostCalculator(graph).assemblyWith(10, new Map([[1, [1]]]));
		expect(cost.incomplete).toBe(true);
	});
});
