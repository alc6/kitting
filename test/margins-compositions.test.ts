// Margins by composition (D227): a sub-row per composition in use under the variant, its CSV rows, and the planned cost
// of an open build on its page.
import { describe, expect, it } from "vitest";
import { marginReport } from "../src/domain/margins";
import { bookcase } from "./alternatives-fixture";
import { insertMove, NOT_ADMIN, postForm, request, seedSql, setRole, stmt, testDb } from "./helpers";

type Bookcase = Awaited<ReturnType<typeof bookcase>>;

const html = async (path: string) => {
	const res = await request(path);
	expect(res.status, path).toBe(200);
	return res.text();
};

/** The bookcase sold for 60.00: the standard composition costs 32.00 (10 + 5 x 3 + 7). */
async function pricedBookcase() {
	const f = await bookcase();
	await seedSql(stmt("UPDATE parts SET sale_price_cents = 6000 WHERE id = ?", f.product));
	return f;
}

/** Plans a build of the bookcase with a part per position, top to bottom (none: the form's default). */
async function plan(f: Bookcase, ...parts: number[]) {
	const res = await postForm("/builds", {
		part_id: String(f.product),
		assembly_id: String(f.assemblyId),
		qty: "1",
		qty_in: "units",
		serial: "",
		planned_for: "2026-12-01",
		notes: "",
		when: "planned",
		...Object.fromEntries(parts.map((p, i) => [`slot:${f.medium}:${i + 1}`, String(p)])),
	});
	expect(res.status, await res.clone().text()).toBe(303);
	return Number(/\/builds\/(\d+)/.exec(res.headers.get("Location") ?? "")?.[1]);
}

const MIXED = "SHELF-L · 3 × SHELF-M · SHELF-S";

/**
 * Four builds: two of the mixed composition (L, M, M, M, S: 32.50), one of five small shelves (27.00), one with no
 * stored choice (the standard composition: 32.00), and a cancelled one of five large shelves that no row may show.
 */
async function seedBuilds(f: Bookcase) {
	const a = await plan(f, f.large, f.medium, f.medium, f.medium, f.small);
	const b = await plan(f, f.large, f.medium, f.medium, f.medium, f.small);
	const small = await plan(f, f.small, f.small, f.small, f.small, f.small);
	const standard = await plan(f);
	const cancelled = await plan(f, f.large, f.large, f.large, f.large, f.large);
	// A build planned before choices existed has none stored.
	await seedSql(stmt("DELETE FROM build_component_choices WHERE build_id = ?", standard));
	await seedSql(stmt("UPDATE builds SET status = 'cancelled' WHERE id = ?", cancelled));
	return { a, b, small, standard, cancelled };
}

/** The table rows (<tr>…</tr>) of the page, as text. */
const tableRows = (page: string) => [...page.matchAll(/<tr[\s\S]*?<\/tr>/g)].map((m) => m[0]);

