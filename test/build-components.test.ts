// Components chosen per build (D220–D221, D225): the bookcase whose shelves a build takes in the order asked for. The
// pick list, shortages, completion, the actual cost and the composition on the build pages follow the choice.
import { describe, expect, it } from "vitest";
import { loadGraph } from "../src/domain/assemblies";
import {
	buildComponents,
	buildPickList,
	compositionText,
	openBuildComponents,
	readBuildValues,
	slotField,
	slotLines,
} from "../src/domain/builds";
import { computeShortages } from "../src/domain/purchasing";
import { onHandByKey } from "../src/domain/stock";
import { bookcase, insertRecipe } from "./alternatives-fixture";
import { insertMove, insertPart, one, postForm, request, rows, seedSql, stmt, testDb } from "./helpers";

type Bookcase = Awaited<ReturnType<typeof bookcase>>;

/** The form fields choosing a part per position, top to bottom. */
const slots = (f: Bookcase, ...parts: number[]) =>
	Object.fromEntries(parts.map((p, i) => [slotField(f.medium, i + 1), String(p)]));

async function plan(f: Bookcase, extra: Record<string, string> = {}) {
	const res = await postForm("/builds", {
		part_id: String(f.product),
		assembly_id: String(f.assemblyId),
		qty: "1",
		qty_in: "units",
		serial: "",
		planned_for: "2026-12-01",
		notes: "",
		when: "planned",
		...extra,
	});
	expect(res.status, await res.clone().text()).toBe(303);
	return Number(/\/builds\/(\d+)/.exec(res.headers.get("Location") ?? "")?.[1]);
}

const stored = async (buildId: number) =>
	(
		await rows<{ c: string }>("SELECT chosen_part_ids AS c FROM build_component_choices WHERE build_id = ?", buildId)
	).map((r) => r.c);

/** What the open build's pick list asks, by reference. */
async function pickOf(buildId: number) {
	const db = testDb();
	const b = await one<{ assembly_id: number; qty_milli: number }>("SELECT * FROM builds WHERE id = ?", buildId);
	const [graph, onHand, components] = await Promise.all([loadGraph(db), onHandByKey(db), buildComponents(db, buildId)]);
	const pick = buildPickList(
		graph,
		onHand,
		{ assemblyId: b.assembly_id, qtyMilli: b.qty_milli, serial: null, components },
		{ trackSerial: false },
		{},
		false,
	);
	return Object.fromEntries(pick.explosion.requirements.map((r) => [r.part.ref, r.qtyMilli]));
}

describe("the build forms", () => {
	it("ask a part per position of a line with alternatives, the component preselected", async () => {
		const f = await bookcase();
		const page = await (await request(`/builds/new?part_id=${f.product}`)).text();
		expect(page).toContain("Components");
		for (let n = 1; n <= 5; n++) expect(page).toContain(`name="slot:${f.medium}:${n}"`);
		expect(page).not.toContain(`name="slot:${f.medium}:6"`);
		expect(page).toContain("SHELF-M · 1");
		expect(page).toContain("SHELF-L — Part SHELF-L");
		expect(page).toMatch(new RegExp(`<option value="${f.medium}" selected`));
		// A product without alternatives asks for nothing.
		const plain = await insertPart("PLAIN", "make");
		await insertRecipe(plain, [{ component: f.frame, qtyMilli: 1000 }]);
		expect(await (await request(`/builds/new?part_id=${plain}`)).text()).not.toContain('name="slot:');
	});

	it("reads the form: a position left out or naming another part takes the component", async () => {
		const f = await bookcase();
		const graph = await loadGraph(testDb());
		const read = (form: Record<string, string>) =>
			readBuildValues(graph, { id: f.product }, f.assemblyId, form).components.get(f.medium);
		expect(read({})).toEqual([f.medium, f.medium, f.medium, f.medium, f.medium]);
		expect(read(slots(f, f.large, f.medium, f.medium, f.medium, f.small))).toEqual([
			f.large,
			f.medium,
			f.medium,
			f.medium,
			f.small,
		]);
		expect(
			read({
				[slotField(f.medium, 2)]: String(f.frame),
				[slotField(f.medium, 9)]: String(f.large),
				[slotField(f.medium, 3)]: "x",
			}),
		).toEqual([f.medium, f.medium, f.medium, f.medium, f.medium]);
		expect(slotLines(graph, f.assemblyId).map((s) => [s.part.ref, s.count, s.candidates.map((c) => c.ref)])).toEqual([
			["SHELF-M", 5, ["SHELF-M", "SHELF-S", "SHELF-L"]],
		]);
	});

	it("shares one choice between two lines of the same component, by the larger count", async () => {
		const f = await bookcase();
		const other = await insertPart("OTHER", "make");
		const { assemblyId } = await insertRecipe(other, [
			{ component: f.medium, qtyMilli: 2000, alternatives: [f.large] },
			{ component: f.medium, qtyMilli: 3000, alternatives: [f.small] },
		]);
		const [s] = slotLines(await loadGraph(testDb()), assemblyId);
		expect([s?.count, s?.candidates.map((c) => c.ref)]).toEqual([3, ["SHELF-M", "SHELF-L", "SHELF-S"]]);
	});
});

