// The cost range of a recipe with alternatives (D222): on the assembly pages, the part's recipe card and Margins.
import { describe, expect, it } from "vitest";
import { marginReport } from "../src/domain/margins";
import { bookcase } from "./alternatives-fixture";
import { NOT_ADMIN, request, seedSql, setRole, stmt, testDb } from "./helpers";

/** The bookcase sold for 60.00: standard composition 32.00 (10 + 5 x 3 + 7); the shelves alone range 2.00 to 4.50. */
async function pricedBookcase() {
	const f = await bookcase();
	await seedSql(stmt("UPDATE parts SET sale_price_cents = 6000 WHERE id = ?", f.product));
	return f;
}

describe("cost range", () => {
	it("shows under the cost of the editor, the diagram and the part's recipe", async () => {
		const f = await pricedBookcase();
		// Lowest 10 + 5 x 2.00 + 7 = 27.00; highest 10 + 5 x 4.50 + 7 = 39.50.
		for (const path of [`/assemblies/${f.assemblyId}`, `/assemblies/${f.assemblyId}/diagram`, `/parts/${f.product}`]) {
			const page = await (await request(path)).text();
			expect(page, path).toMatch(/27\.00\s*–\s*[^<]*39\.50 depending on the components chosen/);
		}
	});

	it("is left out when the choice cannot change the cost, and for a role that does not see costs", async () => {
		const f = await pricedBookcase();
		await seedSql(stmt("UPDATE assembly_lines SET alternative_part_ids = NULL WHERE id = ?", f.shelfLine));
		expect(await (await request(`/assemblies/${f.assemblyId}`)).text()).not.toContain("depending on the components");
		await seedSql(
			stmt("UPDATE assembly_lines SET alternative_part_ids = ? WHERE id = ?", `${f.small},${f.large}`, f.shelfLine),
		);
		await setRole("operator");
		const page = await (await request(`/assemblies/${f.assemblyId}`, {}, NOT_ADMIN)).text();
		expect(page).not.toContain("depending on the components");
		expect(page).not.toContain("27.00");
	});

	it("gives Margins a cost range and the rates it gives, the standard composition staying the row's", async () => {
		const f = await pricedBookcase();
		const [row] = (await marginReport(testDb())).filter((r) => r.part.id === f.product);
		expect(row?.plannedCostCents).toBe(3200);
		expect(row?.planned?.marginCents).toBe(2800);
		expect(row?.plannedRange).toEqual({
			minCents: 2700,
			maxCents: 3950,
			atMin: { marginCents: 3300, rateBp: 5500, markupBp: 12222 },
			atMax: { marginCents: 2050, rateBp: 3417, markupBp: 5190 },
		});
		const page = await (await request("/margins")).text();
		expect(page).toMatch(/27\.00[^<]*<\/span>\s*–\s*<span[^>]*>[^<]*39\.50/);
		// The rate at the highest cost to the rate at the lowest.
		expect(page).toMatch(/34\.2\s*%[^–]*–[^%]*55(\.0)?\s*%/);
		const csv = (await (await request("/margins?format=csv")).text()).split("\n");
		const header = csv[0]?.split(",") ?? [];
		expect(header.slice(header.indexOf("planned_cost"), header.indexOf("planned_cost") + 3)).toEqual([
			"planned_cost",
			"planned_cost_min",
			"planned_cost_max",
		]);
		const cells = csv.find((l) => l.startsWith("BOOKCASE"))?.split(",") ?? [];
		const at = header.indexOf("planned_cost");
		expect(cells.slice(at, at + 3)).toEqual(["32.00", "27.00", "39.50"]);
	});

	it("leaves a row without alternatives as it was, both ends the planned cost in the CSV", async () => {
		const f = await pricedBookcase();
		await seedSql(stmt("UPDATE assembly_lines SET alternative_part_ids = NULL WHERE id = ?", f.shelfLine));
		const [row] = (await marginReport(testDb())).filter((r) => r.part.id === f.product);
		expect(row?.plannedRange).toBeNull();
		const csv = (await (await request("/margins?format=csv")).text()).split("\n");
		const header = csv[0]?.split(",") ?? [];
		const cells = csv.find((l) => l.startsWith("BOOKCASE"))?.split(",") ?? [];
		const at = header.indexOf("planned_cost");
		expect(cells.slice(at, at + 3)).toEqual(["32.00", "32.00", "32.00"]);
	});
});
