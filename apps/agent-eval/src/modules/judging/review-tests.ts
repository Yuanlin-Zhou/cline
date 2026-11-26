import {
	lstat,
	mkdir,
	mkdtemp,
	readFile,
	realpath,
	rm,
	writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ReviewTest } from "../../contracts/review-tests.js";
import { materialize, redact, saveEvidence } from "../evidence/evidence.js";
import { runProcess } from "../grading/process.js";
import {
	processEnvironment,
	pythonEnvironment,
} from "../grading/python-runtime.js";
import type { EvidenceManifest } from "../grading/types.js";

type FrozenTest = ReviewTest & { source?: string; issue?: string };
export async function freezeReviewTests(
	tests: ReviewTest[],
	secrets: string[],
): Promise<FrozenTest[]> {
	const root = process.env.EVAL_REVIEW_TEST_ROOT;
	return Promise.all(
		tests.map(async (test) => {
			try {
				if (!root) throw Error("未配置平台测试目录 EVAL_REVIEW_TEST_ROOT");
				const base = await realpath(root);
				const file = await realpath(path.resolve(base, test.file));
				const relative = path.relative(base, file);
				if (
					relative.startsWith(".." + path.sep) ||
					path.isAbsolute(relative) ||
					relative === ".."
				)
					throw Error("测试源码越界");
				const stat = await lstat(file);
				if (!stat.isFile() || stat.size > 65536)
					throw Error("测试源码不是文件或超过 64 KiB");
				const source = new TextDecoder("utf-8", { fatal: true }).decode(
					await readFile(file),
				);
				if (redact(source, secrets) !== source) throw Error("测试源码含凭据");
				return { ...test, source };
			} catch (error) {
				return { ...test, issue: redact(String(error), secrets) };
			}
		}),
	);
}
// Pytest exit 0 includes skipped tests. Read the three actual phase reports.
const probe = `
import json, sys, os
import pytest
sys.path.insert(0,os.getcwd())
reports=[]
class Capture:
    def pytest_runtest_logreport(self,report):
        reports.append({"phase":report.when,"outcome":report.outcome,"detail":str(report.longrepr or "")[-4096:]})
code=pytest.main(["-q","--disable-warnings",sys.argv[1]],plugins=[Capture()])
with open(sys.argv[2],"w",encoding="utf8") as f:
    json.dump({"exitCode":int(code),"reports":reports},f)
`;
async function runPhase(
	test: FrozenTest,
	command: string,
	directory: string,
	evidence: EvidenceManifest,
	phase: "baseline" | "artifacts",
	signal?: AbortSignal,
) {
	const temp = await mkdtemp(path.join(os.tmpdir(), "agent-eval-test-"));
	try {
		const cwd = path.join(temp, "project");
		await mkdir(cwd);
		await materialize(directory, cwd, {
			...evidence,
			artifacts: evidence[phase],
		});
		const file = path.join(temp, "tests", test.file);
		await mkdir(path.dirname(file), { recursive: true });
		await writeFile(file, test.source!);
		const resultFile = path.join(temp, "report.json");
		const p = await runProcess(
			command,
			["-I", "-c", probe, file + "::" + test.test, resultFile],
			{
				cwd,
				env: { ...processEnvironment(), PYTEST_DISABLE_PLUGIN_AUTOLOAD: "1" },
				timeoutMs: 30000,
				signal,
			},
		);
		signal?.throwIfAborted();
		const log = (p.stdout + "\n" + p.stderr).slice(-4096);
		if (p.timedOut || p.cleanupError)
			return { status: "error", log, reason: p.cleanupError ?? "测试超时" };
		const saved = await readFile(resultFile, "utf8").catch(() => undefined);
		if (!saved)
			return {
				status: "error",
				reason: "pytest 未生成结果",
				log,
				exitCode: p.code,
			};
		const result = JSON.parse(saved) as {
			exitCode: number;
			reports: { phase: string; outcome: string; detail: string }[];
		};
		const status = result.reports.some(
			(r) => r.phase !== "call" && r.outcome === "failed",
		)
			? "error"
			: result.reports.some((r) => r.outcome === "skipped")
				? "skipped"
				: result.reports.some(
							(r) => r.phase === "call" && r.outcome === "failed",
						)
					? "failed"
					: result.exitCode === 0 &&
							result.reports.some(
								(r) => r.phase === "call" && r.outcome === "passed",
							)
						? "passed"
						: "error";
		return { status, exitCode: result.exitCode, reports: result.reports, log };
	} catch (error) {
		signal?.throwIfAborted();
		return { status: "error", reason: String(error) };
	} finally {
		await rm(temp, { recursive: true, force: true });
	}
}
export async function collectReviewTests(
	tests: FrozenTest[],
	directory: string,
	evidence: EvidenceManifest,
	secrets: string[],
	signal?: AbortSignal,
) {
	const refs: string[] = [];
	for (const test of tests) {
		let results: unknown;
		try {
			if (signal?.aborted) throw Error("已取消复测");
			if (test.issue || !evidence.complete)
				throw Error(test.issue ?? "工作区快照不完整");
			const { command, environmentId } = await pythonEnvironment();
			results = {
				environmentId,
				before: await runPhase(
					test,
					command,
					directory,
					evidence,
					"baseline",
					signal,
				),
				after: await runPhase(
					test,
					command,
					directory,
					evidence,
					"artifacts",
					signal,
				),
			};
		} catch (error) {
			results = { status: "not_run", reason: String(error) };
		}
		refs.push(
			await saveEvidence(
				directory,
				redact(
					JSON.stringify({ ...test, executor: "platform", results }),
					secrets,
				),
				"平台独立复测",
				evidence.refs,
			),
		);
	}
	return refs;
}