describe("marginReport compositions", () => {
	it("groups the builds by what they chose, standard for a build with no choice, cancelled ones left out", async () => {
		const f = await pricedBookcase();
		const b = await seedBuilds(f);
		const [row] = (await marginReport(testDb())).filter((r) => r.part.id === f.product);
		expect(row?.compositions.map((c) => [c.text, c.builds.map((x) => x.id), c.plannedCostCents])).toEqual([
			["5 × SHELF-S", [b.small], 2700],
			["5 × SHELF-M", [b.standard], 3200],
			[MIXED, [b.a, b.b], 3250],
		]);
		const mixed = row?.compositions[2];
		expect(mixed?.builds.map((x) => x.status)).toEqual(["planned", "planned"]);
		expect(mixed?.planned).toEqual({ marginCents: 2750, rateBp: 4583, markupBp: 8462 });
		expect(mixed?.doneBuilds).toBe(0);
		expect(mixed?.actual).toBeNull();
		// The row itself is unchanged.
		expect(row?.plannedCostCents).toBe(3200);
	});

	it("is empty without alternatives, and without a build", async () => {
		const f = await pricedBookcase();
		expect((await marginReport(testDb())).find((r) => r.part.id === f.product)?.compositions).toEqual([]);
		await plan(f, f.small, f.small, f.small, f.small, f.small);
		await seedSql(stmt("UPDATE assembly_lines SET alternative_part_ids = NULL WHERE id = ?", f.shelfLine));
		expect((await marginReport(testDb())).find((r) => r.part.id === f.product)?.compositions).toEqual([]);
	});

	it("reads a short list as the standard composition, and a part the line does not accept as the component", async () => {
		const f = await pricedBookcase();
		const short = await plan(f);
		await seedSql(
			stmt("UPDATE build_component_choices SET chosen_part_ids = ? WHERE build_id = ?", `${f.small},${f.small}`, short),
		);
		const bad = await plan(f);
		await seedSql(
			stmt(
				"UPDATE build_component_choices SET chosen_part_ids = ? WHERE build_id = ?",
				`${f.frame},${f.small},${f.medium},${f.medium},${f.medium}`,
				bad,
			),
		);
		const [row] = (await marginReport(testDb())).filter((r) => r.part.id === f.product);
		expect(row?.compositions.map((c) => [c.text, c.builds.map((x) => x.id)])).toEqual([
			["2 × SHELF-S · 3 × SHELF-M", [short]],
			["SHELF-M · SHELF-S · 3 × SHELF-M", [bad]],
		]);
	});

	it("costs the average actual cost of the done builds of a composition", async () => {
		const f = await pricedBookcase();
		for (const p of [f.small, f.medium, f.large, f.frame, f.door]) await insertMove(p, 10_000);
		const b = await seedBuilds(f);
		expect((await postForm(`/builds/${b.a}/complete`, {})).status).toBe(303);
		const [row] = (await marginReport(testDb())).filter((r) => r.part.id === f.product);
		const mixed = row?.compositions.find((c) => c.text === MIXED);
		expect(mixed?.builds.map((x) => [x.id, x.status])).toEqual([
			[b.a, "done"],
			[b.b, "planned"],
		]);
		expect(mixed?.doneBuilds).toBe(1);
		expect(mixed?.actualCostCents).toBe(3250);
		expect(mixed?.actual?.marginCents).toBe(2750);
		// The variant's row counts the same done build.
		expect(row?.doneBuilds).toBe(1);
		expect(row?.actualCostCents).toBe(3250);
		const standard = row?.compositions.find((c) => c.text === "5 × SHELF-M");
		expect(standard?.doneBuilds).toBe(0);
		expect(standard?.actualCostCents).toBeNull();
	});
});

