// catalog:write tools (D127): parts, suppliers and assemblies, through the same validation and statement builders as
// the pages. Assemblies change only through draft revisions: set_assembly_lines never edits an active assembly in place, and
// activate_assembly is the separate, explicit step (D128).
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { type Assembly, assemblies, PART_KINDS, type Part, parts } from "../db/schema";
import {
	ALTERNATIVES_QTY_VARS,
	type AlternativeProblem,
	activateStatements,
	alternativeError,
	alternativesQtyOk,
	archivedAssemblyCycles,
	assemblyInput,
	assemblyLabel,
	assemblyLineInput,
	checkProduction,
	componentError,
	createAssemblyStatements,
	DEFAULT_CODE,
	DEFAULT_REVISION,
	findAssembly,
	getAssemblyLines,
	keptSalePrice,
	type LineOptions,
	loadGraph,
	newAssemblyErrors,
	nextRevision,
	productionInput,
	productionOf,
	replaceAssemblyLinesStatements,
	setAssemblyStatusStatement,
	setProductionStatement,
} from "../domain/assemblies";
import { copyFilesStatement } from "../domain/files";
import { findMachineTypeByName, machineTypeOptions } from "../domain/machines";
import { getOffer } from "../domain/offers";
import { idsOf } from "../domain/option-keys";
import { loadOptions, optionsOf } from "../domain/options";
import { archivePartStatement, checkPart, getPart, partToForm, savePartStatements } from "../domain/parts";
import { binCode, locationInput, locationOf, resolveBin, setLocationStatements } from "../domain/storage";
import {
	createSupplierStatement,
	findSupplierByName,
	supplierInput,
	supplierNameTaken,
	supplierToForm,
	updateSupplierStatement,
} from "../domain/suppliers";
import { fmt } from "../i18n";
import type { Statement } from "../lib/db";
import { chunks } from "../lib/sql";
import { formatQtyInput } from "../lib/units";
import { validate } from "../lib/validation";
import type { Db } from "../types";
import {
	assemblySelector,
	decimal,
	errorMessage,
	findPart,
	formValue,
	NOTHING_CHANGED,
	partByRef,
	partRef,
	refuse,
	resolveAssembly,
	saveChange,
	type ToolContext,
	ToolError,
	type ToolSpec,
	tool,
	writes,
} from "./kit";
import { locationView } from "./location-tools";
import { chooseInput, fixedInput, lineRules, rulesView } from "./options";

const now = () => new Date().toISOString();

const partView = (p: Part) => ({
	ref: p.ref,
	name: p.name,
	kind: p.kind,
	unit: p.unit,
	trackSerial: p.trackSerial,
	archived: p.archived,
	notes: p.notes,
	minStockMilli: p.minStockMilli,
});

const assemblyView = (
	b: Pick<
		Assembly,
		"id" | "code" | "revision" | "status" | "batchQtyMilli" | "machineTypeId" | "machineMinutes" | "salePriceCents"
	>,
	partRef: string,
	machineNames?: Map<number, string>,
) => ({
	assemblyId: b.id,
	part: partRef,
	code: b.code,
	revision: b.revision,
	status: b.status,
	batchMilli: b.batchQtyMilli,
	// The variant's own selling price (null: the part's applies).
	salePriceCents: b.salePriceCents,
	...(machineNames
		? {
				machineType: b.machineTypeId === null ? null : (machineNames.get(b.machineTypeId) ?? null),
				machineMinutes: b.machineMinutes,
			}
		: {}),
});

/** Part fields a catalogue tool may set (prices go through prices:write, supplier terms through offers). */
const partFields = {
	name: z.string().max(200).describe('Name, e.g. "Desk lamp".'),
	kind: z
		.enum(PART_KINDS)
		.describe(
			"buy: purchased; make: built from an assembly, stocked; kit: phantom assembly, never stocked; fee: cost only.",
		),
	unit: z.string().max(20).describe('Unit of quantities, e.g. "pcs" (the default), "m", "kg".'),
	track_serial: z.boolean().describe("One serial number per unit (buy and make parts only)."),
	notes: z.string().max(2000),
	min_stock: decimal(
		'Minimum stock in the part\'s unit, e.g. "20": the part raises a stock alert when its on-hand quantity falls below it (buy and make parts only; null: none).',
	).nullable(),
};

