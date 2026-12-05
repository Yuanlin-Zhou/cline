import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createDockerConsole } from "./service.js";

test("case revision conflicts and retries preserve the original task across restarts", async () => {
	const root = await mkdtemp(path.join(tmpdir(), "docker-console-"));
	let app = await createDockerConsole(root, "sqlite");
	const request = (route: string, data?: unknown) =>
		app.handle(
			new Request(
				"http://localhost/docker-eval/" + route,
				data
					? {
							method: "POST",
							headers: { "content-type": "application/json" },
							body: JSON.stringify(data),
						}
					: {},
			),
		);
	const value = {
		name: "Case",
		repoPath: "/src",
		image: "fixture",
		issue: "original",
		failToPass: "exit 1",
		passToPass: "exit 0",
		reference: "example",
	};
	try {
		const c = await (await request("cases", { value })).json();
		const a = await await request("agents", {
			value: { name: "CLI", install: "true", model: "test", env: ["0INVALID"] },
		});
		expect(a.status).toBe(400);
		// A missing credential fails before Docker is contacted.
		const agent = await (
			await request("agents", {
				value: {
					name: "CLI",
					install: "true",
					model: "test",
					env: ["EVAL_NONEXISTENT_TEST_CREDENTIAL_058"],
				},
			})
		).json();
		const run = await (
			await request("runs", { caseId: c.id, agentId: agent.id })
		).json();
		await request("cases", {
			id: c.id,
			revision: 1,
			value: { ...value, issue: "changed" },
		});
		expect(
			(await request("cases", { id: c.id, revision: 1, value })).status,
		).toBe(400);
		await app.close();
		app = await createDockerConsole(root, "sqlite");
		const retry = await (await request("runs/" + run.id + "/retry", {})).json();
		const detail = await (await request("runs/" + retry.id)).json();
		expect(retry.id).not.toBe(run.id);
		expect(detail.snapshot.task.issue).toBe("original");
		expect(detail.snapshot.caseRevision).toBe(1);
		expect((await request("runs/" + retry.id + "/patch")).status).toBe(404);
		expect((await (await request("cases/" + c.id)).json()).revision).toBe(2);
	} finally {
		await app.close();
		await rm(root, { recursive: true, force: true });
	}
});

test("overriding the execution Agent preserves the case-bound judge Agent", async () => {
	const root = await mkdtemp(path.join(tmpdir(), "docker-console-binding-"));
	const app = await createDockerConsole(root, "sqlite");
	const request = (route: string, data?: unknown) =>
		app.handle(
			new Request(
				"http://localhost/docker-eval/" + route,
				data
					? {
							method: "POST",
							headers: { "content-type": "application/json" },
							body: JSON.stringify(data),
						}
					: {},
			),
		);
	const judge = {
		name: "独立裁判",
		adapter: "command",
		install: "true",
		model: "bound-judge",
		versionScript: "true",
		runScript: "true",
	};
	// Stop before Docker is contacted while making the collected snapshot available.
	const agent = {
		name: "默认 Agent",
		install: "true",
		model: "test",
		env: ["EVAL_NONEXISTENT_TEST_CREDENTIAL_061"],
	};
	const value = {
		name: "案例",
		image: "fixture",
		repoPath: "/src",
		issue: "task",
		failToPass: "exit 1",
		passToPass: "exit 0",
		reference: "reference",
		policy: "llm",
	};
	try {
		const bound = await (await request("agents", { value: agent })).json();
		const override = await (
			await request("agents", { value: { ...agent, name: "覆盖 Agent" } })
		).json();
		const judgeEntry = await (await request("judges", { value: judge })).json();
		expect(
			(
				await request("cases", {
					value: { ...value, agentId: crypto.randomUUID() },
				})
			).status,
		).toBe(400);
		expect(
			(await request("cases", { value: { ...value, judgeAgentId: bound.id } }))
				.status,
		).toBe(400);
		const saved = await (
			await request("cases", {
				value: { ...value, agentId: bound.id, judgeAgentId: judgeEntry.id },
			})
		).json();
		expect(saved.value).toMatchObject({
			agentId: bound.id,
			judgeAgentId: judgeEntry.id,
		});
		for (const agentId of [undefined, override.id]) {
			const response = await request("runs", { caseId: saved.id, agentId });
			expect(response.status).toBe(202);
			const run = await response.json();
			const detail = await (await request("runs/" + run.id)).json();
			expect(detail.snapshot).toMatchObject({
				agentId: agentId ?? bound.id,
				judgeAgent: { id: judgeEntry.id, revision: 1, name: "独立裁判" },
				task: { judge: { agent: judge, threshold: 80 } },
			});
		}
		const noJudge = await (
			await request("cases", { value: { ...value, agentId: bound.id } })
		).json();
		const missing = await request("runs", { caseId: noJudge.id });
		expect(missing.status).toBe(400);
		expect((await missing.json()).error).toContain("请绑定裁判 Agent");
		const scripts = await (
			await request("runs", { caseId: saved.id, policy: "scripts" })
		).json();
		expect(
			(await (await request("runs/" + scripts.id)).json()).snapshot.task.judge,
		).toBeUndefined();

		const oldJudge = {
			endpoint: "http://localhost:12345/judge",
			model: "legacy-judge",
			threshold: 80,
		};
		const legacy = await (
			await request("cases", { value: { ...value, judge: oldJudge } })
		).json();
		const legacyRun = await (
			await request("runs", { caseId: legacy.id, agentId: override.id })
		).json();
		expect(
			(await (await request("runs/" + legacyRun.id)).json()).snapshot.task
				.judge,
		).toEqual(oldJudge);
	} finally {
		await app.close();
		await rm(root, { recursive: true, force: true });
	}
});
