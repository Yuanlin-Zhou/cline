import { mkdir, readFile, writeFile } from "node:fs/promises";
import { appendFileSync } from "node:fs";
import path from "node:path";
import { runDockerTask } from "../src/infrastructure/docker/task.js";

const [config, directory] = process.argv.slice(2);
if (!config || !directory)
	throw Error("Usage: bun run docker:task <task.json> <new-output-directory>");
const task = JSON.parse(await readFile(config, "utf8"));
await mkdir(directory);
const controller = new AbortController();
const cancel = () => controller.abort();
process.once("SIGINT", cancel);
process.once("SIGTERM", cancel);
const started = Date.now();
try {
	const { patch: _patch, ...report } = await runDockerTask(
		task,
		(event) => {
			const line = JSON.stringify(event);
			console.error(line);
			appendFileSync(path.join(directory, "stages.jsonl"), line + "\n");
		},
		controller.signal,
		(patch) => writeFile(path.join(directory, "solution.patch"), patch),
	);
	await writeFile(
		path.join(directory, "report.json"),
		JSON.stringify(
			{ ...report, totalDurationMs: Date.now() - started },
			null,
			2,
		),
	);
	process.exitCode =
		report.status === "passed" ? 0 : report.status === "failed" ? 1 : 2;
} catch (error) {
	const message = error instanceof Error ? error.message : String(error);
	await writeFile(
		path.join(directory, "report.json"),
		JSON.stringify({
			status: controller.signal.aborted ? "cancelled" : "error",
			message,
			totalDurationMs: Date.now() - started,
		}),
	);
	console.error(message);
	process.exitCode = 2;
} finally {
	process.off("SIGINT", cancel);
	process.off("SIGTERM", cancel);
}
