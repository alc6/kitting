// CSV and alternatives on a recipe line (D219, D224): the optional alternatives column of assemblies.csv.
import { describe, expect, it } from "vitest";
import { type ImportPlan, importerFor, planImport } from "../src/domain/import";
import { toCsv } from "../src/lib/csv";
import { importCsv, rows, testDb } from "./helpers";

const plan = (csv: string): Promise<ImportPlan> =>
	planImport({ db: testDb(), locale: "en" }, "assemblies", csv) as Promise<ImportPlan>;
const keys = (p: ImportPlan) => p.errors.map((e) => `${e.line}:${e.column ?? ""}:${e.key}`);
const actions = (p: ImportPlan) => p.rows.map((r) => r.action);

const HEAD = "parent_ref,component_ref,qty,alternatives\n";

async function setup() {
	await importCsv(
		"parts",
		"ref,name,kind,unit\nBOOKCASE,Bookcase,make,pcs\nS,Shelf S,buy,pcs\nM,Shelf M,buy,pcs\nL,Shelf L,buy,pcs\nFRAME,Frame,buy,pcs\nWIRE,Wire,buy,m\n",
	);
}

const lines = () =>
	rows<{ ref: string; qty_milli: number; alternatives: string | null }>(
		`SELECT c.ref, l.qty_milli, (
			SELECT group_concat(p.ref, '|') FROM (SELECT id, ref FROM parts) p
			WHERE ',' || l.alternative_part_ids || ',' LIKE '%,' || p.id || ',%'
		 ) AS alternatives
		 FROM assembly_lines l JOIN parts c ON c.id = l.component_part_id JOIN assemblies a ON a.id = l.assembly_id
		 ORDER BY l.position`,
	);
const stored = async () =>
	(await rows<{ a: string | null }>("SELECT alternative_part_ids AS a FROM assembly_lines ORDER BY position")).map(
		(r) => r.a,
	);
const idOf = async (ref: string) => (await rows<{ id: number }>("SELECT id FROM parts WHERE ref = ?", ref))[0]?.id;

describe("assemblies.csv alternatives column", () => {
	it("lists the alternatives of a line, in the order written", async () => {
		await setup();
		const csv = `${HEAD}BOOKCASE,M,5,L|S\nBOOKCASE,FRAME,1,\n`;
		const p = await plan(csv);
		expect(p.errors).toEqual([]);
		await importCsv("assemblies", csv);
		expect(await stored()).toEqual([`${await idOf("L")},${await idOf("S")}`, null]);
		expect((await lines()).map((l) => l.qty_milli)).toEqual([5000, 1000]);
	});

	it("round-trips through the export as unchanged, and a changed list is an update that names it", async () => {
		await setup();
		await importCsv("assemblies", `${HEAD}BOOKCASE,M,5,L|S\nBOOKCASE,FRAME,1,\n`);
		const importer = importerFor("assemblies");
		if (!importer) throw new Error("importer");
		const exported = await importer.exportRows({ db: testDb(), locale: "en" });
		expect(exported.map((r) => r[12])).toEqual(["L|S", ""]);
		const header = importer.columns ?? [];
		expect(header.at(-1)).toBe("alternatives");
		expect(actions(await plan(toCsv([header, ...exported])))).toEqual(["unchanged"]);

		// The same parts in another order are a change: the order is what the workshop sees.
		const reordered = await plan(`${HEAD}BOOKCASE,M,5,S|L\nBOOKCASE,FRAME,1,\n`);
		expect(actions(reordered)).toEqual(["update"]);
		expect(reordered.rows[0]?.changes).toEqual(["M alternatives: L, S → S, L"]);
		const cleared = await plan(`${HEAD}BOOKCASE,M,5,\nBOOKCASE,FRAME,1,\n`);
		expect(cleared.rows[0]?.changes).toEqual(["M alternatives: L, S → ∅"]);
	});

	it("keeps the alternatives of the line it replaces when the column is absent", async () => {
		await setup();
		await importCsv("assemblies", `${HEAD}BOOKCASE,M,5,L|S\nBOOKCASE,FRAME,1,\n`);
		const kept = await plan("parent_ref,component_ref,qty,notes\nBOOKCASE,M,5,top to bottom\nBOOKCASE,FRAME,1,\n");
		expect(kept.errors).toEqual([]);
		await importCsv(
			"assemblies",
			"parent_ref,component_ref,qty,notes\nBOOKCASE,M,3,top to bottom\nBOOKCASE,FRAME,1,\n",
		);
		expect(await stored()).toEqual([`${await idOf("L")},${await idOf("S")}`, null]);
		// Written with the column empty, they are cleared.
		await importCsv("assemblies", `${HEAD}BOOKCASE,M,3,\nBOOKCASE,FRAME,1,\n`);
		expect(await stored()).toEqual([null, null]);
	});

	it("refuses what the editor refuses, on the alternatives column", async () => {
		await setup();
		const p = await plan(
			`${HEAD}BOOKCASE,M,5,NOPE\nBOOKCASE,M,5,M\nBOOKCASE,M,5,L|L\nBOOKCASE,M,5,WIRE\nBOOKCASE,M,2.5,L\nBOOKCASE,M,25,L\nBOOKCASE,FRAME,1,BOOKCASE\n`,
		);
		expect(keys(p)).toEqual([
			"2:alternatives:unknown_part",
			"3:alternatives:alternative_same_part",
			"4:alternatives:alternative_duplicate",
			"5:alternatives:alternative_unit",
			"6:alternatives:alternatives_whole_qty",
			"7:alternatives:alternatives_whole_qty",
			"8:alternatives:assembly_cycle",
		]);
	});

	it("refuses a kept list on a quantity it cannot take, and a cycle through an alternative", async () => {
		await setup();
		await importCsv("assemblies", `${HEAD}BOOKCASE,M,5,L|S\n`);
		const fractional = await plan("parent_ref,component_ref,qty\nBOOKCASE,M,2.5\n");
		expect(keys(fractional)).toEqual(["2:qty:alternatives_whole_qty"]);
		// L made of the bookcase would close a loop through the alternative.
		await importCsv("parts", "ref,name,kind\nL,Shelf L,make\n");
		const loop = await plan("parent_ref,component_ref,qty\nL,BOOKCASE,1\n");
		expect(loop.errors.map((e) => e.key)).toEqual(["assembly_cycle_path"]);
	});
});