const createPart = tool({
	name: "create_part",
	title: "Create a part",
	description:
		"Creates a part in the catalogue, with the same checks as the part form (unique reference ignoring case, serial tracking and a minimum stock only for buy and make parts). Prices and supplier offers are set separately (set_standard_cost, set_sale_price, upsert_supplier_offer).",
	rule: { scope: "catalog:write", action: "parts.edit" },
	annotations: writes({ destructive: false, idempotent: false }),
	input: z.object({
		ref: z.string().max(64).describe('Unique reference: letters, digits and - _ . / (e.g. "LED-5W-CW").'),
		name: partFields.name,
		kind: partFields.kind,
		unit: partFields.unit.optional(),
		track_serial: partFields.track_serial.default(false),
		notes: partFields.notes.default(""),
		min_stock: partFields.min_stock.optional(),
	}),
	run: async (a, ctx) => {
		const form = {
			ref: a.ref,
			name: a.name,
			kind: a.kind,
			unit: a.unit ?? "",
			track_serial: formValue(a.track_serial),
			notes: a.notes,
			min_stock: formValue(a.min_stock),
		};
		const v = await checkPart(ctx.db, form);
		if (!v.ok) refuse(v.errors, { ref: v.clashRef ?? "" });
		const { change } = await saveChange(
			ctx,
			fmt(ctx.t.history.summaries.partCreate, { ref: v.data.ref }),
			savePartStatements(ctx.db, v.data, undefined, "form", ctx.user, now()),
		);
		const created = await partByRef(ctx.db, v.data.ref);
		return { ...change, part: partView(created) };
	},
});

/**
 * The statements setting a part's home location from update_part's `location` (D208), checked as on the part's
 * Location page: none when it is already there with this note. A note left out is kept.
 */
async function partLocationChange(ctx: ToolContext, part: Part, input: { bin: string; note?: string | undefined }) {
	const current = await locationOf(ctx.db, part.id);
	const v = validate(locationInput, { bin: input.bin, note: input.note ?? current?.note ?? "" });
	if (!v.ok) refuse(v.errors, {}, { bin: "location.bin", note: "location.note" });
	const resolved = await resolveBin(ctx.db, v.data.bin);
	if (!resolved.ok) refuse({ bin: resolved.error }, {}, { bin: "location" });
	const bin = resolved.bin;
	const level = bin?.level ?? null;
	const position = level === null ? null : (bin?.position ?? null);
	const same = bin
		? current?.unit.id === bin.unit.id &&
			current.level === level &&
			current.position === position &&
			current.note === v.data.note
		: current === undefined;
	return {
		statements: same ? [] : await setLocationStatements(ctx.db, part.id, bin, v.data.note, ctx.user, now()),
		summary: bin
			? fmt(ctx.t.history.summaries.partLocationSet, { ref: part.ref, bin: binCode(bin.unit.code, level, position) })
			: fmt(ctx.t.history.summaries.partLocationClear, { ref: part.ref }),
	};
}

const updatePart = tool({
	name: "update_part",
	title: "Edit a part",
	description:
		"Changes a part's reference, name, kind, unit, serial tracking, minimum stock (null: none), notes or location (where it is kept); fields left out keep their value. Same checks as the part form (a part with stock moves cannot become a kit or fee, a part with assemblies stays make or kit) and the part's Location page (a bin of the plan, get_location lists them). Prices and offers are not changed here.",
	rule: { scope: "catalog:write", action: "parts.edit" },
	annotations: writes({ destructive: true, idempotent: true }),
	input: z.object({
		ref: partRef,
		new_ref: z.string().max(64).optional().describe("A new reference, to rename the part."),
		name: partFields.name.optional(),
		kind: partFields.kind.optional(),
		unit: partFields.unit.optional(),
		track_serial: partFields.track_serial.optional(),
		notes: partFields.notes.optional(),
		min_stock: partFields.min_stock.optional(),
		location: z
			.object({
				bin: z
					.string()
					.max(40)
					.describe(
						'The bin where the part is kept: "A-2-3" (unit A, level 2 from the floor, position 3 from the left facing it), "A-2" (anywhere on level 2) or "A" (anywhere in the unit, or a floor area). An empty string clears the location.',
					),
				note: z
					.string()
					.max(200)
					.optional()
					.describe('A note for whoever looks for it, e.g. "antistatic bags". Left out: kept.'),
			})
			.optional()
			.describe("Where the part is kept, on the workshop plan: one home location per part."),
	}),
	run: async (a, ctx) => {
		const part = await partByRef(ctx.db, a.ref);
		const fields = [a.new_ref, a.name, a.kind, a.unit, a.track_serial, a.notes, a.min_stock];
		// Only the location: the part's own row is left alone and the change is named after the location.
		const onlyLocation = a.location !== undefined && fields.every((f) => f === undefined);
		let partStatements: Statement[] = [];
		let ref = part.ref;
		if (!onlyLocation) {
			const offer = part.supplierId ? await getOffer(ctx.db, part.id, part.supplierId) : undefined;
			// The current values (prices and preferred offer terms included), with the given fields replaced.
			const form: Record<string, string> = { ...partToForm(part, "en", offer) };
			if (a.new_ref !== undefined) form.ref = a.new_ref;
			if (a.name !== undefined) form.name = a.name;
			if (a.kind !== undefined) form.kind = a.kind;
			if (a.unit !== undefined) form.unit = a.unit;
			if (a.track_serial !== undefined) form.track_serial = formValue(a.track_serial);
			if (a.notes !== undefined) form.notes = a.notes;
			if (a.min_stock !== undefined) form.min_stock = formValue(a.min_stock);
			const v = await checkPart(ctx.db, form, part);
			if (!v.ok) refuse(v.errors, { ref: v.clashRef ?? "" }, { ref: "new_ref" });
			partStatements = savePartStatements(ctx.db, v.data, { part, offer }, "form", ctx.user, now());
			ref = v.data.ref;
		}
		const located = a.location ? await partLocationChange(ctx, part, a.location) : undefined;
		const statements = [...partStatements, ...(located?.statements ?? [])];
		const summary = onlyLocation && located ? located.summary : fmt(ctx.t.history.summaries.partEdit, { ref });
		const { change } = statements.length ? await saveChange(ctx, summary, statements) : { change: NOTHING_CHANGED };
		const [updated, location] = await Promise.all([getPart(ctx.db, part.id), locationOf(ctx.db, part.id)]);
		return { ...change, part: updated ? { ...partView(updated), location: locationView(location) } : null };
	},
});

