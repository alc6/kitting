// Alternatives on a recipe line (D219) and the explosion of a build that chose them (D221): the pure graph, the
// cycle checks, copies of revisions, the editor's routes and what protects a part named as an alternative.
import { describe, expect, it } from "vitest";
import { loadGraph, partRecipe, whereUsed, wouldCreateCycle } from "../src/domain/assemblies";
import {
	buildGraph,
	CostCalculator,
	explode,
	findCycle,
	type GraphPart,
	MAX_SLOTS,
	PATH_PATTERN,
	slotCount,
	walkTree,
} from "../src/domain/assembly-graph";
import { idList } from "../src/domain/option-keys";
import { bookcase, insertRecipe } from "./alternatives-fixture";
import { insertPart, NOT_ADMIN, one, partId, postForm, request, rows, seedSql, setRole, stmt, testDb } from "./helpers";

const part = (
	id: number,
	ref: string,
	kind: GraphPart["kind"] = "buy",
	costCents: number | null = 100,
	unit = "pcs",
): GraphPart => ({
	id,
	ref,
	name: ref,
	kind,
	unit,
	costCents,
	trackSerial: false,
	archived: false,
	options: [],
});

const req = (e: ReturnType<typeof explode>) => Object.fromEntries(e.requirements.map((r) => [r.part.ref, r.qtyMilli]));

/** BOOKCASE (1) = FRAME x1, M x5 with alternatives S and L, DOOR x1. */
function bookcaseGraph(opts: { qtyMilli?: number; batchMilli?: number; kind?: GraphPart["kind"] } = {}) {
	const kind = opts.kind ?? "buy";
	return buildGraph(
		[
			part(1, "BOOKCASE", "make"),
			part(2, "S", kind, 200),
			part(3, "M", kind, 300),
			part(4, "L", kind, 450),
			part(5, "FRAME", "buy", 1000),
		],
		[{ id: 10, parentPartId: 1, code: "std", revision: "R1", status: "active", batchMilli: opts.batchMilli }],
		[
			{ id: 100, assemblyId: 10, componentPartId: 5, qtyMilli: 1000, position: 1, notes: "" },
			{
				id: 101,
				assemblyId: 10,
				componentPartId: 3,
				qtyMilli: opts.qtyMilli ?? 5000,
				position: 2,
				notes: "top to bottom",
				alternativeIds: [2, 4],
			},
		],
	);
}

