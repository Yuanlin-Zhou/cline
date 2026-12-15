import {
	latestAttempts,
	type RunItem,
	type ItemStatus,
} from "../../contracts/catalog.js";
import type { EvalCaseResult } from "../../contracts/evaluation.js";
import type { ItemSummary } from "../../contracts/projections.js";

const labels: Record<ItemStatus, string> = {
	passed: "通过",
	failed: "失败",
	error: "执行错误",
	cancelled: "已取消",
	inconclusive: "无法判定",
	queued: "排队中",
	running: "运行中",
};
type Attempt = {
	result?: EvalCaseResult;
	summary?: boolean;
	toolCallCount?: number;
};
function metrics(attempts: Attempt[]) {
	function sum(
		read: (r: EvalCaseResult, a: Attempt) => number | undefined,
		format = (n: number) => String(n),
	) {
		let total = 0,
			known = 0;
		for (const a of attempts) {
			const value = a.result && read(a.result, a);
			if (typeof value === "number" && Number.isFinite(value)) {
				total += value;
				known++;
			}
		}
		return known ? format(total) + (known < attempts.length ? "*" : "") : "—";
	}
	return {
		tokens: sum((r) => r.usage?.inputTokens + r.usage?.outputTokens),
		iterations: sum((r) => r.iterations),
		duration: sum(
			(r) => r.durationMs,
			(n) => String(n / 1000),
		),
		calls: sum((r, a) => (a.summary ? a.toolCallCount : r.toolCalls?.length)),
	};
}

export function caseStatistics(items: (RunItem | ItemSummary)[]) {
	const groups = new Map<string, Attempt[]>();
	for (const i of items) {
		const key = i.rootItemId ?? i.id;
		const group = groups.get(key) ?? [];
		group.push(i);
		groups.set(key, group);
	}
	return latestAttempts(items).map((i) => ({
		key: i.rootItemId ?? i.id,
		name: i.snapshot.definition.id,
		round: i.round ?? 1,
		status: labels[i.status],
		...metrics(groups.get(i.rootItemId ?? i.id)!),
	}));
}
export type CaseStatistic = ReturnType<typeof caseStatistics>[number];
export const statisticsNote =
	"通过情况取最新尝试，消耗累计该轮所有尝试。Token 为任务输入与输出之和，不含评分。— 表示缺失，* 表示仅有部分记录。";
export const columns = {
	name: "案例名称",
	round: "评测轮次",
	status: "通过情况",
	tokens: "Token 消耗",
	iterations: "Agent 轮次数",
	duration: "耗时（秒）",
	calls: "工具调用数",
};
export function cliStatistics(results: EvalCaseResult[]) {
	return statisticsTable(
		results.map((result, index) => ({
			key: String(index),
			name: result.id,
			round: 1,
			status: labels[result.status],
			...metrics([{ result }]),
		})),
	);
}
export function statisticsTable(rows: CaseStatistic[]) {
	if (!rows.length) return "暂无案例统计";
	const keys = Object.keys(columns) as (keyof typeof columns)[];
	const line = (cells: string[]) => "| " + cells.join(" | ") + " |";
	return [
		line(Object.values(columns)),
		line(keys.map(() => "---")),
		...rows.map((row) =>
			line(
				keys.map((key) =>
					String(row[key])
						.replace(/[\x00-\x1f\x7f]/g, " ")
						.replace(/[\\`*_{}[\]()<>#!|]/g, "\\$&"),
				),
			),
		),
		"",
		statisticsNote,
	].join("\n");
}