// ---------------------------------------------------------------------------
// Suppliers

const supplierFields = {
	email: z.string().max(200).describe("Ordering email address."),
	phone: z.string().max(50),
	notes: z.string().max(2000),
};

const supplierView = (s: { name: string; email: string; phone: string; notes: string }) => ({
	name: s.name,
	email: s.email,
	phone: s.phone,
	notes: s.notes,
});

const createSupplier = tool({
	name: "create_supplier",
	title: "Create a supplier",
	description: "Creates a supplier (its name must be new, ignoring case). Offers are added with upsert_supplier_offer.",
	rule: { scope: "catalog:write", action: "suppliers.edit" },
	annotations: writes({ destructive: false, idempotent: false }),
	input: z.object({
		name: z.string().max(200),
		email: supplierFields.email.default(""),
		phone: supplierFields.phone.default(""),
		notes: supplierFields.notes.default(""),
	}),
	run: async (a, ctx) => {
		const v = validate(supplierInput, a);
		if (!v.ok) refuse(v.errors);
		if (await supplierNameTaken(ctx.db, v.data.name)) refuse({ name: "duplicate_name" });
		const { change } = await saveChange(ctx, fmt(ctx.t.history.summaries.supplierCreate, { name: v.data.name }), [
			createSupplierStatement(ctx.db, v.data, ctx.user, now()),
		]);
		return { ...change, supplier: supplierView(v.data) };
	},
});

/** A supplier by name, ignoring case. */
export async function supplierByName(db: Db, name: string) {
	const found = await findSupplierByName(db, name);
	if (!found) throw new ToolError(`No supplier named "${name}". get_part lists the suppliers of a part's offers.`);
	return found;
}

const updateSupplier = tool({
	name: "update_supplier",
	title: "Edit a supplier",
	description: "Changes a supplier's name, email, phone or notes; fields left out keep their value.",
	rule: { scope: "catalog:write", action: "suppliers.edit" },
	annotations: writes({ destructive: true, idempotent: true }),
	input: z.object({
		name: z.string().trim().min(1).max(200).describe("The supplier's current name (case-insensitive)."),
		new_name: z.string().max(200).optional(),
		email: supplierFields.email.optional(),
		phone: supplierFields.phone.optional(),
		notes: supplierFields.notes.optional(),
	}),
	run: async (a, ctx) => {
		const supplier = await supplierByName(ctx.db, a.name);
		const form = { ...supplierToForm(supplier) };
		if (a.new_name !== undefined) form.name = a.new_name;
		if (a.email !== undefined) form.email = a.email;
		if (a.phone !== undefined) form.phone = a.phone;
		if (a.notes !== undefined) form.notes = a.notes;
		const v = validate(supplierInput, form);
		if (!v.ok) refuse(v.errors, {}, { name: "new_name" });
		if (await supplierNameTaken(ctx.db, v.data.name, supplier.id))
			refuse({ name: "duplicate_name" }, {}, { name: "new_name" });
		const { change } = await saveChange(ctx, fmt(ctx.t.history.summaries.supplierEdit, { name: v.data.name }), [
			updateSupplierStatement(ctx.db, supplier.id, v.data, ctx.user, now()),
		]);
		return { ...change, supplier: supplierView(v.data) };
	},
});

