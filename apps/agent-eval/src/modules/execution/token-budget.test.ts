import { expect, test } from "bun:test";
import { checkWindow, taskReplyBudget, tokenCount } from "./token-budget.js";

test("混合文本按编码计数，输入与预留输出恰好等于窗口时允许发送", () => {
	const input = {
		messages: [{ role: "user", content: "你好，world! <|endoftext|>" }],
	};
	for (const tokenEncoding of ["cl100k_base", "o200k_base"] as const) {
		const used = tokenCount(JSON.stringify(input), { tokenEncoding });
		expect(used).toBeLessThan(Buffer.byteLength(JSON.stringify(input)));
		expect(() =>
			checkWindow({ tokenEncoding, contextWindowTokens: used + 10 }, input, 10),
		).not.toThrow();
		expect(() =>
			checkWindow({ tokenEncoding, contextWindowTokens: used + 9 }, input, 10),
		).toThrow("超过上下文窗口");
	}
	expect(taskReplyBudget(128000)).toBe(4096);
});

test("本地 BPE 匹配两种编码的参考计数，包括普通文本中的特殊标记", () => {
	const vectors: [string, number, number][] = [
		["你好 world! 👩🏽‍💻", 10, 13],
		["<|endoftext|>", 7, 7],
		[" ".repeat(20000), 157, 157],
		["漢字".repeat(900), 1800, 2700],
	];
	for (const [text, o200k, cl100k] of vectors) {
		expect(tokenCount(text, { tokenEncoding: "o200k_base" })).toBe(o200k);
		expect(tokenCount(text, { tokenEncoding: "cl100k_base" })).toBe(cl100k);
	}
});
