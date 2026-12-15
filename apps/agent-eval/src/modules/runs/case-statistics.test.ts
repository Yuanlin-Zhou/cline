import { expect, test } from "bun:test";
import type { RunItem } from "../../contracts/catalog.js";
import { caseStatistics, statisticsTable } from "./case-statistics.js";

test("missing attempts remain distinct from zero and case names stay on one line", () => {
	const item = {
		id: "original",
		status: "cancelled",
		snapshot: { definition: { id: "a|b\n<c>" } },
	} as RunItem;
	const retry = {
		...item,
		id: "next",
		rootItemId: item.id,
		attempt: 1,
		status: "passed",
		result: {
			durationMs: 0,
			iterations: 1,
			usage: { inputTokens: 10, outputTokens: 2 },
			toolCalls: [],
		},
	} as RunItem;
	expect(caseStatistics([item])[0]).toMatchObject({
		status: "已取消",
		calls: "—",
		iterations: "—",
		tokens: "—",
		duration: "—",
	});
	expect(caseStatistics([retry])[0].calls).toBe("0");
	const rows = caseStatistics([item, retry]);
	expect(rows[0]).toMatchObject({
		status: "通过",
		calls: "0*",
		iterations: "1*",
		tokens: "12*",
		duration: "0*",
	});
	expect(statisticsTable(rows)).toContain("a\\|b \\<c\\>");
	expect(statisticsTable([])).toBe("暂无案例统计");
});