// ---------------------------------------------------------------------------
// Assemblies

/** The assembly named by a selector, with its parent part. */
async function selectAssembly(db: Db, sel: z.output<z.ZodObject<typeof assemblySelector>>) {
	return resolveAssembly(db, await loadGraph(db), sel);
}

/** The next free revision label of an assembly's (parent, code), e.g. Rev2 → Rev3. */
async function newRevisionLabel(db: Db, assembly: Assembly): Promise<string> {
	const taken = await db
		.select({ revision: assemblies.revision })
		.from(assemblies)
		.where(and(eq(assemblies.parentPartId, assembly.parentPartId), eq(assemblies.code, assembly.code)));
	return nextRevision(
		assembly.revision,
		taken.map((r) => r.revision),
	);
}

async function linesView(db: Db, assemblyId: number) {
	const lines = await getAssemblyLines(db, assemblyId);
	const options = await loadOptions(db, [...new Set(lines.map((l) => l.partId))]);
	const refs = new Map<number, string>();
	for (const ids of chunks([...new Set(lines.flatMap((l) => idsOf(l.alternativePartIds)))]))
		for (const r of await db.select({ id: parts.id, ref: parts.ref }).from(parts).where(inArray(parts.id, ids)))
			refs.set(r.id, r.ref);
	return lines.map((l) => ({
		ref: l.ref,
		qtyMilli: l.qtyMilli,
		notes: l.notes || undefined,
		// The parts that may take its component's place in a build (D219), in order.
		alternatives: l.alternativePartIds ? idsOf(l.alternativePartIds).flatMap((id) => refs.get(id) ?? []) : undefined,
		// What the line does with its component's options (D186): the rest follows the build.
		...rulesView(options.get(l.partId) ?? [], idsOf(l.fixedOptionValues), idsOf(l.chosenOptionIds)),
	}));
}

const createAssembly = tool({
	name: "create_assembly",
	title: "Create an assembly",
	description:
		"Creates a draft assembly for a make or kit part, empty or copied from another assembly (same checks as the new assembly form: (code, revision) new for the part, no cycle). A copy takes the lines and production settings; a new variant code starts without its own selling price (the part's applies), while the same code under a new revision keeps the source's. Set its lines with set_assembly_lines, then activate it with activate_assembly.",
	rule: { scope: "catalog:write", action: "assemblies.edit" },
	annotations: writes({ destructive: false, idempotent: false }),
	input: z.object({
		part: partRef.describe("Reference of the make or kit part the assembly builds."),
		code: z.string().max(64).default(DEFAULT_CODE).describe(`Variant code (default "${DEFAULT_CODE}").`),
		revision: z.string().max(64).default(DEFAULT_REVISION).describe(`Revision label (default "${DEFAULT_REVISION}").`),
		notes: z.string().max(2000).default(""),
		copy_from: z
			.object(assemblySelector)
			.optional()
			.describe("An assembly to copy the lines from (of this part or another one)."),
	}),
	run: async (a, ctx) => {
		const part = await partByRef(ctx.db, a.part);
		const source = a.copy_from ? (await selectAssembly(ctx.db, a.copy_from)).assembly : undefined;
		const v = validate(assemblyInput, {
			parent_part_id: String(part.id),
			code: a.code,
			revision: a.revision,
			notes: a.notes,
			copy_from: source ? String(source.id) : "",
		});
		if (!v.ok) refuse(v.errors);
		const d = v.data;
		const errors = await newAssemblyErrors(ctx.db, {
			parentPartId: part.id,
			code: d.code,
			revision: d.revision,
			copyFrom: d.copy_from,
		});
		if (Object.keys(errors).length) refuse(errors, {}, { parent_part_id: "part" });
		const { change } = await saveChange(
			ctx,
			fmt(ctx.t.history.summaries.assemblyCreate, { assembly: assemblyLabel(part.ref, d) }),
			createAssemblyStatements(
				ctx.db,
				{
					parentPartId: part.id,
					code: d.code,
					revision: d.revision,
					notes: d.notes,
					salePriceCents: keptSalePrice(source, { parentPartId: part.id, code: d.code }),
				},
				d.copy_from,
				ctx.user,
				now(),
			),
		);
		const created = await findAssembly(ctx.db, part.id, d.code, d.revision);
		if (!created) throw new Error("created assembly not found");
		return { ...change, assembly: assemblyView(created, part.ref), lines: await linesView(ctx.db, created.id) };
	},
});