describe("explosion of a line with alternatives (D221)", () => {
	it("without a choice, takes the component in every position: the line is one node, as before", () => {
		const e = explode(bookcaseGraph(), 10, 1000);
		expect(e.tree.map((n) => [n.part.ref, n.path, n.perParentMilli, n.qtyMilli, n.slots])).toEqual([
			["FRAME", "100", 1000, 1000, []],
			["M", "101", 5000, 5000, [1, 2, 3, 4, 5]],
		]);
		expect(e.tree[1]?.alternatives.map((p) => p.ref)).toEqual(["S", "L"]);
		expect(e.tree[0]?.alternatives).toEqual([]);
		expect(req(e)).toEqual({ FRAME: 1000, M: 5000 });
	});

	it("splits the line into one node per distinct part, in the order first met", () => {
		const e = explode(bookcaseGraph(), 10, 1000, { components: new Map([[3, [4, 3, 3, 3, 2]]]) });
		const shelves = e.tree.filter((n) => n.lineId === 101);
		expect(shelves.map((n) => [n.part.ref, n.path, n.perParentMilli, n.qtyMilli, n.slots])).toEqual([
			["L", "101-4", 1000, 1000, [1]],
			["M", "101", 3000, 3000, [2, 3, 4]],
			["S", "101-2", 1000, 1000, [5]],
		]);
		// Each node lists the other candidates of its line, for display.
		expect(shelves.map((n) => n.alternatives.map((p) => p.ref))).toEqual([
			["M", "S"],
			["S", "L"],
			["M", "L"],
		]);
		expect(req(e)).toEqual({ FRAME: 1000, L: 1000, M: 3000, S: 1000 });
		expect(shelves.every((n) => PATH_PATTERN.test(n.path))).toBe(true);
	});

	it("takes the component for a position that is missing or names a part the line does not accept", () => {
		// Two positions given (the 99 is no part, 5 is the frame), three missing.
		const e = explode(bookcaseGraph(), 10, 1000, { components: new Map([[3, [4, 99, 5]]]) });
		const shelves = e.tree.filter((n) => n.lineId === 101);
		expect(shelves.map((n) => [n.part.ref, n.slots])).toEqual([
			["L", [1]],
			["M", [2, 3, 4, 5]],
		]);
		// Choices of another component do not apply.
		const other = explode(bookcaseGraph(), 10, 1000, { components: new Map([[4, [4, 4, 4, 4, 4]]]) });
		expect(req(other)).toEqual({ FRAME: 1000, M: 5000 });
	});

	it("scales with the quantity built and with the batch", () => {
		const choice = { components: new Map([[3, [4, 4, 3, 2, 2]]]) };
		expect(req(explode(bookcaseGraph(), 10, 3000, choice))).toEqual({ FRAME: 3000, L: 6000, M: 3000, S: 6000 });
		// A batch of 2 units: the line is the quantity for the two, so 3 units take 3/2 of it, rounded up per node.
		const batched = explode(bookcaseGraph({ batchMilli: 2000 }), 10, 3000, choice);
		expect(req(batched)).toEqual({ FRAME: 1500, L: 3000, M: 1500, S: 3000 });
		expect(batched.tree.find((n) => n.part.ref === "L")?.perParentMilli).toBe(2000);
	});

	it("treats a line with a fractional or oversized quantity as an ordinary line", () => {
		for (const qtyMilli of [2500, (MAX_SLOTS + 1) * 1000, 500]) {
			const e = explode(bookcaseGraph({ qtyMilli }), 10, 1000, { components: new Map([[3, [4, 4, 4]]]) });
			const node = e.tree.find((n) => n.lineId === 101);
			expect([node?.part.ref, node?.slots, node?.alternatives, node?.perParentMilli]).toEqual(["M", [], [], qtyMilli]);
			expect(e.tree.filter((n) => n.lineId === 101)).toHaveLength(1);
		}
		expect(slotCount({ qtyMilli: 24_000, alternativeIds: [2] })).toBe(24);
		expect(slotCount({ qtyMilli: 25_000, alternativeIds: [2] })).toBe(0);
		expect(slotCount({ qtyMilli: 5000, alternativeIds: [] })).toBe(0);
	});

	it("shares stock of made parts across positions and explosions, node by node", () => {
		const g = bookcaseGraph({ kind: "make" });
		const available = new Map([
			["3", 4000],
			["4", 1000],
		]);
		const first = explode(g, 10, 1000, { available, components: new Map([[3, [4, 4, 3, 3, 3]]]) });
		const byRef = Object.fromEntries(
			[...walkTree(first.tree)].filter((n) => n.lineId === 101).map((n) => [n.part.ref, n]),
		);
		// L is wanted twice, one in stock: one taken, one built (no assembly: flagged). M three of the four in stock.
		expect([byRef.L?.fromStockMilli, byRef.L?.toBuildMilli]).toEqual([1000, 1000]);
		expect([byRef.M?.fromStockMilli, byRef.M?.toBuildMilli]).toEqual([3000, 0]);
		const second = explode(g, 10, 1000, { available, components: new Map([[3, [3, 3, 3, 3, 3]]]) });
		const medium = [...walkTree(second.tree)].find((n) => n.part.ref === "M");
		expect([medium?.fromStockMilli, medium?.toBuildMilli]).toEqual([1000, 4000]); // only one left
	});

	it("drops alternatives that name no part or the component itself, and repeats", () => {
		const g = buildGraph(
			[part(1, "TOP", "make"), part(2, "A"), part(3, "B")],
			[{ id: 1, parentPartId: 1, code: "std", revision: "R1", status: "active" }],
			[
				{
					id: 1,
					assemblyId: 1,
					componentPartId: 2,
					qtyMilli: 2000,
					position: 1,
					notes: "",
					alternativeIds: [2, 99, 3, 3],
				},
			],
		);
		expect(g.assemblies.get(1)?.lines[0]?.alternativeIds).toEqual([3]);
	});

	it("reads alternatives as children when looking for a cycle", () => {
		const g = buildGraph(
			[part(1, "A", "make"), part(2, "B"), part(3, "C", "make")],
			[
				{ id: 1, parentPartId: 1, code: "std", revision: "R1", status: "active" },
				{ id: 3, parentPartId: 3, code: "std", revision: "R1", status: "active" },
			],
			[
				{ id: 1, assemblyId: 1, componentPartId: 2, qtyMilli: 1000, position: 1, notes: "", alternativeIds: [3] },
				{ id: 2, assemblyId: 3, componentPartId: 1, qtyMilli: 1000, position: 1, notes: "" },
			],
		);
		expect(findCycle(g)).toEqual(["A", "C", "A"]);
		g.assemblies.get(1)!.lines[0]!.alternativeIds = [];
		expect(findCycle(g)).toBeNull();
	});
});

