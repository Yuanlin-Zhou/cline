import { countTokens as o200k } from "gpt-tokenizer/encoding/o200k_base";
import { countTokens as cl100k } from "gpt-tokenizer/encoding/cl100k_base";
import type { TokenEncoding } from "../../contracts/token-window.js";

type ModelBudget = {
	modelId?: string;
	contextWindowTokens?: number;
	tokenEncoding?: TokenEncoding;
};
export function tokenCount(text: string, model?: ModelBudget) {
	const encoding =
		model?.tokenEncoding ??
		(/^(gpt-4(?!o|\.1|\.5)|gpt-3\.5)/i.test(model?.modelId ?? "")
			? "cl100k_base"
			: "o200k_base");
	return (encoding === "cl100k_base" ? cl100k : o200k)(text, {
		disallowedSpecial: new Set(),
	});
}

export function checkWindow(model: ModelBudget, input: unknown, reserved = 0) {
	if (model.contextWindowTokens === undefined) return;
	const used = tokenCount(JSON.stringify(input), model);
	if (used + reserved > model.contextWindowTokens)
		throw Error(
			`模型输入约 ${used} token，预留输出 ${reserved} token，超过上下文窗口 ${model.contextWindowTokens} token`,
		);
}

// Reserve a bounded reply for task APIs when a window is explicitly configured.
export function taskReplyBudget(window?: number) {
	return window === undefined
		? undefined
		: Math.min(4096, Math.max(1, Math.floor(window / 4)));
}
