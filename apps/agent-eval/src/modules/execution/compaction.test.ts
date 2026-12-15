import { test, expect } from "bun:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { EvalReport } from "../../contracts/evaluation.js";

test("CLI: compact dense history before the window guard, preserve JSON and report blocked input", async () => {
	const home = await mkdtemp(path.join(tmpdir(), "eval-window-"));
	let requests = 0;
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			const body = await request.json();
			requests++;
			const chunk = {
				id: "local",
				model: body.model,
				object: "chat.completion.chunk",
				created: 1,
				choices: [
					{
						index: 0,
						delta: { role: "assistant", content: "ok" },
						message: { role: "assistant", content: "ok" },
						finish_reason: "stop",
					},
				],
			};
			return body.stream
				? new Response(
						"data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n",
						{ headers: { "Content-Type": "text/event-stream" } },
					)
				: Response.json(chunk);
		},
	});
	try {
		const file = path.join(home, "suite.json");
		const history = Array.from({ length: 20 }, (_, i) => ({
			role: i % 2 ? "assistant" : "user",
			content: " a".repeat(335),
		}));
		const base = { replayMode: "full-task", prompt: "answer", history };
		await writeFile(
			file,
			JSON.stringify({
				version: 1,
				defaults: {
					providerId: "openai-compatible",
					modelId: "deepseek-v4.1-flash",
					baseUrl: server.url.href,
					apiKeyEnv: "EVAL_LOCAL_KEY",
					contextWindowTokens: 8192,
					tools: "none",
					systemPrompt: "test",
				},
				cases: [
					...["basic", "agentic"].map((strategy) => ({
						...base,
						id: strategy,
						fullTaskRuntime: { compaction: { enabled: true, strategy } },
					})),
					{ ...base, id: "short", history: [] },
					{
						...base,
						id: "disabled",
						fullTaskRuntime: { compaction: { enabled: false } },
					},
					{
						...base,
						id: "oversized",
						history: [],
						systemPrompt: " a".repeat(9000),
					},
				],
			}),
		);
		const proc = Bun.spawn(
			[
				process.execPath,
				path.resolve(import.meta.dir, "../../cli/index.ts"),
				file,
			],
			{
				cwd: home,
				env: { ...process.env, HOME: home, EVAL_LOCAL_KEY: "loopback" },
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [out, err] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
		]);
		const report: EvalReport = JSON.parse(out);
		expect(err).toContain("工具调用数");
		expect(report.cases).toHaveLength(5);
		for (const r of report.cases.slice(0, 2)) {
			expect(r.status).toBe("passed");
			expect(r.runtime?.compactionEstimate).toMatchObject({
				maxInputTokens: 6144,
				reservedOutputTokens: 2048,
				source: "BPE",
			});
			expect(r.runtime?.compactionEvents.at(-1)).toMatchObject({
				payload: {
					event: { metadata: { phase: "completed", strategy: r.id } },
				},
			});
		}
		expect(report.cases[2].status).toBe("passed");
		expect(report.cases[2].runtime?.compactionEvents).toEqual([]);
		expect(report.cases[3].runtime?.compactionEvents).toEqual([]);
		for (const r of report.cases.slice(3))
			expect(r.error).toContain("超过上下文窗口");
		expect(requests).toBe(4);
	} finally {
		server.stop(true);
		await rm(home, { recursive: true, force: true });
	}
}, 30000);