describe("cost range (D222)", () => {
	it("gives the lowest and highest unit cost the line's candidates allow, through kits", () => {
		const g = bookcaseGraph();
		const calc = new CostCalculator(g);
		// Standard composition: 10.00 + 5 x 3.00. Range: five of the cheapest (2.00), five of the dearest (4.50).
		expect(calc.assembly(10).millicents).toBe(2_500_000);
		expect(calc.costRange(10)).toEqual({ minMillicents: 2_000_000, maxMillicents: 3_250_000, incomplete: false });
	});

	it("is the cost twice over without alternatives, and follows a kit's own range", () => {
		const g = buildGraph(
			[
				part(1, "TOP", "make"),
				part(2, "KIT", "kit"),
				part(3, "X", "buy", 100),
				part(4, "Y", "buy", 500),
				part(5, "Z", "buy", 50),
			],
			[
				{ id: 1, parentPartId: 1, code: "std", revision: "R1", status: "active" },
				{ id: 2, parentPartId: 2, code: "std", revision: "R1", status: "active" },
			],
			[
				{ id: 1, assemblyId: 1, componentPartId: 2, qtyMilli: 2000, position: 1, notes: "" },
				{ id: 2, assemblyId: 1, componentPartId: 5, qtyMilli: 1000, position: 2, notes: "" },
				{ id: 3, assemblyId: 2, componentPartId: 3, qtyMilli: 3000, position: 1, notes: "", alternativeIds: [4] },
			],
		);
		const range = new CostCalculator(g).costRange(1);
		// KIT: 3 x X (1.00) = 3.00 or 3 x Y (5.00) = 15.00; two kits and one Z (0.50): 6.50 to 30.50.
		expect(range).toEqual({ minMillicents: 650_000, maxMillicents: 3_050_000, incomplete: false });
		const plain = new CostCalculator(g).costRange(2);
		expect([plain.minMillicents, plain.maxMillicents]).toEqual([300_000, 1_500_000]);
	});

	it("flags an unknown candidate cost as incomplete and leaves it out of the range", () => {
		const g = buildGraph(
			[part(1, "TOP", "make"), part(2, "A", "buy", 100), part(3, "B", "buy", null)],
			[{ id: 1, parentPartId: 1, code: "std", revision: "R1", status: "active" }],
			[{ id: 1, assemblyId: 1, componentPartId: 2, qtyMilli: 2000, position: 1, notes: "", alternativeIds: [3] }],
		);
		expect(new CostCalculator(g).costRange(1)).toEqual({
			minMillicents: 200_000,
			maxMillicents: 200_000,
			incomplete: true,
		});
	});
});

