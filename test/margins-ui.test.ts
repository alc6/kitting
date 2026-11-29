import { describe, expect, it } from "vitest";
import { buildActualCost, marginOf } from "../src/domain/margins";
import { formatMoney, formatPercent } from "../src/lib/units";
import {
	assemblyId,
	changeSql,
	insertPart,
	loadDemo,
	one,
	partId,
	postForm,
	request,
	rows,
	seedSql,
	stmt,
	testDb,
} from "./helpers";

const html = async (path: string, headers: Record<string, string> = {}) => {
	const res = await request(path, { headers });
	expect(res.status, path).toBe(200);
	return res.text();
};

/** The table row (<tr>…</tr>) holding this link. */
function rowWith(page: string, href: string): string {
	const at = page.indexOf(`href="${href}"`);
	expect(at, `no link to ${href}`).toBeGreaterThan(-1);
	const start = page.lastIndexOf("<tr", at);
	return page.slice(start, page.indexOf("</tr>", at));
}

const saleHistory = (assembly: number) =>
	rows<{ kind: string; part_id: number; assembly_id: number; price_cents: number | null; source: string }>(
		"SELECT kind, part_id, assembly_id, price_cents, source FROM price_history WHERE assembly_id = ? ORDER BY id",
		assembly,
	);

/** Plans and completes one LAMP-DESK std build (serial-tracked product and components). */
async function completeLampBuild(): Promise<number> {
	const res = await postForm("/builds", {
		part_id: String(await partId("LAMP-DESK")),
		assembly_id: String(await assemblyId("LAMP-DESK")),
		qty: "1",
		serial: "L-1",
		planned_for: "",
		notes: "",
	});
	const id = Number(/\/builds\/(\d+)/.exec(res.headers.get("Location") ?? "")?.[1]);
	const pick = await html(`/builds/${id}`);
	const fields: Record<string, string> = {};
	for (const m of pick.matchAll(/name="(serial:\d+:\d+)"/g)) fields[m[1] as string] = `S-${m[1]}`;
	expect((await postForm(`/builds/${id}/complete`, fields)).status).toBe(303);
	return id;
}