describe("margins page", () => {
	it("lists a sub-row per composition under its variant, with its builds as links", async () => {
		const f = await pricedBookcase();
		const b = await seedBuilds(f);
		const page = await html("/margins");
		expect(page).not.toMatch(/\sstyle=/);
		const trs = tableRows(page);
		const at = trs.findIndex((r) => r.includes(`href="/parts/${f.product}"`));
		expect(at).toBeGreaterThan(-1);
		const [small, standard, mixed] = trs.slice(at + 1, at + 4) as [string, string, string];
		expect(trs[at + 4]).toBeUndefined();
		// Sorted by planned cost; the product and price cells are empty.
		expect(small).toContain("5 × SHELF-S");
		expect(small).toContain(`href="/builds/${b.small}"`);
		expect(small).toContain("€27.00");
		expect(small).toContain("€33.00"); // margin
		expect(small).toContain("55.0 %");
		expect(small).toContain("122.2 %");
		expect(small).not.toContain(`href="/parts/`);
		expect(small).not.toContain("€60.00");
		expect(standard).toContain("5 × SHELF-M");
		expect(standard).toContain(`href="/builds/${b.standard}"`);
		expect(standard).toContain("€32.00");
		expect(mixed).toContain(MIXED);
		expect(mixed).toContain(`href="/builds/${b.a}"`);
		expect(mixed).toContain(`href="/builds/${b.b}"`);
		expect(mixed).toContain("€32.50");
		expect(mixed).toContain("€27.50");
		// The cancelled build is nowhere, and a sub-row has no history button.
		expect(page).not.toContain(`href="/builds/${b.cancelled}"`);
		expect(small).not.toContain("/margins/assemblies/");
		expect(page).toContain("With compositions");
		expect(page).toContain("Variants only");
	});

	it("shows the done builds and the average actual cost in the Actual cost view", async () => {
		const f = await pricedBookcase();
		for (const p of [f.small, f.medium, f.large, f.frame, f.door]) await insertMove(p, 10_000);
		const b = await seedBuilds(f);
		expect((await postForm(`/builds/${b.a}/complete`, {})).status).toBe(303);
		const page = await html("/margins?cost=actual");
		const trs = tableRows(page);
		const at = trs.findIndex((r) => r.includes(`href="/parts/${f.product}"`));
		const [small, , mixed] = trs.slice(at + 1, at + 4) as [string, string, string];
		// No done build: a dash where the cost would be.
		expect(small).toContain("5 × SHELF-S");
		expect(small).not.toContain("€27.00");
		expect(small).toMatch(/text-muted-foreground[^>]*>0<\/td>/);
		expect(mixed).toContain(MIXED);
		expect(mixed).toMatch(/>1<\/td>/);
		expect(mixed).toContain("€32.50");
		expect(mixed).toContain("€27.50");
		expect(mixed).toContain("45.8 %");
		// The filter follows the variant: it has a done build.
		expect(await html("/margins?cost=actual&show=built")).toContain("5 × SHELF-S");
		expect(await html("/margins?show=planned")).not.toContain(MIXED);
	});

	it("hides the sub-rows with detail=variants, the other parameters kept in every toggle", async () => {
		const f = await pricedBookcase();
		await seedBuilds(f);
		const page = await html("/margins?detail=variants&cost=actual");
		expect(page).not.toContain(MIXED);
		expect(page).toContain(`href="/margins?cost=actual"`);
		expect(page).toContain(`href="/margins?cost=actual&amp;detail=variants"`);
		expect(page).toContain(`href="/margins?detail=variants"`);
		expect(page).toContain(`href="/margins?show=built&amp;cost=actual&amp;detail=variants"`);
		expect(page).toContain(`href="/margins?cost=actual&amp;detail=variants&amp;format=csv"`);
		expect(await html("/margins?detail=compositions")).toContain(MIXED);
	});

	it("offers the toggle only when a variant has compositions", async () => {
		const f = await pricedBookcase();
		expect(await html("/margins")).not.toContain("Variants only");
		await plan(f, f.small, f.small, f.small, f.small, f.small);
		expect(await html("/margins")).toContain("Variants only");
		await seedSql(stmt("UPDATE assembly_lines SET alternative_part_ids = NULL WHERE id = ?", f.shelfLine));
		expect(await html("/margins")).not.toContain("Variants only");
	});

	it("says it in French", async () => {
		const f = await pricedBookcase();
		await plan(f, f.small, f.small, f.small, f.small, f.small);
		const page = await (await request("/margins", { headers: { Cookie: "kitting_lang=fr" } })).text();
		expect(page).toContain("Avec compositions");
		expect(page).toContain("Variantes seules");
	});

	it("exports a row per composition after its variant's, the composition column empty on the variant", async () => {
		const f = await pricedBookcase();
		await seedBuilds(f);
		const csv = (await html("/margins?format=csv&detail=variants")).trim().split("\n");
		const header = csv[0]?.split(",") ?? [];
		expect(header.slice(header.indexOf("revision"), header.indexOf("revision") + 3)).toEqual([
			"revision",
			"composition",
			"own_price",
		]);
		const cell = (line: string, name: string) => line.split(",")[header.indexOf(name)];
		const lines = csv.slice(1).filter((l) => l.startsWith("BOOKCASE"));
		expect(lines).toHaveLength(4);
		const [variant, small, standard, mixed] = lines as [string, string, string, string];
		expect(cell(variant, "composition")).toBe("");
		expect(cell(variant, "planned_cost")).toBe("32.00");
		expect(cell(variant, "planned_cost_min")).toBe("27.00");
		expect(cell(variant, "planned_cost_max")).toBe("39.50");
		// The composition's cost is all three planned cost columns.
		expect(cell(small, "composition")).toBe("5 × SHELF-S");
		for (const name of ["planned_cost", "planned_cost_min", "planned_cost_max"]) {
			expect(cell(small, name)).toBe("27.00");
			expect(cell(standard, name)).toBe("32.00");
		}
		expect(cell(small, "sale_price")).toBe("60.00");
		expect(cell(small, "planned_margin")).toBe("33.00");
		expect(cell(small, "planned_rate_pct")).toBe("55.0");
		expect(cell(small, "planned_markup_pct")).toBe("122.2");
		expect(cell(small, "done_builds")).toBe("0");
		expect(cell(small, "actual_cost")).toBe("");
		expect(cell(mixed, "composition")).toBe(MIXED);
		expect(cell(mixed, "planned_cost")).toBe("32.50");
		// The same with the sub-rows hidden on the page: the CSV does not follow `detail=`.
		expect((await html("/margins?format=csv")).trim().split("\n")).toEqual(csv);
	});
});

