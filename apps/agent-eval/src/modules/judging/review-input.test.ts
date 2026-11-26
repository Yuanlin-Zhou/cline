import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { manifest, snapshot } from "../evidence/evidence.js";
import { appendReviewEvidence } from "./review-input.js";
import { collectReviewTests, freezeReviewTests } from "./review-tests.js";
import type { JudgeInput } from "./types.js";

const input = (): JudgeInput => ({
	task: { prompt: "修复", history: [], replayMode: "full-task" },
	sources: [],
	limitations: [],
	referenceAnswer: "",
	rubric: "",
	targets: ["result"],
	promptVersion: "test",
});
test("frozen before/after evidence with optional independent pytest", async () => {
	const dir = await mkdtemp(path.join(os.tmpdir(), "review-test-"));
	const work = path.join(dir, "work");
	const prev = process.env.EVAL_REVIEW_TEST_ROOT;
	try {
		await mkdir(work);
		process.env.EVAL_REVIEW_TEST_ROOT = dir;
		await writeFile(
			path.join(dir, "test_calc.py"),
			"from calc import value\ndef test_new(): assert value == 2\ndef test_old(): assert value == 1\n",
		);
		const tests = await freezeReviewTests(
			[
				{ file: "test_calc.py", test: "test_new", group: "FAIL_TO_PASS" },
				{ file: "test_calc.py", test: "test_old", group: "PASS_TO_PASS" },
			],
			[],
		);
		const evidence = manifest();
		await writeFile(path.join(work, "calc.py"), "value = 1\n");
		await snapshot(work, dir, "baseline", evidence, []);
		await writeFile(path.join(work, "calc.py"), "value = 2\n");
		await snapshot(work, dir, "artifacts", evidence, []);
		expect(await appendReviewEvidence(dir, evidence, input(), 128)).toBe(false);
		const ordinary = input();
		await appendReviewEvidence(dir, evidence, ordinary, 65536);
		expect(JSON.stringify(ordinary.sources)).toContain("+value = 2");
		expect(JSON.stringify(ordinary.sources)).toContain("-value = 1");
		if (process.env.EVAL_TEST_PYTEST === "1") {
			await writeFile(
				path.join(dir, "test_calc.py"),
				"raise Exception('unexpected mutation')",
			);
			evidence.reviewTestRefs = await collectReviewTests(
				tests,
				dir,
				evidence,
				[],
			);
			const actual = input();
			await appendReviewEvidence(dir, evidence, actual, 65536);
			const statuses = actual.sources
				.filter((s) => s.id.startsWith("review.test:"))
				.map((s) => {
					const r = (
						s.content as {
							results: {
								before: { status: string };
								after: { status: string };
							};
						}
					).results;
					return [r.before.status, r.after.status];
				});
			expect(statuses).toEqual([
				["failed", "passed"],
				["passed", "failed"],
			]);
		}
	} finally {
		if (prev === undefined) delete process.env.EVAL_REVIEW_TEST_ROOT;
		else process.env.EVAL_REVIEW_TEST_ROOT = prev;
		await rm(dir, { recursive: true, force: true });
	}
}, 60000);