describe("planning a build with chosen components", () => {
	it("stores one part per position, in order, and the pick list asks for them", async () => {
		const f = await bookcase();
		const id = await plan(f, slots(f, f.large, f.medium, f.medium, f.medium, f.small));
		expect(await stored(id)).toEqual([`${f.large},${f.medium},${f.medium},${f.medium},${f.small}`]);
		expect(await pickOf(id)).toEqual({ DOOR: 1000, FRAME: 1000, "SHELF-S": 1000, "SHELF-M": 3000, "SHELF-L": 1000 });
		const set = await one<{ summary: string }>("SELECT summary FROM change_sets ORDER BY id DESC LIMIT 1");
		expect(set.summary).toBe("Plan build B-0001 of BOOKCASE");
		const page = await (await request(`/builds/${id}`)).text();
		expect(page).toContain("Components: SHELF-L · 3 × SHELF-M · SHELF-S");
		// The pick list shows the shelves taken, with their quantities.
		expect(page).toMatch(/SHELF-L[\s\S]*?SHELF-S/);
		// The history names the parts in order, not their ids.
		const log = await (
			await request(`/history/${(await one<{ id: number }>("SELECT max(id) AS id FROM change_sets")).id}`)
		).text();
		expect(log).toContain("SHELF-L · SHELF-M · SHELF-M · SHELF-M · SHELF-S");
	});

	it("stores the full list even when every position is the component", async () => {
		const f = await bookcase();
		const id = await plan(f);
		expect(await stored(id)).toEqual([`${f.medium},${f.medium},${f.medium},${f.medium},${f.medium}`]);
		expect(await pickOf(id)).toEqual({ DOOR: 1000, FRAME: 1000, "SHELF-M": 5000 });
	});

	it("scales with the quantity and leaves an assembly without alternatives unchanged", async () => {
		const f = await bookcase();
		const id = await plan(f, { qty: "2", ...slots(f, f.large, f.large, f.medium, f.small, f.small) });
		expect(await pickOf(id)).toEqual({ DOOR: 2000, FRAME: 2000, "SHELF-S": 4000, "SHELF-M": 2000, "SHELF-L": 4000 });
		const plain = await insertPart("PLAIN", "make");
		const { assemblyId } = await insertRecipe(plain, [{ component: f.frame, qtyMilli: 1000 }]);
		const res = await postForm("/builds", {
			part_id: String(plain),
			assembly_id: String(assemblyId),
			qty: "1",
			serial: "",
			planned_for: "",
			notes: "",
		});
		expect(res.status).toBe(303);
		expect(await rows("SELECT id FROM build_component_choices WHERE build_id != ?", id)).toEqual([]);
	});

	it("lists the composition in the builds list and counts it in the shortages", async () => {
		const f = await bookcase();
		const id = await plan(f, slots(f, f.large, f.medium, f.medium, f.medium, f.small));
		const list = await (await request("/builds")).text();
		expect(list).toContain("SHELF-L · 3 × SHELF-M · SHELF-S");
		// Nothing in stock: every part is short, by what the build chose rather than the standard composition.
		const s = await computeShortages(testDb());
		const need = Object.fromEntries(s.groups.flatMap((g) => g.lines).map((l) => [l.part.ref, l.needMilli]));
		expect(need).toEqual({ DOOR: 1000, FRAME: 1000, "SHELF-S": 1000, "SHELF-M": 3000, "SHELF-L": 1000 });
		expect([...(await openBuildComponents(testDb())).get(id)!]).toEqual([
			[f.medium, [f.large, f.medium, f.medium, f.medium, f.small]],
		]);
	});
});

