import { Collapse, Table, Tag } from "antd";
import type {
	JudgeInput,
	JudgeSource,
} from "../../../../src/modules/judging/types";
import { JsonView } from "../../components/ui";

type TestRecord = {
	group: string;
	results: {
		before?: { status: string };
		after?: { status: string };
		reason?: string;
	};
};
function phase(status?: string) {
	const labels: Record<string, string> = {
		passed: "通过",
		failed: "失败",
		error: "执行错误",
		skipped: "已跳过",
	};
	return (
		<Tag
			color={
				status === "passed"
					? "success"
					: status === "failed"
						? "error"
						: "default"
			}
		>
			{labels[status ?? ""] ?? "未执行"}
		</Tag>
	);
}
function excerpt(s: JudgeSource) {
	const content = s.content;
	const text =
		typeof content === "string"
			? content
			: (content as { patch?: string })?.patch;
	return (
		<>
			{s.completeness !== "complete" && <p>材料不完整，以下为已送审内容。</p>}
			{text !== undefined ? (
				<pre
					style={{
						whiteSpace: "pre-wrap",
						overflowWrap: "anywhere",
						maxHeight: 320,
						overflow: "auto",
					}}
				>
					{text}
				</pre>
			) : (
				<JsonView value={content} />
			)}
		</>
	);
}
export function ReviewPreview({ input }: { input: JudgeInput }) {
	const sources = input.sources.filter((s) => s.id.startsWith("review."));
	if (!sources.length) return null;
	const tests = sources
		.filter((s) => s.id.startsWith("review.test:"))
		.map((s) => ({
			id: s.id.slice("review.test:".length),
			record: s.content as TestRecord,
			source: s,
		}));
	return (
		<section aria-label="完整任务送审证据">
			<h4>完整任务送审证据</h4>
			{tests.length > 0 && (
				<Table
					size="small"
					pagination={false}
					rowKey="id"
					dataSource={tests}
					columns={[
						{ title: "平台独立复测", dataIndex: "id" },
						{ title: "分组", render: (_, r) => r.record.group },
						{
							title: "修改前",
							render: (_, r) => phase(r.record.results.before?.status),
						},
						{
							title: "修改后",
							render: (_, r) => phase(r.record.results.after?.status),
						},
					]}
					expandable={{
						expandedRowRender: (r) => (
							<>
								<JsonView value={r.record.results} />
								{sources
									.filter((s) => s.id === "review.test-source:" + r.id)
									.map((s) => (
										<div key={s.id}>
											<strong>冻结测试源码</strong>
											{excerpt(s)}
										</div>
									))}
							</>
						),
					}}
				/>
			)}
			<Collapse
				items={sources
					.filter((s) => !s.id.startsWith("review.test:"))
					.map((s) => ({ key: s.id, label: s.title, children: excerpt(s) }))}
			/>
			{input.limitations.map((issue, i) => (
				<p className="form-hint" key={i}>
					{issue}
				</p>
			))}
		</section>
	);
}
