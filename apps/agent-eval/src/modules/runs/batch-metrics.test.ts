import { test, expect } from "bun:test";
import { latestAttempts, type RunItem } from "../../contracts/catalog";
import { analyze } from "../tool-effectiveness/analyze";
import { batchMetrics, itemMetrics } from "./batch-metrics";

const read = (...files: string[]) => ({
	role: "assistant",
	content: [{ type: "tool_use", name: "read_files", input: { files } }],
});
function row(
	id: string,
	caseId: string,
	messages: ReturnType<typeof read>[],
	coverage?: number,
) {
	const result = {
		toolEffectiveness: { status: "ready", ...analyze(messages) },
		contextEvaluation: {
			status: "partial",
			metrics: {
				file: { coverage, precision: coverage === 0 ? null : coverage },
				line: { coverage: null },
			},
			prediction: "private",
		},
	} as RunItem["result"];
	return {
		id,
		status: "passed" as const,
		snapshot: { id: caseId } as RunItem["snapshot"],
		evaluationMetrics: itemMetrics(result),
	};
}
test("file requests count once per normalized path per call and include unique files", () => {
	const a = row("1", "a", [read("a", "./a", "b"), read("a")], 0);
	const b = row("2", "b", [read("x")], 1);
	const c = row("3", "c", []);
	expect(a.evaluationMetrics.readStats).toEqual({
		total: 3,
		repeats: 1,
		rate: 1 / 3,
	});
	expect(c.evaluationMetrics.readStats?.rate).toBeNull();
	expect(JSON.stringify(a.evaluationMetrics)).not.toContain("private");
	const summary = batchMetrics([a, b, c]);
	expect(summary.cases).toBe(3);
	expect(summary.reads).toEqual({ count: 2, rate: 1 / 6 });
	expect(summary.context[0].coverage).toEqual({ count: 2, rate: 0.5 });
	expect(summary.context[0].precision).toEqual({ count: 1, rate: 1 });
	expect(summary.context[1].coverage).toEqual({ count: 0, rate: null });
});
test("latest attempts, equal case weights across rounds and missing results", () => {
	const a = row("1", "a", [read("x")], 0);
	const retry = {
		...row("2", "a", [read("a"), read("a")], 1),
		rootItemId: "1",
		attempt: 1,
	};
	const items = latestAttempts([
		a,
		retry,
		row("3", "a", [read("y")], 0),
		row("4", "b", [read("b")], 1),
	]);
	const summary = batchMetrics([
		...items,
		{ ...a, status: "cancelled" },
		{ ...a, status: "running" },
		{ ...a, evaluationMetrics: undefined },
	]);
	expect(summary.reads).toEqual({ count: 2, rate: 0.125 });
	expect(summary.context[0].coverage).toEqual({ count: 2, rate: 0.75 });
	expect(batchMetrics([]).reads).toEqual({ count: 0, rate: null });
});