describe("use stock or build now for a chosen alternative (D221)", () => {
	it("names the node of an alternative by its path, line-part, and applies the choice to it", async () => {
		const f = await bookcase();
		// SHELF-L is made from a sheet, and two are in stock.
		const sheet = await insertPart("SHEET", "buy", { costCents: 100 });
		await seedSql(stmt("UPDATE parts SET kind = 'make' WHERE id = ?", f.large));
		await insertRecipe(f.large, [{ component: sheet, qtyMilli: 2000 }]);
		await insertMove(f.large, 2000);
		const id = await plan(f, slots(f, f.large, f.large, f.medium, f.medium, f.medium));
		const db = testDb();
		const build = await one<{ assembly_id: number; qty_milli: number }>("SELECT * FROM builds WHERE id = ?", id);
		const pickWith = async (form: Record<string, string>) => {
			const [graph, onHand, components] = await Promise.all([loadGraph(db), onHandByKey(db), buildComponents(db, id)]);
			const pick = buildPickList(
				graph,
				onHand,
				{ assemblyId: build.assembly_id, qtyMilli: build.qty_milli, serial: null, components },
				{ trackSerial: false },
				form,
				false,
			);
			return Object.fromEntries(pick.explosion.requirements.map((r) => [r.part.ref, r.qtyMilli]));
		};
		// By default the two shelves come from stock; the sheet is not needed.
		expect(await pickWith({})).toEqual({ DOOR: 1000, FRAME: 1000, "SHELF-M": 3000, "SHELF-L": 2000 });
		const path = `${f.shelfLine}-${f.large}`;
		expect(await pickWith({ [`choice:${path}`]: "build" })).toEqual({
			DOOR: 1000,
			FRAME: 1000,
			SHEET: 4000,
			"SHELF-M": 3000,
		});
		// The pick list page offers the choice under that path, and the completion form posts it back.
		const page = await (await request(`/builds/${id}`)).text();
		expect(page).toContain(`name="choice:${path}"`);
	});
});

describe("editing the choice of an open build", () => {
	it("shows the stored choice, changes it and the pick list follows", async () => {
		const f = await bookcase();
		const id = await plan(f, slots(f, f.large, f.medium, f.medium, f.medium, f.small));
		const page = await (await request(`/builds/${id}`)).text();
		expect(page).toMatch(new RegExp(`name="slot:${f.medium}:1"[\\s\\S]*?<option value="${f.large}" selected`));
		const res = await postForm(`/builds/${id}`, {
			serial: "",
			planned_for: "2026-12-01",
			notes: "",
			...slots(f, f.small, f.small, f.small, f.small, f.small),
		});
		expect(res.status, await res.clone().text()).toBe(303);
		expect(await stored(id)).toEqual([`${f.small},${f.small},${f.small},${f.small},${f.small}`]);
		expect(await pickOf(id)).toEqual({ DOOR: 1000, FRAME: 1000, "SHELF-S": 5000 });
		const set = await one<{ summary: string }>("SELECT summary FROM change_sets ORDER BY id DESC LIMIT 1");
		expect(set.summary).toBe("Edit build B-0001");
		// One change set, one undo: the choice before comes back.
		const undo = await postForm(
			`/history/${(await one<{ id: number }>("SELECT max(id) AS id FROM change_sets")).id}/revert`,
			{},
		);
		expect(undo.status, await undo.clone().text()).toBe(303);
		expect(await stored(id)).toEqual([`${f.large},${f.medium},${f.medium},${f.medium},${f.small}`]);
	});
});

