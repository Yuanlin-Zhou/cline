export type ReviewTest = {
	file: string;
	test: string;
	group: "FAIL_TO_PASS" | "PASS_TO_PASS";
};

export function parseReviewTests(value: unknown): ReviewTest[] | undefined {
	if (value === undefined) return undefined;
	if (!Array.isArray(value) || value.length > 20)
		throw Error("附加测试最多支持 20 项");
	const seen = new Set<string>();
	return value.map((row) => {
		if (
			!row ||
			typeof row.file !== "string" ||
			!/^(?:[\w.-]+\/)*[\w.-]+\.py$/.test(row.file) ||
			row.file.split("/").includes("..") ||
			typeof row.test !== "string" ||
			!/^(?:\w+::)*\w+(?:\[[^\r\n\]]+\])?$/.test(row.test) ||
			!["FAIL_TO_PASS", "PASS_TO_PASS"].includes(row.group)
		)
			throw Error("附加测试需要相对 .py 路径、pytest 测试 ID 和有效分组");
		const key = row.file + "::" + row.test;
		if (seen.has(key)) throw Error("附加测试 ID 重复");
		seen.add(key);
		return { file: row.file, test: row.test, group: row.group };
	});
}
