import { readFile } from "node:fs/promises";
import { observedActivity } from "../contracts/activity.js";
import { parseEvalSuite } from "../contracts/schema.js";
import { runEvalSuite } from "../modules/execution/runner.js";

// One SDK process and data directory per case. Stdout is a JSONL event channel.
const suitePath = process.argv[2];
const controller = new AbortController();
process.stdin.setEncoding("utf8");
process.stdin.on("data", () => controller.abort());
const emit = (value: unknown) =>
	process.stdout.write(`${JSON.stringify(value)}\n`);
// Keep the worker available for process-tree cleanup until its parent has
// consumed the complete terminal frame. This also keeps descendants attached
// on Windows, where taskkill needs a live root PID.
const managed = process.argv[3] === "--managed";
let terminal:
	| { type: "result"; result: unknown }
	| { type: "error"; error: string };
try {
	const suite = parseEvalSuite(JSON.parse(await readFile(suitePath, "utf8")));
	const report = await runEvalSuite({
		suite,
		suitePath,
		overrides: { stream: false },
		executionOnly: true,
		signal: controller.signal,
		onText: (text) => emit({ type: "text", text }),
		onSession: (sessionId) => emit({ type: "session", sessionId }),
		onDiagnostic: (event) => emit({ type: "diagnostic", event }),
		onActivity: (event) => {
			const activity = observedActivity(event);
			if (activity) emit({ type: "activity", activity });
		},
	});
	terminal = { type: "result", result: report.cases[0] };
} catch (error) {
	terminal = {
		type: "error",
		error: error instanceof Error ? error.message : String(error),
	};
}
try {
	await new Promise<void>((resolve, reject) =>
		process.stdout.write(JSON.stringify(terminal) + "\n", (error) =>
			error ? reject(error) : resolve(),
		),
	);
} catch {
	process.exit(1);
}
if (!managed) process.exit(terminal.type === "result" ? 0 : 1);
// If the parent disappears before cleanup, its end of stdin closes.
process.stdin.once("end", () => process.exit(0));
if (process.stdin.readableEnded) process.exit(0);