describe("where-used and cycle checks read alternatives", () => {
	it("lists an assembly that names the part only as an alternative", async () => {
		const f = await bookcase();
		const rowsOf = await whereUsed(testDb(), f.large);
		expect(rowsOf.map((r) => [r.parentRef, r.depth, r.viaRef])).toEqual([["BOOKCASE", 1, "SHELF-L"]]);
		// And through a made part used by something else.
		const outer = await partIdOf("OUTER", "make");
		await insertRecipe(outer, [{ component: f.product, qtyMilli: 1000 }]);
		expect((await whereUsed(testDb(), f.large)).map((r) => [r.parentRef, r.depth])).toEqual([
			["BOOKCASE", 1],
			["OUTER", 2],
		]);
	});

	it("refuses an assembly that would contain its own parent through an alternative", async () => {
		const f = await bookcase();
		const db = testDb();
		// SHELF-S is only an alternative of BOOKCASE; making BOOKCASE a part of SHELF-S's recipe would close a loop.
		expect(await wouldCreateCycle(db, f.small, f.product)).toBe(true);
		expect(await wouldCreateCycle(db, f.small, f.frame)).toBe(false);
	});
});

const partIdOf = (ref: string, kind: "buy" | "make" = "buy") => insertPart(ref, kind);

describe("the editor's alternatives", () => {
	const add = (assemblyId: number, lineId: number, alternative: string) =>
		postForm(`/assemblies/${assemblyId}/lines/${lineId}/alternatives`, { alternative });
	const stored = async (lineId: number) =>
		(await one<{ a: string | null }>("SELECT alternative_part_ids AS a FROM assembly_lines WHERE id = ?", lineId)).a;

	it("adds an alternative in order, logs it and removes it", async () => {
		const f = await bookcase();
		const extra = await partIdOf("SHELF-XL");
		const res = await add(f.assemblyId, f.shelfLine, "SHELF-XL");
		expect(res.status).toBe(303);
		expect(res.headers.get("location")).toBe(`/assemblies/${f.assemblyId}`);
		expect(await stored(f.shelfLine)).toBe(`${f.small},${f.large},${extra}`);
		const log = await one<{ summary: string }>("SELECT summary FROM change_sets ORDER BY id DESC LIMIT 1");
		expect(log.summary).toBe("Add alternative SHELF-XL to SHELF-M in assembly BOOKCASE std Rev1");
		const removed = await postForm(
			`/assemblies/${f.assemblyId}/lines/${f.shelfLine}/alternatives/${f.small}/delete`,
			{},
		);
		expect(removed.status).toBe(303);
		expect(await stored(f.shelfLine)).toBe(`${f.large},${extra}`);
		const last = await one<{ summary: string }>("SELECT summary FROM change_sets ORDER BY id DESC LIMIT 1");
		expect(last.summary).toBe("Remove alternative SHELF-S from SHELF-M in assembly BOOKCASE std Rev1");
		// The last one removed clears the column.
		await postForm(`/assemblies/${f.assemblyId}/lines/${f.shelfLine}/alternatives/${f.large}/delete`, {});
		await postForm(`/assemblies/${f.assemblyId}/lines/${f.shelfLine}/alternatives/${extra}/delete`, {});
		expect(await stored(f.shelfLine)).toBeNull();
	});

	it("refuses what D219 forbids and says why", async () => {
		const f = await bookcase();
		const archived = await partIdOf("OLD");
		await seedSql(stmt("UPDATE parts SET archived = 1 WHERE id = ?", archived));
		await partIdOf("BY-THE-METRE");
		await seedSql(stmt("UPDATE parts SET unit = 'm' WHERE ref = 'BY-THE-METRE'"));
		const refused = async (alternative: string, key: string, extra = "") => {
			const res = await add(f.assemblyId, f.shelfLine, alternative);
			expect(res.status).toBe(303);
			expect(res.headers.get("location")).toBe(`/assemblies/${f.assemblyId}?err=${key}${extra}`);
		};
		await refused("NOPE", "unknown_part", "&ref=NOPE");
		await refused("OLD", "archived_part");
		await refused("SHELF-M", "alternative_same_part");
		await refused("SHELF-S", "alternative_duplicate");
		await refused("BY-THE-METRE", "alternative_unit", "&unit=pcs");
		await refused("BOOKCASE", "assembly_cycle", "&ref=BOOKCASE&parent=BOOKCASE");
		expect(await stored(f.shelfLine)).toBe(`${f.small},${f.large}`);
		// The message names what is wrong.
		const page = await (await request(`/assemblies/${f.assemblyId}?err=alternative_unit&unit=pcs`)).text();
		expect(page).toContain("same unit as the component (pcs)");
	});

	it("refuses an alternative on a line whose quantity does not allow it, and a quantity it cannot take", async () => {
		const f = await bookcase();
		const frameLine = (await one<{ id: number }>("SELECT id FROM assembly_lines WHERE component_part_id = ?", f.frame))
			.id;
		await partIdOf("SPARE-FRAME");
		await postForm(`/assemblies/${f.assemblyId}/lines/${frameLine}`, { qty: "1.5" });
		const res = await add(f.assemblyId, frameLine, "SPARE-FRAME");
		expect(res.headers.get("location")).toBe(`/assemblies/${f.assemblyId}?err=alternatives_whole_qty`);
		// The shelf line cannot become fractional or exceed 24 while it has alternatives…
		for (const qty of ["2.5", "25", "0.5"]) {
			const r = await postForm(`/assemblies/${f.assemblyId}/lines/${f.shelfLine}`, { qty });
			expect(r.headers.get("location")).toBe(`/assemblies/${f.assemblyId}?err=alternatives_whole_qty`);
		}
		expect((await one<{ q: number }>("SELECT qty_milli AS q FROM assembly_lines WHERE id = ?", f.shelfLine)).q).toBe(
			5000,
		);
		// …but may change to another whole quantity, and any quantity once it has none.
		expect(
			(await postForm(`/assemblies/${f.assemblyId}/lines/${f.shelfLine}`, { qty: "24" })).headers.get("location"),
		).toBe(`/assemblies/${f.assemblyId}`);
		await seedSql(stmt("UPDATE assembly_lines SET alternative_part_ids = NULL WHERE id = ?", f.shelfLine));
		await postForm(`/assemblies/${f.assemblyId}/lines/${f.shelfLine}`, { qty: "2.5" });
		expect((await one<{ q: number }>("SELECT qty_milli AS q FROM assembly_lines WHERE id = ?", f.shelfLine)).q).toBe(
			2500,
		);
	});

	it("refuses to change an archived assembly's alternatives, and a role that may not edit", async () => {
		const f = await bookcase();
		await partIdOf("SHELF-XL");
		await seedSql(stmt("UPDATE assemblies SET status = 'archived' WHERE id = ?", f.assemblyId));
		const res = await add(f.assemblyId, f.shelfLine, "SHELF-XL");
		expect(res.headers.get("location")).toBe(`/assemblies/${f.assemblyId}?err=assembly_archived`);
		const gone = await postForm(`/assemblies/${f.assemblyId}/lines/${f.shelfLine}/alternatives/${f.small}/delete`, {});
		expect(gone.headers.get("location")).toBe(`/assemblies/${f.assemblyId}?err=assembly_archived`);
		expect(await stored(f.shelfLine)).toBe(`${f.small},${f.large}`);
	});

	it("shows the alternatives on the editor, the tree and the part's recipe, with the add form only where it fits", async () => {
		const f = await bookcase();
		const editor = await (await request(`/assemblies/${f.assemblyId}`)).text();
		expect(editor).toContain("Alternatives:");
		expect(editor).toContain(`href="/parts/${f.small}"`);
		expect(editor).toContain("Add an alternative");
		expect(editor).toContain(`/assemblies/${f.assemblyId}/lines/${f.shelfLine}/alternatives/${f.small}/delete`);
		// Only the shelf line (a whole quantity, 1..24) offers the form: the frame line does too (qty 1), the count says it.
		expect(editor.match(/<summary[^>]*>Add an alternative/g)?.length).toBe(3);
		const tree = await (await request(`/assemblies/${f.assemblyId}/tree`)).text();
		expect(tree).toContain("Alternatives: SHELF-S, SHELF-L");
		const recipe = await (await request(`/parts/${f.product}`)).text();
		expect(recipe).toContain("Alternatives:");
		expect(recipe).toContain(`href="/parts/${f.large}"`);
	});

	it("hides the editing controls from a viewer but still lists the alternatives", async () => {
		const f = await bookcase();
		await setRole("viewer");
		const editor = await (await request(`/assemblies/${f.assemblyId}`, {}, NOT_ADMIN)).text();
		expect(editor).toContain("Alternatives:");
		expect(editor).not.toContain("Add an alternative");
		const denied = await postForm(
			`/assemblies/${f.assemblyId}/lines/${f.shelfLine}/alternatives`,
			{ alternative: "SHELF-S" },
			NOT_ADMIN,
		);
		expect(denied.status).toBe(403);
	});
});

