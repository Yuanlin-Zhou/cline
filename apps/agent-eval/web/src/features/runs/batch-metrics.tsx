import { Button, Table } from "antd";
import { useState } from "react";
import type { RunOverview } from "../../../../src/contracts/api";
type Metrics = NonNullable<RunOverview["batchMetrics"]>;
const labels = { file: "文件", line: "行", symbol: "符号", span: "字节" };
export const percent = (rate: number | null | undefined) =>
	rate == null ? "—" : (rate * 100).toFixed(2) + "%";
export function BatchMetrics({ metrics }: { metrics: Metrics }) {
	const [expanded, setExpanded] = useState(false);
	const file = metrics.context.find((m) => m.key === "file");
	const samples = (m: Metrics["reads"]) =>
		m.count + " / " + metrics.cases + " 个案例";
	const cell = (m: Metrics["reads"]) => (
		<>
			{percent(m.rate)} <span className="muted small">（{samples(m)}）</span>
		</>
	);
	return (
		<>
			<div className="CompactSummaryRow">
				<h2>读文件重复率</h2>
				<div className="CompactSummaryContent">
					<div className="CompactSummaryLine">
						<strong>平均 {percent(metrics.reads.rate)}</strong>
						<span>{samples(metrics.reads)}</span>
					</div>
					<p className="CompactSummaryMeta">
						重复读取次数 ÷ 文件读取总次数，未读取文件的案例不参与平均。
					</p>
				</div>
			</div>
			{file && (
				<div className="CompactSummaryRow">
					<h2>Golden Context</h2>
					<div className="CompactSummaryContent">
						<div className="CompactSummaryLine">
							<strong>文件平均覆盖率 {percent(file.coverage.rate)}</strong>
							<span>{samples(file.coverage)}</span>
							<strong>平均精确率 {percent(file.precision.rate)}</strong>
							<span>{samples(file.precision)}</span>
						</div>
						{expanded && (
							<>
								<Table
									size="small"
									pagination={false}
									rowKey="key"
									dataSource={metrics.context}
									columns={[
										{
											title: "粒度",
											dataIndex: "key",
											render: (key: keyof typeof labels) => labels[key],
										},
										{
											title: "平均覆盖率",
											dataIndex: "coverage",
											render: cell,
										},
										{
											title: "平均精确率",
											dataIndex: "precision",
											render: cell,
										},
									]}
								/>
								<p className="CompactSummaryMeta">
									两项统计均按各轮最新尝试计算，先平均同一案例的有效轮次，再对案例等权平均。各指标分别排除缺失值。
								</p>
							</>
						)}
					</div>
					<Button
						type="link"
						aria-expanded={expanded}
						onClick={() => setExpanded(!expanded)}
					>
						{expanded ? "收起明细" : "展开明细"}
					</Button>
				</div>
			)}
		</>
	);
}