const setAssemblyLines = tool({
	name: "set_assembly_lines",
	title: "Set the lines of an assembly",
	description:
		"Replaces all the lines of an assembly at once, in the given order (a line's fixed and choose give its component's options a rule, and an option named in neither follows the build; a line sent without both keeps the rules of the same component's line it replaces, and fixed: {} with choose: [] resets them; a line's alternatives are the parts that may take its component's place in a build, one per position of its whole quantity of 1 to 24 units, checked as the editor does: a line sent without alternatives keeps those of the same component's line it replaces, and alternatives: [] clears them), with the editor's checks on every line (known part, not archived, whole units for serial-tracked parts, no cycle); nothing changes if one line is refused. An active assembly is never edited in place: a new draft revision is created with these lines (and the active one's production settings and own selling price), and the active one stays as it is until you call activate_assembly on the new revision. Archived assemblies are read-only.",
	rule: { scope: "catalog:write", action: "assemblies.edit" },
	annotations: writes({ destructive: true, idempotent: false }),
	input: z.object({
		...assemblySelector,
		lines: z
			.array(
				z.object({
					ref: partRef.describe("Component part reference."),
					qty: decimal(
						'Quantity per batch of the parent (per unit when its batch is 1), e.g. "2" or "0.5", in the component\'s unit.',
					),
					fixed: fixedInput,
					choose: chooseInput,
					alternatives: z
						.array(partRef)
						.max(100)
						.optional()
						.describe(
							'Parts that may take the component\'s place in a build, in the order to show them, e.g. ["SHELF-S", "SHELF-L"]: the same unit as the component, not archived, each once. The line\'s quantity must be a whole number of units from 1 to 24 (each unit is a position a build fills). Left out keeps those of the same component\'s line it replaces; [] clears them.',
						),
					notes: z.string().max(500).default(""),
				}),
			)
			.min(1)
			.max(500),
	}),
	run: async (a, ctx) => {
		const { assembly, part } = await selectAssembly(ctx.db, a);
		const label = assemblyLabel(part.ref, assembly);
		if (assembly.status === "archived")
			throw new ToolError(
				`Assembly ${label} is archived: ${errorMessage("assembly_archived")} Copy it with new_assembly_revision.`,
			);
		const lines: {
			componentPartId: number;
			qtyMilli: number;
			notes: string;
			options: LineOptions;
			alternativeIds: number[];
		}[] = [];
		const problems: string[] = [];
		// A line sent without fixed or choose keeps the rules of the same component's line it replaces (the first for
		// the first, the second for the second…), as assemblies.csv does without its options column (D192, D193).
		const previous = await getAssemblyLines(ctx.db, assembly.id);
		const seen = new Map<number, number>();
		const keptLine = (componentId: number) => {
			const n = seen.get(componentId) ?? 0;
			seen.set(componentId, n + 1);
			return previous.filter((p) => p.partId === componentId)[n];
		};
		for (const [i, l] of a.lines.entries()) {
			const at = `line ${i + 1} (${l.ref})`;
			const v = validate(assemblyLineInput, { component: l.ref, qty: formValue(l.qty), notes: l.notes });
			if (!v.ok) {
				problems.push(...Object.entries(v.errors).map(([f, key]) => `${at} ${f}: ${errorMessage(key)}`));
				continue;
			}
			const component = await findPart(ctx.db, l.ref);
			const problem = await componentError(ctx.db, part, component, l.ref, v.data.qty);
			if (problem) problems.push(`${at} ${problem.field}: ${errorMessage(problem.key, problem.vars)}`);
			else if (component) {
				try {
					const old = keptLine(component.id);
					const kept: LineOptions = {
						fixedValueIds: idsOf(old?.fixedOptionValues ?? null),
						chosenOptionIds: idsOf(old?.chosenOptionIds ?? null),
					};
					const options =
						l.fixed === undefined && l.choose === undefined
							? kept
							: lineRules(await optionsOf(ctx.db, component.id), l.fixed, l.choose, at);
					// The alternatives (D219, D224): as the editor checks each one; left out keeps the replaced line's.
					const alternativeIds: number[] = [];
					if (l.alternatives === undefined) {
						alternativeIds.push(...idsOf(old?.alternativePartIds ?? null));
						if (alternativeIds.length && !alternativesQtyOk(v.data.qty))
							problems.push(`${at} qty: ${errorMessage("alternatives_whole_qty", ALTERNATIVES_QTY_VARS)}`);
					} else {
						for (const altRef of l.alternatives) {
							const candidate = await findPart(ctx.db, altRef);
							const problem: AlternativeProblem | null = await alternativeError(
								ctx.db,
								part,
								{ component, qtyMilli: v.data.qty, alternativeIds },
								candidate,
								altRef,
							);
							if (problem || !candidate) {
								problems.push(
									`${at} alternatives ${altRef}: ${errorMessage(problem?.key ?? "invalid", problem?.vars)}`,
								);
								break;
							}
							alternativeIds.push(candidate.id);
						}
					}
					lines.push({
						componentPartId: component.id,
						qtyMilli: v.data.qty,
						notes: v.data.notes,
						options,
						alternativeIds,
					});
				} catch (err) {
					if (!(err instanceof ToolError)) throw err;
					problems.push(err.message);
				}
			}
		}
		if (problems.length) throw new ToolError(`Refused, nothing was changed. ${problems.join(" ")}`);
		const t = ctx.t.history.summaries;
		if (assembly.status === "active") {
			// The guardrail (D128): the active assembly stays as it is; the lines go on a new draft revision.
			const revision = await newRevisionLabel(ctx.db, assembly);
			const target = { parentPartId: assembly.parentPartId, code: assembly.code, revision };
			const stamp = now();
			const { change } = await saveChange(
				ctx,
				fmt(t.assemblyRevisionLines, { assembly: assemblyLabel(part.ref, target), from: assembly.revision }),
				[
					...createAssemblyStatements(
						ctx.db,
						{
							...target,
							notes: assembly.notes,
							production: productionOf(assembly),
							salePriceCents: assembly.salePriceCents,
						},
						null,
						ctx.user,
						stamp,
					),
					// The lines are new, the files are those of the revision it replaces (D164).
					copyFilesStatement(ctx.db, target, assembly.id, ctx.user, stamp),
					...replaceAssemblyLinesStatements(ctx.db, target, lines, ctx.user, stamp),
				],
			);
			const created = await findAssembly(ctx.db, assembly.parentPartId, assembly.code, revision);
			if (!created) throw new Error("new revision not found");
			return {
				...change,
				assembly: assemblyView(created, part.ref),
				newRevision: true,
				activeAssembly: assemblyView(assembly, part.ref),
				note: `${label} is active and was left unchanged: the lines were set on the new draft revision ${revision}. Call activate_assembly on ${revision} to make builds use it.`,
				lines: await linesView(ctx.db, created.id),
			};
		}
		const { change } = await saveChange(
			ctx,
			fmt(t.assemblyLines, { assembly: label }),
			replaceAssemblyLinesStatements(ctx.db, assembly.id, lines, ctx.user, now()),
		);
		return {
			...change,
			assembly: assemblyView(assembly, part.ref),
			newRevision: false,
			lines: await linesView(ctx.db, assembly.id),
		};
	},
});

