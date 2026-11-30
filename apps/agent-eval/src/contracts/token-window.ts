export type TokenEncoding = "o200k_base" | "cl100k_base";

export function parseTokenEncoding(value: unknown): TokenEncoding | undefined {
	if (value === undefined || value === "o200k_base" || value === "cl100k_base")
		return value;
	throw Error("请选择支持的 tokenizer");
}

export function positiveTokens(
	value: unknown,
	label: string,
): number | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
		throw Error(label + " 必须为正整数 token");
	return value;
}
