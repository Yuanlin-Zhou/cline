import { cliStatistics } from "../modules/runs/case-statistics.js";
import { randomUUID } from "node:crypto";
import { TerminalTrace } from "../modules/execution/terminal-trace.js";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseEvalSuite } from "../contracts/schema.js";
import { judgeResults } from "../modules/judging/bindings.js";
import { HELP, parseCliArgs } from "./args.js";

async function main(): Promise<void> {
	const options = parseCliArgs(process.argv.slice(2));
	if ("help" in options) {
		process.stdout.write(HELP);
		return;
	}

	const runId = randomUUID();
	const trace = new TerminalTrace({ runId, entry: "cli" }, "suite.load");
	try {
		const inputPath = path.resolve(options.inputPath);
		const suite = parseEvalSuite(JSON.parse(await readFile(inputPath, "utf8")));
		const { runEvalSuite } = await import("../modules/execution/runner.js");
		trace.next("suite.execute");
		const report = await runEvalSuite({
			runId,
			suite,
			suitePath: inputPath,
			overrides: options.overrides,
			onDiagnostic: (event) => {
				const stage = (event as { stage?: string }).stage;
				if (
					stage &&
					[
						"sdk_initializing",
						"sdk_ready",
						"sdk_disposing",
						"sdk_disposed",
					].includes(stage)
				)
					trace.next(stage);
			},
			onCaseStart: (caseDefinition) => {
				trace.next("suite.case", { caseId: caseDefinition.id });
				process.stderr.write(`[run] ${caseDefinition.id}\n`);
			},
			onCaseComplete: (result) => {
				process.stderr.write(
					`[${result.status}] ${result.id} (${result.durationMs}ms)\n`,
				);
			},
		});
		trace.next("report.write");
		const json = `${JSON.stringify(report, null, 2)}\n`;

		if (options.outputPath) {
			const outputPath = path.resolve(options.outputPath);
			await mkdir(path.dirname(outputPath), { recursive: true });
			await writeFile(outputPath, json, "utf8");
			process.stderr.write(`[report] ${outputPath}\n`);
		}
		process.stdout.write(json);
		process.stderr.write("\n案例统计\n" + cliStatistics(report.cases) + "\n");
		if (
			report.cases.some(
				(c) => c.grading || judgeResults(c).some((b) => b.affectsOutcome),
			)
		) {
			process.exitCode = report.cases.some((c) => c.status === "failed")
				? 1
				: report.cases.some(
							(c) =>
								c.status !== "passed" ||
								c.execution?.status === "error" ||
								c.grading?.status === "error",
						)
					? 2
					: 0;
		} else if (report.summary.failed > 0) process.exitCode = 1;
		trace.finish(process.exitCode ? "failed" : "completed");
	} catch (error) {
		trace.finish("error", error);
		throw error;
	}
}

main().catch((error: unknown) => {
	const message = error instanceof Error ? error.message : String(error);
	process.stderr.write(`agent-eval: ${message}\n\n${HELP}`);
	process.exitCode = 2;
});
