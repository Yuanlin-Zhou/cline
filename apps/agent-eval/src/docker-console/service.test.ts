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