describe("alternatives travel with their line", () => {
	it("are copied into a new revision and a copied variant, in order", async () => {
		const f = await bookcase();
		const res = await postForm(`/assemblies/${f.assemblyId}/revision`, {});
		expect(res.status).toBe(303);
		const copies = await rows<{ a: string | null; q: number }>(
			`SELECT l.alternative_part_ids AS a, l.qty_milli AS q FROM assembly_lines l JOIN assemblies b ON b.id = l.assembly_id
			 WHERE b.revision != 'Rev1' ORDER BY l.position`,
		);
		expect(copies.map((c) => c.a)).toEqual([null, `${f.small},${f.large}`, null]);
		const variant = await postForm("/assemblies", {
			parent_part_id: String(f.product),
			code: "wide",
			revision: "Rev1",
			notes: "",
			copy_from: String(f.assemblyId),
		});
		expect(variant.status).toBe(303);
		const wide = await rows<{ a: string | null }>(
			`SELECT l.alternative_part_ids AS a FROM assembly_lines l JOIN assemblies b ON b.id = l.assembly_id WHERE b.code = 'wide' ORDER BY l.position`,
		);
		expect(wide.map((w) => w.a)).toEqual([null, `${f.small},${f.large}`, null]);
	});

	it("keep their order through the graph and the recipe card", async () => {
		const f = await bookcase();
		const graph = await loadGraph(testDb());
		expect(graph.assemblies.get(f.assemblyId)?.lines.map((l) => l.alternativeIds)).toEqual([
			[],
			[f.small, f.large],
			[],
		]);
		const recipe = partRecipe(graph, new CostCalculator(graph), f.product);
		expect(recipe?.lines.map((l) => l.alternatives.map((a) => a.ref))).toEqual([[], ["SHELF-S", "SHELF-L"], []]);
		expect(idList([f.large, f.large, f.small])).toBe(`${f.large},${f.large},${f.small}`);
		expect(idList([])).toBeNull();
	});
});

