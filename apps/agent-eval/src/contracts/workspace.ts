export function normalizeEvidenceDirs(value: unknown, at: string): string[] {
	if (!Array.isArray(value)) throw Error(`${at} 须为相对目录数组`);
	const dirs = new Set<string>();
	for (const raw of value) {
		if (typeof raw !== "string") throw Error(`${at} 须为相对目录数组`);
		const dir = raw.trim().replaceAll("\\", "/");
		const parts = dir.split("/");
		if (
			/^(?:\/|[a-z]:)/i.test(dir) ||
			/[?*\0]/.test(dir) ||
			parts.includes("..")
		)
			throw Error(`${at} 只接受精确的工作区相对目录：${raw}`);
		const normalized = parts.filter((p) => p && p !== ".").join("/");
		if (!normalized) throw Error(`${at} 不能排除工作区根目录`);
		dirs.add(normalized);
	}
	return [...dirs];
}
export type WorkspaceConfig = (
	| { mode: "copy"; copyRoot?: string }
	| { mode: "direct" }
) & { evidenceExcludeDirs?: string[] };
export function parseWorkspace(
	value: unknown,
	at = "workspace",
): WorkspaceConfig | undefined {
	if (value === undefined) return undefined;
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw Error(`${at} 须为对象`);
	const v = value as Record<string, unknown>;
	if (!["copy", "direct"].includes(String(v.mode)))
		throw Error(`${at}.mode 须为 copy 或 direct`);
	if (
		Object.keys(v).some(
			(k) => !["mode", "copyRoot", "evidenceExcludeDirs"].includes(k),
		)
	)
		throw Error(`${at} 包含未知字段`);
	if (
		v.copyRoot !== undefined &&
		(v.mode !== "copy" || typeof v.copyRoot !== "string" || !v.copyRoot.trim())
	)
		throw Error(`${at}.copyRoot 仅复制方式可填写非空目录`);
	const scope =
		v.evidenceExcludeDirs === undefined
			? {}
			: {
					evidenceExcludeDirs: normalizeEvidenceDirs(
						v.evidenceExcludeDirs,
						`${at}.evidenceExcludeDirs`,
					),
				};
	return v.mode === "direct"
		? { mode: "direct", ...scope }
		: {
				mode: "copy",
				...scope,
				...(v.copyRoot !== undefined ? { copyRoot: v.copyRoot as string } : {}),
			};
}
export type WorkspaceInfo = {
	mode: "copy" | "direct";
	source?: string;
	path: string;
	directory: string;
};