describe("margins page", () => {
	it("lists each sellable variant with its planned margin, rate and markup", async () => {
		await loadDemo({ stock: false });
		const std = await assemblyId("LAMP-DESK");
		const warm = await assemblyId("LAMP-DESK", "warm");
		const page = await html("/margins");
		expect(page).not.toMatch(/\sstyle=/);
		const stdRow = rowWith(page, `/assemblies/${std}`);
		expect(stdRow).toContain(`href="/parts/${await partId("LAMP-DESK")}"`);
		for (const value of ["€89.00", "€37.83", "€51.17", "57.5\u00a0%", "135.3\u00a0%"]) expect(stdRow).toContain(value);
		expect(stdRow).toContain('title="Incomplete cost: some components have no known cost."'); // MANUAL
		expect(stdRow).not.toContain("own price");
		const warmRow = rowWith(page, `/assemblies/${warm}`);
		expect(warmRow).toContain("€94.00");
		expect(warmRow).toContain("own price");
		// Parts without a selling price are not listed; the legend explains both percentages.
		expect(page).not.toContain(">ARM-ASSY</a>");
		expect(page).toContain("Rate = margin ÷ selling price. Markup = margin ÷ cost.");
		expect(page).toContain("Planned rate below the 30.0\u00a0% threshold.");
		expect(page).toMatch(/Sellable items<\/span>[\s\S]*?>2<\/div>/);
		expect(page).toMatch(/Incomplete cost<\/span>[\s\S]*?>2<\/div>/);
		expect(page).toMatch(/Low margin<\/span>[\s\S]*?>0<\/div>/);
	});

	it("speaks French: taux de marque and taux de marge", async () => {
		await loadDemo({ stock: false });
		const page = await html("/margins", { Cookie: "kitting_lang=fr" });
		expect(page).toContain("Taux de marque = marge ÷ prix de vente. Taux de marge = marge ÷ coût.");
		expect(page).toContain("57,5\u00a0%");
		expect(page).toContain("89,00 €");
	});

	it("filters by completed builds and exports the table as CSV", async () => {
		await loadDemo({ stock: false });
		const std = await assemblyId("LAMP-DESK");
		const warm = await assemblyId("LAMP-DESK", "warm");
		const planned = await html("/margins?show=planned");
		expect(planned).toContain(`href="/assemblies/${std}"`);
		expect(planned).toContain(`href="/assemblies/${warm}"`);
		expect(planned).toMatch(/href="\/margins\?show=planned"[^>]*data-state="on"/);
		expect(planned).toContain('href="/margins?show=planned&amp;format=csv"');
		const built = await html("/margins?show=built");
		expect(built).not.toContain(`href="/assemblies/${std}"`);
		expect(built).toContain("Nothing here yet.");

		const res = await request("/margins?format=csv");
		expect(res.headers.get("Content-Type")).toContain("text/csv");
		const csv = await res.text();
		expect(csv.split("\n")[0]?.trim()).toBe(
			"part_ref,part_name,variant,revision,composition,own_price,sale_price,planned_cost,planned_cost_min,planned_cost_max,planned_incomplete,planned_margin,planned_rate_pct,planned_markup_pct,done_builds,actual_cost,actual_incomplete,actual_margin,actual_rate_pct",
		);
		expect(csv).toContain("LAMP-DESK,Modular desk lamp,std,Rev2,,,89.00,37.83,37.83,37.83,yes,51.17,57.5,135.3,0,,,,");
		expect(csv).toContain("LAMP-DESK,Modular desk lamp,warm,Rev1,,yes,94.00,");
		expect(await (await request("/margins?show=built&format=csv")).text()).not.toContain("LAMP-DESK");
	});

	it("switches between the planned and the actual cost columns, keeping the row filter and the whole CSV", async () => {
		await loadDemo({ stock: false });
		await completeLampBuild();
		const std = await assemblyId("LAMP-DESK");
		const heads = (page: string) =>
			[...page.slice(page.indexOf("<thead"), page.indexOf("</thead>")).matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map(
				(m) => m[1]?.replace(/<[^>]+>/g, "").trim(),
			);

		// Default: the planned group, no sideways scroll needed (8 columns).
		const planned = await html("/margins");
		expect(heads(planned)).toEqual([
			"Product",
			"Variant",
			"Selling price",
			"Cost",
			"Margin",
			"Rate",
			"Markup",
			"History",
		]);
		expect(planned).toMatch(/href="\/margins"[^>]*data-state="on"[^>]*>Planned cost/);
		expect(planned).toMatch(/href="\/margins\?cost=actual"[^>]*data-state="off"[^>]*>Actual cost/);
		expect(rowWith(planned, `/assemblies/${std}`)).toContain("€37.83");

		const actual = await html("/margins?cost=actual");
		expect(heads(actual)).toEqual([
			"Product",
			"Variant",
			"Selling price",
			"Builds",
			"Cost",
			"Margin",
			"Rate",
			"History",
		]);
		expect(actual).toMatch(/href="\/margins\?cost=actual"[^>]*data-state="on"[^>]*>Actual cost/);
		const row = rowWith(actual, `/assemblies/${std}`);
		expect(row).toContain("€89.00");
		expect(row).not.toContain("135.3"); // the planned markup is not in this group
		// Anything else than "actual" is the planned group.
		expect(heads(await html("/margins?cost=nonsense"))).toContain("Markup");

		// The row filter and the cost group travel together; the CSV link keeps both.
		const both = await html("/margins?show=built&cost=actual");
		expect(both).toContain('href="/margins?show=planned&amp;cost=actual"');
		expect(both).toContain('href="/margins?show=built"'); // back to the planned group
		expect(both).toContain('href="/margins?show=built&amp;cost=actual&amp;format=csv"');
		expect(both).toContain(`href="/assemblies/${std}"`);
		expect(both).not.toContain(`href="/assemblies/${await assemblyId("LAMP-DESK", "warm")}"`);

		// The CSV has every column whichever group is shown.
		const csvPlanned = await (await request("/margins?format=csv")).text();
		const csvActual = await (await request("/margins?cost=actual&format=csv")).text();
		expect(csvActual).toBe(csvPlanned);
		expect(csvPlanned.split("\n")[0]).toContain("planned_markup_pct,done_builds,actual_cost");
	});

	it("points to the parts list when nothing has a selling price", async () => {
		const page = await html("/margins");
		expect(page).toContain("No selling price yet");
		expect(page).toMatch(/<a href="\/parts"[^>]*>(?:<svg[\s\S]*?<\/svg>)?Go to parts<\/a>/);
	});
});

describe("variant selling price on the assembly page", () => {
	it("shows the effective price and planned margin, saves an own price and logs it", async () => {
		await loadDemo({ stock: false });
		const lamp = await partId("LAMP-DESK");
		const std = await assemblyId("LAMP-DESK");
		const editor = await html(`/assemblies/${std}`);
		expect(editor).not.toMatch(/\sstyle=/);
		expect(editor).toContain(`action="/assemblies/${std}/sale-price"`);
		expect(editor).toContain("(€89.00)"); // the part's price, as the hint of the empty field
		expect(editor).toMatch(/€51\.17<\/span> · 57\.5\u00a0%/); // planned margin in the header
		// The other tabs carry the same summary.
		expect(await html(`/assemblies/${std}/tree`)).toMatch(/€51\.17<\/span> · 57\.5\u00a0%/);

		const res = await postForm(`/assemblies/${std}/sale-price`, { sale_price: "99,50" });
		expect(res.status).toBe(303);
		expect(res.headers.get("Location")).toBe(`/assemblies/${std}?ok=saved`);
		expect(await one("SELECT sale_price_cents FROM assemblies WHERE id = ?", std)).toEqual({ sale_price_cents: 9950 });
		expect(await saleHistory(std)).toEqual([
			{ kind: "sale", part_id: lamp, assembly_id: std, price_cents: 9950, source: "form" },
		]);
		const saved = await html(`/assemblies/${std}?ok=saved`);
		expect(saved).toContain('value="99.50"');
		expect(saved).toMatch(/€61\.67<\/span> · 62\.0\u00a0%/); // 99.50 − 37.83
		expect(rowWith(await html("/margins"), `/assemblies/${std}`)).toContain("own price");

		// Saving the same price again logs nothing.
		await postForm(`/assemblies/${std}/sale-price`, { sale_price: "99.50" });
		expect(await saleHistory(std)).toHaveLength(1);

		// An invalid amount is refused and changes nothing.
		const bad = await postForm(`/assemblies/${std}/sale-price`, { sale_price: "abc" });
		expect(bad.status).toBe(422);
		expect(await bad.text()).toContain("Not a valid amount (up to 2 decimals).");
		expect(await one("SELECT sale_price_cents FROM assemblies WHERE id = ?", std)).toEqual({ sale_price_cents: 9950 });
	});

	it("falls back to the part's price when cleared", async () => {
		await loadDemo({ stock: false });
		const warm = await assemblyId("LAMP-DESK", "warm");
		const before = (await saleHistory(warm)).length;
		expect((await postForm(`/assemblies/${warm}/sale-price`, { sale_price: "" })).status).toBe(303);
		expect(await one("SELECT sale_price_cents FROM assemblies WHERE id = ?", warm)).toEqual({ sale_price_cents: null });
		const history = await saleHistory(warm);
		expect(history).toHaveLength(before + 1);
		expect(history.at(-1)).toMatchObject({ kind: "sale", assembly_id: warm, price_cents: null });
		const editor = await html(`/assemblies/${warm}`);
		expect(editor).toContain('name="sale_price" type="text" value=""');
		const row = rowWith(await html("/margins"), `/assemblies/${warm}`);
		expect(row).toContain("€89.00");
		expect(row).not.toContain("own price");
	});

	it("keeps the variant's own price on a new revision, so Margins still lists it once activated (D166)", async () => {
		await loadDemo({ stock: false });
		const lamp = await partId("LAMP-DESK");
		const rev1 = await assemblyId("LAMP-DESK", "warm");
		const before = await one<{ id: number }>("SELECT max(id) AS id FROM change_sets");
		expect((await postForm(`/assemblies/${rev1}/revision`, {})).status).toBe(303);
		const rev2 = await assemblyId("LAMP-DESK", "warm", "Rev2");
		expect(await one("SELECT sale_price_cents FROM assemblies WHERE id = ?", rev2)).toEqual({ sale_price_cents: 9400 });
		// Logged like any price, in the same change set as the revision.
		expect(await saleHistory(rev2)).toEqual([
			{ kind: "sale", part_id: lamp, assembly_id: rev2, price_cents: 9400, source: "form" },
		]);
		expect(await rows("SELECT id FROM change_sets WHERE id > ?", before.id)).toHaveLength(1);
		expect(await html(`/assemblies/${rev2}`)).toContain('name="sale_price" type="text" value="94.00"');

		expect((await postForm(`/assemblies/${rev2}/activate`, {})).status).toBe(303);
		const page = await html("/margins");
		const row = rowWith(page, `/assemblies/${rev2}`);
		expect(row).toContain("€94.00");
		expect(row).toContain("own price");
		expect(page).not.toContain(`href="/assemblies/${rev1}"`);
	});

	it("starts a copy as a new variant without its own price: the part's applies (D166)", async () => {
		await loadDemo({ stock: false });
		const lamp = await partId("LAMP-DESK");
		const warm = await assemblyId("LAMP-DESK", "warm");
		const copy = { parent_part_id: String(lamp), revision: "Rev1", notes: "", copy_from: String(warm) };
		expect((await postForm("/assemblies", { ...copy, code: "cool" })).status).toBe(303);
		const cool = await assemblyId("LAMP-DESK", "cool", "Rev1");
		expect(await one("SELECT sale_price_cents FROM assemblies WHERE id = ?", cool)).toEqual({ sale_price_cents: null });
		expect(await saleHistory(cool)).toEqual([]);
		// The same variant code under a new revision is a new revision of that variant: it keeps the price.
		expect((await postForm("/assemblies", { ...copy, code: "warm", revision: "Rev5" })).status).toBe(303);
		const rev5 = await assemblyId("LAMP-DESK", "warm", "Rev5");
		expect(await one("SELECT sale_price_cents FROM assemblies WHERE id = ?", rev5)).toEqual({ sale_price_cents: 9400 });
		// A copy of another part's assembly never takes its price.
		await seedSql(stmt("UPDATE assemblies SET sale_price_cents = 5000 WHERE id = ?", await assemblyId("ARM-ASSY")));
		const res = await postForm("/assemblies", {
			parent_part_id: String(await partId("BASE-ASSY")),
			code: "std",
			revision: "Rev9",
			notes: "",
			copy_from: String(await assemblyId("ARM-ASSY")),
		});
		expect(res.status).toBe(303);
		expect(
			await one("SELECT sale_price_cents FROM assemblies WHERE id = ?", await assemblyId("BASE-ASSY", "std", "Rev9")),
		).toEqual({ sale_price_cents: null });
	});

	it("refuses to change the price of an archived assembly", async () => {
		await loadDemo({ stock: false });
		const rev1 = await assemblyId("LAMP-DESK", "std", "Rev1");
		const res = await postForm(`/assemblies/${rev1}/sale-price`, { sale_price: "10" });
		expect(res.headers.get("Location")).toBe(`/assemblies/${rev1}?err=assembly_archived`);
		expect(await one("SELECT sale_price_cents FROM assemblies WHERE id = ?", rev1)).toEqual({ sale_price_cents: null });
		expect(await saleHistory(rev1)).toEqual([]);
		const page = await html(`/assemblies/${rev1}?err=assembly_archived`);
		expect(page).toContain("Archived assemblies are read-only.");
		expect(page).not.toContain(`action="/assemblies/${rev1}/sale-price"`);
	});
});

describe("actual cost and margin of a completed build", () => {
	it("shows both costs, clearly labelled, and the margin at the variant's price", async () => {
		await loadDemo();
		const id = await completeLampBuild();
		const actual = await buildActualCost(testDb(), id);
		expect(actual?.unitCents).toBeGreaterThan(0);
		const margin = marginOf(8900, actual?.unitCents ?? null);
		const page = await html(`/builds/${id}`);
		expect(page).not.toMatch(/\sstyle=/);
		expect(page).toContain("Recorded cost (standard)");
		expect(page).toContain("€37.83"); // frozen at completion, at standard cost
		expect(page).toContain("Actual unit cost (average)");
		expect(page).toContain(formatMoney(actual?.unitCents ?? 0));
		expect(page).toContain("Margin per unit");
		expect(page).toContain(formatMoney(margin?.marginCents ?? 0));
		expect(page).toContain(`Rate ${formatPercent(margin?.rateBp ?? 0)} on a selling price of €89.00.`);
		// The hint follows the costing replay (whether MANUAL, counted without a cost, flags the build).
		expect(page).toContain(
			actual?.incomplete
				? "Some consumed parts had no known cost: understated."
				: "Per unit, at the weighted average cost of what was consumed.",
		);

		// The margins page now counts the build for the std variant only.
		const std = await assemblyId("LAMP-DESK");
		const warm = await assemblyId("LAMP-DESK", "warm");
		const built = await html("/margins?show=built");
		expect(built).toContain(`href="/assemblies/${std}"`);
		expect(built).not.toContain(`href="/assemblies/${warm}"`);
		expect(rowWith(built, `/assemblies/${std}`)).toContain(formatMoney(actual?.unitCents ?? 0));
		const planned = await html("/margins?show=planned");
		expect(planned).toContain(`href="/assemblies/${warm}"`);
		expect(planned).not.toContain(`href="/assemblies/${std}"`);
	});

	it("shows no margin card when the product has no selling price", async () => {
		await loadDemo();
		const res = await postForm("/builds", {
			part_id: String(await partId("ARM-ASSY")),
			assembly_id: String(await assemblyId("ARM-ASSY")),
			qty: "2",
			serial: "",
			planned_for: "",
			notes: "",
		});
		const id = Number(/\/builds\/(\d+)/.exec(res.headers.get("Location") ?? "")?.[1]);
		expect((await postForm(`/builds/${id}/complete`, {})).status).toBe(303);
		const page = await html(`/builds/${id}`);
		expect(page).toContain("Actual unit cost (average)");
		expect(page).not.toContain("Margin per unit");
	});

	it("flags an actual cost built from parts of unknown cost", async () => {
		const top = await insertPart("TOP", "make");
		await insertPart("CELL", "buy"); // no cost and no stock: consumed at an unknown cost
		await changeSql("Price TOP", stmt("UPDATE parts SET sale_price_cents = 1500 WHERE id = ?", top));
		await postForm("/assemblies", {
			parent_part_id: String(top),
			code: "std",
			revision: "Rev1",
			notes: "",
			copy_from: "",
		});
		const assembly = (await one<{ id: number }>("SELECT id FROM assemblies WHERE parent_part_id = ?", top)).id;
		await postForm(`/assemblies/${assembly}/lines`, { component: "CELL", qty: "1", notes: "" });
		await postForm(`/assemblies/${assembly}/activate`, {});
		const res = await postForm("/builds", {
			part_id: String(top),
			assembly_id: String(assembly),
			qty: "1",
			serial: "",
			planned_for: "",
			notes: "",
		});
		const id = Number(/\/builds\/(\d+)/.exec(res.headers.get("Location") ?? "")?.[1]);
		expect((await postForm(`/builds/${id}/complete`, {})).status).toBe(303);
		expect(await buildActualCost(testDb(), id)).toEqual({ unitCents: 0, incomplete: true });
		const page = await html(`/builds/${id}`);
		const card = (label: string) =>
			new RegExp(`border-warning/40" data-slot="stat"><div[^>]*><span[^>]*>${label.replace(/[()]/g, "\\$&")}</span>`);
		expect(page).toMatch(card("Actual unit cost (average)"));
		expect(page).toContain("Some consumed parts had no known cost: understated.");
		// 15.00 − 0.00: a 100 % rate, still in warning because the cost is understated.
		expect(page).toMatch(card("Margin per unit"));
		expect(page).toContain("Rate 100.0\u00a0% on a selling price of €15.00.");
	});
});
