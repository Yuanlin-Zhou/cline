import type { RunItem } from "../../contracts/catalog.js";
import type { ItemSummary } from "../../contracts/projections.js";

const dimensions = ["file", "line", "symbol", "span"] as const;
const valid = (v: unknown): number | null =>
	typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1 ? v : null;
export function itemMetrics(result: RunItem["result"]) {
	const tools = result?.toolEffectiveness;
	const context = result?.contextEvaluation;
	const metrics = ["completed", "partial"].includes(context?.status)
		? context.metrics
		: undefined;
	const readStats = tools?.status === "ready" ? tools.readStats : undefined;
	// Keep predictions, paths and tool events out of the overview.
	return {
		readStats,
		context: metrics
			? Object.fromEntries(
					dimensions.map((key) => [
						key,
						{
							coverage: valid(metrics[key]?.coverage),
							precision: valid(metrics[key]?.precision),
						},
					]),
				)
			: undefined,
	};
}

export function batchMetrics(
	items: Pick<ItemSummary, "snapshot" | "status" | "evaluationMetrics">[],
) {
	const cases = new Map<string, ReturnType<typeof itemMetrics>[]>();
	for (const item of items) {
		const id = item.snapshot.id;
		const rounds = cases.get(id) ?? [];
		cases.set(id, rounds);
		if (
			item.evaluationMetrics &&
			!["queued", "running", "cancelled"].includes(item.status)
		)
			rounds.push(item.evaluationMetrics);
	}
	function average(
		select: (m: ReturnType<typeof itemMetrics>) => number | null | undefined,
	) {
		let sum = 0,
			count = 0;
		for (const rounds of cases.values()) {
			let total = 0,
				n = 0;
			for (const round of rounds) {
				const value = valid(select(round));
				if (value !== null) {
					total += value;
					n++;
				}
			}
			if (n) {
				sum += total / n;
				count++;
			}
		}
		return { count, rate: count ? sum / count : null };
	}
	return {
		cases: cases.size,
		reads: average((m) => m.readStats?.rate),
		context: dimensions.map((key) => ({
			key,
			coverage: average((m) => m.context?.[key]?.coverage),
			precision: average((m) => m.context?.[key]?.precision),
		})),
	};
}
