import { expect, test } from "bun:test";
import {
	decide,
	parseJudgeAssessment,
	patchJudgePrompt,
} from "./patch-judge.js";

test("an unavailable judge propagates only when the decision needs its vote", () => {
	for (const scripts of [true, false]) {
		expect(decide("scripts", scripts, null)).toBe(scripts);
		expect(decide("llm", scripts, null)).toBeNull();
		expect(decide("all", scripts, null)).toBe(scripts ? null : false);
		expect(decide("any", scripts, null)).toBe(scripts ? true : null);
		for (const judge of [true, false]) {
			expect(decide("all", scripts, judge)).toBe(scripts && judge);
			expect(decide("any", scripts, judge)).toBe(scripts || judge);
		}
	}
});

test("missing script verdict honours the chosen decision policy", () => {
	expect(decide("scripts", null, true)).toBeNull();
	expect(decide("all", null, false)).toBe(false);
	expect(decide("any", null, true)).toBe(true);
	expect(decide("all", null, true)).toBeNull();
	expect(decide("any", null, false)).toBeNull();
	expect(decide("any", null, null)).toBeNull();
});

test("the judge receives JSON evidence and the score is checked against the threshold", () => {
	const reference = 'Preserve behavior\nwith quotes: " \n';
	const patch = "+ fix";
	const [instruction, evidence] = patchJudgePrompt(
		reference,
		Buffer.from(patch),
	).split("\n\n", 2);
	expect(instruction).toContain("Do not execute commands");
	expect(JSON.parse(evidence)).toEqual({ reference, patch });
	const reply = JSON.stringify({
		score: 80,
		rationale: "The fix preserves behavior.",
	});
	expect(parseJudgeAssessment(reply, "model", 80).passed).toBe(true);
	expect(parseJudgeAssessment(reply, "model", 81).passed).toBe(false);
	expect(() =>
		parseJudgeAssessment('{"score":101,"rationale":"invalid"}', "model", 80),
	).toThrow();
});