describe("the page of an open build", () => {
	it("shows the planned unit cost and margin of its composition", async () => {
		const f = await pricedBookcase();
		const b = await seedBuilds(f);
		const page = await html(`/builds/${b.a}`);
		expect(page).toContain("Planned unit cost");
		expect(page).toContain("€32.50");
		expect(page).toContain("Planned margin");
		expect(page).toContain("€27.50");
		expect(page).toContain("Rate 45.8 % on a selling price of €60.00.");
		expect(page).not.toContain("Actual unit cost");
		// A build with no stored choice is the standard composition.
		const standard = await html(`/builds/${b.standard}`);
		expect(standard).toContain("€32.00");
		expect(standard).toContain("€28.00");
		expect(await html(`/builds/${b.small}`)).toContain("€27.00");
	});

	it("shows no margin without a selling price, a dash for an unknown cost, and nothing to a role without costs", async () => {
		const f = await bookcase();
		const id = await plan(f, f.large, f.medium, f.medium, f.medium, f.small);
		const noPrice = await html(`/builds/${id}`);
		expect(noPrice).toContain("Planned unit cost");
		expect(noPrice).toContain("€32.50");
		expect(noPrice).not.toContain("Planned margin");
		await seedSql(stmt("UPDATE parts SET cost_cents = NULL WHERE id = ?", f.large));
		const unknown = await html(`/builds/${id}`);
		expect(unknown).toContain("Some components have no known cost: understated.");
		await setRole("operator");
		const hidden = await (await request(`/builds/${id}`, {}, NOT_ADMIN)).text();
		expect(hidden).not.toContain("Planned unit cost");
		expect(hidden).not.toContain("Planned margin");
		expect(hidden).not.toContain("€");
	});

	it("leaves a finished build as it was", async () => {
		const f = await pricedBookcase();
		for (const p of [f.small, f.medium, f.large, f.frame, f.door]) await insertMove(p, 10_000);
		const id = await plan(f, f.large, f.medium, f.medium, f.medium, f.small);
		expect((await postForm(`/builds/${id}/complete`, {})).status).toBe(303);
		const page = await html(`/builds/${id}`);
		expect(page).toContain("Actual unit cost");
		expect(page).not.toContain("Planned unit cost");
	});
});