const setAssemblyProduction = tool({
	name: "set_assembly_production",
	title: "Set how an assembly is produced",
	description:
		"Sets the production settings of an assembly: batch_qty, how many units of the part one batch makes (e.g. 24 parts per print plate; its lines are then the quantities for the whole batch), and the machine time per batch: machine_type (a machine type name, see list_machines; null for none) and machine_minutes (whole minutes per batch, e.g. 190 for 3 h 10). Fields left out keep their value. They belong to a revision: a draft is changed in place, an active assembly is never changed (a new draft revision is created with its lines, its own selling price and these settings, to activate with activate_assembly), an archived one is refused.",
	rule: { scope: "catalog:write", action: "assemblies.edit" },
	annotations: writes({ destructive: true, idempotent: false }),
	input: z.object({
		...assemblySelector,
		batch_qty: decimal('Units of the part one batch makes, e.g. "24" (1 = the lines are per unit).').optional(),
		machine_type: z
			.string()
			.trim()
			.min(1)
			.max(200)
			.nullable()
			.optional()
			.describe("Name of the machine type a batch runs on (null: no machine time)."),
		machine_minutes: z
			.number()
			.int()
			.min(0)
			.max(1_000_000)
			.optional()
			.describe("Machine time per batch, in whole minutes (3 h 10 = 190)."),
	}),
	run: async (a, ctx) => {
		const { assembly, part } = await selectAssembly(ctx.db, a);
		const label = assemblyLabel(part.ref, assembly);
		if (assembly.status === "archived")
			throw new ToolError(
				`Assembly ${label} is archived: ${errorMessage("assembly_archived")} Copy it with new_assembly_revision.`,
			);
		let typeId = assembly.machineTypeId;
		if (a.machine_type === null) typeId = null;
		else if (a.machine_type !== undefined) {
			const type = await findMachineTypeByName(ctx.db, a.machine_type);
			if (!type)
				throw new ToolError(`No machine type named "${a.machine_type}". Use list_machines to see the machine types.`);
			typeId = type.id;
		}
		const minutes = a.machine_type === null ? 0 : (a.machine_minutes ?? assembly.machineMinutes);
		const v = validate(productionInput, {
			batch_qty: a.batch_qty === undefined ? formatQtyInput(assembly.batchQtyMilli) : formValue(a.batch_qty),
			machine_type_id: typeId === null ? "" : String(typeId),
			machine_time: String(minutes),
		});
		if (!v.ok) refuse(v.errors);
		const { production, errors } = await checkProduction(ctx.db, v.data);
		if (Object.keys(errors).length)
			refuse(errors, {}, { machine_type_id: "machine_type", machine_time: "machine_minutes" });
		const names = await machineNames(ctx.db);
		const current = productionOf(assembly);
		if (
			production.batchMilli === current.batchMilli &&
			production.machineTypeId === current.machineTypeId &&
			production.machineMinutes === current.machineMinutes
		)
			return { ...NOTHING_CHANGED, assembly: assemblyView(assembly, part.ref, names) };
		const t = ctx.t.history.summaries;
		if (assembly.status === "active") {
			// Production settings belong to the revision (D146): the active assembly stays as it is.
			const revision = await newRevisionLabel(ctx.db, assembly);
			const target = { parentPartId: assembly.parentPartId, code: assembly.code, revision };
			const { change } = await saveChange(
				ctx,
				fmt(t.assemblyRevisionProduction, { assembly: assemblyLabel(part.ref, target), from: assembly.revision }),
				createAssemblyStatements(
					ctx.db,
					{ ...target, notes: assembly.notes, production, salePriceCents: assembly.salePriceCents },
					assembly.id,
					ctx.user,
					now(),
				),
			);
			const created = await findAssembly(ctx.db, assembly.parentPartId, assembly.code, revision);
			if (!created) throw new Error("new revision not found");
			return {
				...change,
				assembly: assemblyView(created, part.ref, names),
				newRevision: true,
				activeAssembly: assemblyView(assembly, part.ref, names),
				note: `${label} is active and was left unchanged: the new draft revision ${revision} has its lines and these settings. Call activate_assembly on ${revision} to make builds use it.`,
			};
		}
		const { change } = await saveChange(ctx, fmt(t.assemblyProduction, { assembly: label }), [
			setProductionStatement(ctx.db, assembly.id, production, ctx.user, now()),
		]);
		return {
			...change,
			assembly: assemblyView(
				{
					...assembly,
					batchQtyMilli: production.batchMilli,
					machineTypeId: production.machineTypeId,
					machineMinutes: production.machineMinutes,
				},
				part.ref,
				names,
			),
			newRevision: false,
		};
	},
});

