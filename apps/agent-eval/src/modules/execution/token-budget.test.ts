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
