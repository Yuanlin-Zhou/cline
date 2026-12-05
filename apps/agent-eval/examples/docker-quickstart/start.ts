// Run from the repository or its extracted release using Bun.
import task from "./task.json";
import { isDeepStrictEqual } from "node:util";

const origin = new URL(process.argv[2] ?? "http://127.0.0.1:3130").origin;
async function api(route: string, data?: unknown) {
	const response = await fetch(
		origin + "/api/docker-eval/" + route,
		data === undefined
			? {}
			: {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(data),
				},
	);
	if (!response.ok) throw Error(route + ": " + (await response.text()));
	return response.json();
}
const state = await api("state");
async function register(kind: "cases" | "agents", value: { name: string }) {
	for (const entry of state[kind]) {
		if (entry.value.name !== value.name) continue;
		const record = await api(kind + "/" + entry.id);
		if (isDeepStrictEqual(record.value, value)) return entry.id;
	}
	return (await api(kind, { value })).id;
}
const { agent, ...example } = task;
const caseId = await register("cases", example);
const agentId = await register("agents", agent);
const run = await api("runs", { caseId, agentId });
console.log("已提交示例运行", run.id);
console.log(origin + "/#/docker/runs");