/** Machine type names by id. */
async function machineNames(db: Db): Promise<Map<number, string>> {
	return new Map((await machineTypeOptions(db)).map((m) => [m.id, m.name]));
}

const newAssemblyRevision = tool({
	name: "new_assembly_revision",
	title: "New assembly revision",
	description:
		"Copies an assembly (any status) with its lines, production settings and own selling price into a new draft revision of the same part and variant code (Rev2 → Rev3), as the assembly page's New revision button does. The original is not changed.",
	rule: { scope: "catalog:write", action: "assemblies.edit" },
	annotations: writes({ destructive: false, idempotent: false }),
	input: z.object(assemblySelector),
	run: async (a, ctx) => {
		const { assembly, part } = await selectAssembly(ctx.db, a);
		const revision = await newRevisionLabel(ctx.db, assembly);
		const { change } = await saveChange(
			ctx,
			fmt(ctx.t.history.summaries.assemblyRevision, {
				assembly: assemblyLabel(part.ref, { code: assembly.code, revision }),
				from: assembly.revision,
			}),
			createAssemblyStatements(
				ctx.db,
				{
					parentPartId: assembly.parentPartId,
					code: assembly.code,
					revision,
					notes: assembly.notes,
					salePriceCents: assembly.salePriceCents,
				},
				assembly.id,
				ctx.user,
				now(),
			),
		);
		const created = await findAssembly(ctx.db, assembly.parentPartId, assembly.code, revision);
		if (!created) throw new Error("new revision not found");
		return {
			...change,
			assembly: assemblyView(created, part.ref),
			from: assemblyView(assembly, part.ref),
			lines: await linesView(ctx.db, created.id),
		};
	},
});

