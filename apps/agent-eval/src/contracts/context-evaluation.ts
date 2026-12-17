export type ContextConfig = {
	instanceId: string;
	repository: string;
	baseCommit: string;
	workspaceRoot: string;
	goldContext: Array<{ file: string; start_line: number; end_line: number }>;
};
export function parseContextConfig(value: unknown): ContextConfig {
	if (!value || typeof value !== "object")
		throw Error("请填写 Golden context 配置");
	const v = value as ContextConfig;
	for (const key of [
		"instanceId",
		"repository",
		"baseCommit",
		"workspaceRoot",
	] as const)
		if (typeof v[key] !== "string" || !v[key].trim())
			throw Error(`${key} 不能为空`);
	if (!/^[a-f\d]{40}$/i.test(v.baseCommit))
		throw Error("基准提交须为完整的 40 位 commit SHA");
	if (!Array.isArray(v.goldContext)) throw Error("goldContext 须为标注数组");
	for (const row of v.goldContext) {
		if (
			!row ||
			typeof row.file !== "string" ||
			!row.file.trim() ||
			!Number.isSafeInteger(row.start_line) ||
			!Number.isSafeInteger(row.end_line) ||
			row.start_line < 1 ||
			row.end_line < row.start_line
		)
			throw Error("gold 标注须包含文件名和有效行区间");
	}
	return v;
}
