import { percent } from "../runs/batch-metrics";
import { useRefreshMetrics } from "../runs/use-refresh-metrics";
import { Button, Space, Alert, Table } from "antd";
import { useMutation } from "@tanstack/react-query";
import { send } from "../../api/client";
import type { RunItem } from "../../../../src/contracts/catalog";
import type { EvalCaseResult } from "../../../../src/contracts/evaluation";
type Report = NonNullable<EvalCaseResult["toolEffectiveness"]>;
export function ToolReportPanel({
	item,
	runId,
}: {
	item: RunItem;
	runId: string;
}) {
	const refresh = useRefreshMetrics(runId, item.id);
	const mutation = useMutation({
		onSuccess: refresh,
		mutationFn: () =>
			send<Report>(
				`/api/runs/${runId}/items/${item.id}/tool-effectiveness`,
				{},
			),
	});
	const report = mutation.data ?? item.result?.toolEffectiveness;
	const rows =
		report?.groups.flatMap((g) =>
			g.events.slice(1).map((e, i) => ({
				kind: g.kind,
				name: g.name,
				file: g.file,
				signature: g.signature,
				total: g.total,
				repeats: g.repeats,
				occurrence: i + 2,
				...e,
			})),
		) ?? [];
	const fields = {
		kind: "统计口径",
		name: "工具名称",
		file: "文件路径",
		compression: "压缩证据",
		previousTurn: "上次助手轮次",
		turn: "助手轮次",
		boundary: "边界（原始消息数）",
		total: "总次数",
		repeats: "重复次数",
		occurrence: "第几次调用",
		request: "请求范围",
		returned: "返回状态",
		reason: "重复原因",
		source: "说明来源",
		signature: "参数指纹",
	};
	function download(csv: boolean) {
		const keys = Object.keys(fields) as Array<keyof typeof fields>;
		const quote = (v: unknown) =>
			'"' +
			String(v ?? "")
				.replace(/^[=+@\-\t\r]/, "'$&")
				.replaceAll('"', '""') +
			'"';
		const content = csv
			? "\uFEFF" +
				[Object.values(fields), ...rows.map((r) => keys.map((k) => r[k]))]
					.map((row) => row.map(quote).join(","))
					.join("\r\n")
			: JSON.stringify(report, null, 2);
		const url = URL.createObjectURL(
			new Blob([content], { type: csv ? "text/csv" : "application/json" }),
		);
		const a = document.createElement("a");
		a.href = url;
		a.download = "tool-effectiveness." + (csv ? "csv" : "json");
		a.click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}
	return (
		<Space orientation="vertical" style={{ width: "100%" }}>
			<Space>
				<Button
					disabled={!item.result}
					loading={mutation.isPending}
					onClick={() => mutation.mutate()}
				>
					{report ? "重新分析" : "分析轨迹"}
				</Button>
				{report && (
					<>
						<Button onClick={() => download(true)}>下载 CSV</Button>
						<Button onClick={() => download(false)}>下载 JSON</Button>
					</>
				)}
			</Space>
			{mutation.error && <Alert type="error" title={mutation.error.message} />}
			{report && (
				<>
					<p>
						{report.readStats ? (
							<strong>
								读文件重复率 {percent(report.readStats.rate)}（重复{" "}
								{report.readStats.repeats} 次，共读取 {report.readStats.total}{" "}
								次）
							</strong>
						) : report.status === "ready" ? (
							"旧报告缺少读取总数，请重新分析。"
						) : (
							"读取重复率不可用。"
						)}
						<br />
						可见轨迹共 {report.turns} 个助手轮次，{report.calls}{" "}
						次工具调用。表中每行对应一次重复调用，两种统计口径可重叠。
					</p>
					<p>
						{report.boundary != null
							? `已核验第 ${report.boundary} 条原始消息后的压缩边界。跨界仅表示请求先后，不能证明重读由压缩导致。`
							: report.boundary === null
								? "无法判定是否跨越压缩边界。"
								: "旧报告缺少压缩证据，可重新分析。"}
					</p>
					{report.issues.map((i) => (
						<Alert key={i} type="info" title={i} />
					))}
					<Table
						size="small"
						rowKey={(r) =>
							JSON.stringify([
								r.kind,
								r.name,
								r.file,
								r.signature,
								r.occurrence,
							])
						}
						scroll={{ x: 1700 }}
						dataSource={rows}
						columns={Object.entries(fields)
							.filter(([k]) => k !== "signature")
							.map(([dataIndex, title]) => ({ title, dataIndex }))}
						locale={{ emptyText: "当前可见轨迹未观察到重复调用" }}
					/>
				</>
			)}
		</Space>
	);
}