const activateAssembly = tool({
	name: "activate_assembly",
	title: "Activate an assembly",
	description:
		"Makes a draft or archived assembly the active one of its part and variant code: builds and explosions use it from now on. The previously active revision is archived (and can be activated again later). Give the assembly id or the part with its revision.",
	rule: { scope: "catalog:write", action: "assemblies.edit" },
	annotations: writes({ destructive: true, idempotent: true }),
	input: z.object(assemblySelector),
	run: async (a, ctx: ToolContext) => {
		const { assembly, part } = await selectAssembly(ctx.db, a);
		const label = assemblyLabel(part.ref, assembly);
		if (assembly.status === "active")
			return { ...NOTHING_CHANGED, assembly: assemblyView(assembly, part.ref), note: `${label} is already active.` };
		if (part.kind !== "make" && part.kind !== "kit") refuse({ assembly: "assembly_parent_kind" });
		if (await archivedAssemblyCycles(ctx.db, assembly))
			throw new ToolError(
				`Refused: activating ${label} would create a cycle (one of its parts now contains ${part.ref}).`,
			);
		const previous = await ctx.db
			.select()
			.from(assemblies)
			.where(
				and(
					eq(assemblies.parentPartId, assembly.parentPartId),
					eq(assemblies.code, assembly.code),
					eq(assemblies.status, "active"),
				),
			);
		const { change } = await saveChange(
			ctx,
			fmt(ctx.t.history.summaries.assemblyActivate, { assembly: label }),
			activateStatements(ctx.db, assembly, ctx.user, now()),
		);
		return {
			...change,
			assembly: { ...assemblyView(assembly, part.ref), status: "active" },
			archived: previous.map((b) => ({ ...assemblyView(b, part.ref), status: "archived" })),
		};
	},
});

// ---------------------------------------------------------------------------
// catalog:archive (D125): archiving hides a part or assembly and is undone by unarchiving; deleting is never offered.

function archivePartTool(archived: boolean) {
	return tool({
		name: archived ? "archive_part" : "unarchive_part",
		title: archived ? "Archive a part" : "Unarchive a part",
		description: archived
			? "Archives a part: it disappears from lists and pickers (new assembly lines, POs), but its stock, assemblies, builds and history stay. unarchive_part brings it back. Parts are never deleted over MCP."
			: "Brings an archived part back into lists and pickers.",
		rule: { scope: "catalog:archive", action: "parts.archive" },
		annotations: writes({ destructive: archived, idempotent: true }),
		input: z.object({ ref: partRef }),
		run: async (a, ctx) => {
			const part = await partByRef(ctx.db, a.ref);
			if (part.archived === archived)
				return {
					...NOTHING_CHANGED,
					part: partView(part),
					note: `${part.ref} is already ${archived ? "archived" : "active"}.`,
				};
			const summaries = ctx.t.history.summaries;
			const { change } = await saveChange(
				ctx,
				fmt(archived ? summaries.partArchive : summaries.partUnarchive, { ref: part.ref }),
				[archivePartStatement(ctx.db, part.id, archived, ctx.user, now())],
			);
			return { ...change, part: { ...partView(part), archived } };
		},
	});
}

const archiveAssembly = tool({
	name: "archive_assembly",
	title: "Archive an assembly",
	description:
		"Archives an assembly revision: it becomes read-only and is no longer used by builds or explosions (archiving the active one leaves its part and variant without an active assembly until another is activated). activate_assembly can bring it back. Assemblies are never deleted over MCP.",
	rule: { scope: "catalog:archive", action: "assemblies.archive" },
	annotations: writes({ destructive: true, idempotent: true }),
	input: z.object(assemblySelector),
	run: async (a, ctx) => {
		const { assembly, part } = await selectAssembly(ctx.db, a);
		const label = assemblyLabel(part.ref, assembly);
		if (assembly.status === "archived")
			return { ...NOTHING_CHANGED, assembly: assemblyView(assembly, part.ref), note: `${label} is already archived.` };
		const { change } = await saveChange(ctx, fmt(ctx.t.history.summaries.assemblyArchive, { assembly: label }), [
			setAssemblyStatusStatement(ctx.db, assembly.id, "archived", ctx.user, now()),
		]);
		return { ...change, assembly: { ...assemblyView(assembly, part.ref), status: "archived" } };
	},
});

export const CATALOG_TOOLS: readonly ToolSpec[] = [
	createPart,
	updatePart,
	createSupplier,
	updateSupplier,
	createAssembly,
	setAssemblyLines,
	setAssemblyProduction,
	newAssemblyRevision,
	activateAssembly,
	archivePartTool(true),
	archivePartTool(false),
	archiveAssembly,
];
