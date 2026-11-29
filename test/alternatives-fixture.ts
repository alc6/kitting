// A fictional bookcase for the tests of components chosen per build (D219–D225): its recipe has a line "5 × SHELF-M" with
// alternatives SHELF-S and SHELF-L, beside a frame and a door that take none.
import { insertPart, returnedId, seedSql, stmt } from "./helpers";

/** Inserts an active assembly of `parentId` with these lines (component, qty milli, alternatives); returns the ids. */
export async function insertRecipe(
	parentId: number,
	lines: { component: number; qtyMilli: number; alternatives?: number[] }[],
	opts: { code?: string; revision?: string; status?: string; batchMilli?: number } = {},
) {
	const [a] = await seedSql(
		stmt(
			`INSERT INTO assemblies (parent_part_id, code, revision, status, batch_qty_milli, created_by, updated_by)
			 VALUES (?, ?, ?, ?, ?, 'seed', 'seed') RETURNING id`,
			parentId,
			opts.code ?? "std",
			opts.revision ?? "Rev1",
			opts.status ?? "active",
			opts.batchMilli ?? 1000,
		),
	);
	const assemblyId = returnedId(a);
	const results = await seedSql(
		...lines.map((l, i) =>
			stmt(
				`INSERT INTO assembly_lines (assembly_id, component_part_id, qty_milli, position, alternative_part_ids, created_by, updated_by)
				 VALUES (?, ?, ?, ?, ?, 'seed', 'seed') RETURNING id`,
				assemblyId,
				l.component,
				l.qtyMilli,
				i + 1,
				l.alternatives?.length ? l.alternatives.join(",") : null,
			),
		),
	);
	return { assemblyId, lineIds: results.map((r) => returnedId(r)) };
}

/**
 * The bookcase: BOOKCASE (make) = FRAME × 1, SHELF-M × 5 (alternatives SHELF-S, SHELF-L), DOOR × 1. Shelves cost 2.00,
 * 3.00 and 4.50 euros, the frame 10.00 and the door 7.00.
 */
export async function bookcase() {
	const small = await insertPart("SHELF-S", "buy", { costCents: 200 });
	const medium = await insertPart("SHELF-M", "buy", { costCents: 300 });
	const large = await insertPart("SHELF-L", "buy", { costCents: 450 });
	const frame = await insertPart("FRAME", "buy", { costCents: 1000 });
	const door = await insertPart("DOOR", "buy", { costCents: 700 });
	const product = await insertPart("BOOKCASE", "make");
	const { assemblyId, lineIds } = await insertRecipe(product, [
		{ component: frame, qtyMilli: 1000 },
		{ component: medium, qtyMilli: 5000, alternatives: [small, large] },
		{ component: door, qtyMilli: 1000 },
	]);
	return { small, medium, large, frame, door, product, assemblyId, shelfLine: lineIds[1] as number };
}