describe("a part named as an alternative cannot be deleted (D219)", () => {
	it("is in use, like a part of a recipe, until it is taken off the line", async () => {
		const f = await bookcase();
		const refused = await postForm(`/parts/${f.small}/delete`, {});
		expect(refused.headers.get("location")).toBe(`/parts/${f.small}?err=in_use`);
		expect(await partId("SHELF-S")).toBe(f.small);
		await postForm(`/assemblies/${f.assemblyId}/lines/${f.shelfLine}/alternatives/${f.small}/delete`, {});
		const done = await postForm(`/parts/${f.small}/delete`, {});
		expect(done.headers.get("location")).toContain("/parts");
		expect(await rows("SELECT id FROM parts WHERE id = ?", f.small)).toEqual([]);
	});
});

describe("history of the id lists", () => {
	it("shows alternatives as part references in order, not raw ids", async () => {
		const f = await bookcase();
		await postForm(`/assemblies/${f.assemblyId}/lines/${f.shelfLine}/alternatives/${f.small}/delete`, {});
		const set = await one<{ id: number }>("SELECT id FROM change_sets ORDER BY id DESC LIMIT 1");
		const page = await (await request(`/history/${set.id}`)).text();
		expect(page).toContain("SHELF-S · SHELF-L");
		expect(page).toContain("SHELF-L");
		expect(page).not.toContain(`${f.small},${f.large}`);
	});
});
