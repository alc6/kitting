import type { AssemblyStatus } from "../db/schema";
import { type Cost, type CostRange, centsOf } from "../domain/assembly-graph";
import { fmt } from "../i18n";
import { cn } from "../lib/cn";
import { formatMoney } from "../lib/units";
import { useApp } from "./context";
import { Money } from "./ui";

export function StatusBadge(props: { status: AssemblyStatus }) {
	const { t } = useApp();
	return <span class={`status status-${props.status}`}>{t.assemblies.statuses[props.status]}</span>;
}

/** What makes a cost incomplete: the parts without a cost, then the machine types without a rate. */
export function missingNames(cost: Cost, refs: Map<number, string>, machines?: Map<number, string>): string[] {
	return [
		...cost.missing.map((id) => refs.get(id) ?? String(id)),
		...(cost.missingMachines ?? []).map((id) => machines?.get(id) ?? `#${id}`),
	];
}

/** Cost with an "incomplete" marker listing the parts without cost (and machine types without a rate). */
export function CostView(props: {
	cost: Cost;
	refs: Map<number, string>;
	machines?: Map<number, string>;
	long?: boolean;
}) {
	const { t, seeCosts } = useApp();
	if (!seeCosts) return <Money cents={null} />;
	const missing = missingNames(props.cost, props.refs, props.machines);
	return (
		<span class={props.cost.incomplete ? "cost incomplete" : "cost"}>
			<Money cents={centsOf(props.cost.millicents)} />
			{props.cost.incomplete ? (
				props.long ? (
					<small class="font-medium text-warning"> {fmt(t.assemblies.incomplete, { refs: missing.join(", ") })}</small>
				) : (
					<abbr
						class="cursor-help font-medium text-warning no-underline"
						title={fmt(t.assemblies.incomplete, { refs: missing.join(", ") })}
					>
						{" "}
						*
					</abbr>
				)
			) : null}
		</span>
	);
}

/**
 * The range a recipe's unit cost may take, "€x – €y depending on the components chosen" (D222), in muted text under the
 * cost. Nothing for a user who may not see costs, nor when the choice cannot change the cost.
 */
export function CostRangeNote(props: { range: CostRange | null | undefined; class?: string }) {
	const { t, seeCosts, locale, currency } = useApp();
	const r = props.range;
	if (!seeCosts || !r) return null;
	const min = centsOf(r.minMillicents);
	const max = centsOf(r.maxMillicents);
	if (min === max) return null;
	return (
		<span class={cn("block text-xs font-normal text-muted-foreground", props.class)}>
			{fmt(t.assemblies.costRange, {
				min: formatMoney(min, locale, currency),
				max: formatMoney(max, locale, currency),
			})}
		</span>
	);
}