describe("completing a build with chosen components", () => {
	it("consumes the chosen parts and costs the unit from them", async () => {
		const f = await bookcase();
		for (const p of [f.small, f.medium, f.large, f.frame, f.door]) await insertMove(p, 10_000);
		const id = await plan(f, slots(f, f.large, f.medium, f.medium, f.medium, f.small));
		const done = await postForm(`/builds/${id}/complete`, {});
		expect(done.headers.get("Location")).toBe(`/builds/${id}?ok=completed`);
		const used = await rows<{ ref: string; q: number }>(
			`SELECT p.ref, m.qty_milli AS q FROM stock_moves m JOIN parts p ON p.id = m.part_id
			 WHERE m.ref_type = 'build' AND m.reason = 'build_consume' ORDER BY p.ref`,
		);
		expect(used).toEqual([
			{ ref: "DOOR", q: -1000 },
			{ ref: "FRAME", q: -1000 },
			{ ref: "SHELF-L", q: -1000 },
			{ ref: "SHELF-M", q: -3000 },
			{ ref: "SHELF-S", q: -1000 },
		]);
		expect(await rows("SELECT p.ref FROM build_lines l JOIN parts p ON p.id = l.part_id ORDER BY p.ref")).toHaveLength(
			5,
		);
		// 10.00 + 4.50 + 3 x 3.00 + 2.00 + 7.00 = 32.50, where the standard composition costs 32.00.
		const output = await one<{ u: number }>(
			"SELECT unit_cost_cents AS u FROM stock_moves WHERE reason = 'build_output'",
		);
		expect(output.u).toBe(3250);
		// The composition stays on the finished build.
		expect(await (await request(`/builds/${id}`)).text()).toContain("Components: SHELF-L · 3 × SHELF-M · SHELF-S");
	});

	it("records a finished build with chosen components in one step", async () => {
		const f = await bookcase();
		for (const p of [f.small, f.medium, f.large, f.frame, f.door]) await insertMove(p, 10_000);
		const res = await postForm("/builds", {
			part_id: String(f.product),
			assembly_id: String(f.assemblyId),
			qty: "1",
			qty_in: "units",
			serial: "",
			notes: "",
			when: "done",
			...slots(f, f.small, f.small, f.small, f.small, f.large),
		});
		expect(res.status, await res.clone().text()).toBe(303);
		const id = Number(/\/builds\/(\d+)\?ok=recorded/.exec(res.headers.get("Location") ?? "")?.[1]);
		expect(await stored(id)).toEqual([`${f.small},${f.small},${f.small},${f.small},${f.large}`]);
		const used = await rows<{ ref: string; q: number }>(
			`SELECT p.ref, m.qty_milli AS q FROM stock_moves m JOIN parts p ON p.id = m.part_id
			 WHERE m.reason = 'build_consume' AND p.ref LIKE 'SHELF-%' ORDER BY p.ref`,
		);
		expect(used).toEqual([
			{ ref: "SHELF-L", q: -1000 },
			{ ref: "SHELF-S", q: -4000 },
		]);
		// 10.00 + 4 x 2.00 + 4.50 + 7.00
		expect(
			(await one<{ u: number }>("SELECT unit_cost_cents AS u FROM stock_moves WHERE reason = 'build_output'")).u,
		).toBe(2950);
	});
});

describe("composition text (D225)", () => {
	it("groups runs of the same part and separates components with a semicolon", () => {
		expect(compositionText([["L", "M", "M", "M", "S"]])).toBe("L · 3 × M · S");
		expect(compositionText([["M", "M", "M", "M", "M"]])).toBe("5 × M");
		// The same part twice, apart, is two runs: the order is what the workshop made.
		expect(compositionText([["M", "L", "M"]])).toBe("M · L · M");
		expect(compositionText([["A", "A"], [], ["B"]])).toBe("2 × A; B");
		expect(compositionText([])).toBe("");
	});
});
