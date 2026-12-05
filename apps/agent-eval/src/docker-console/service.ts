import { Database } from "bun:sqlite";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
	appendFileSync,
} from "node:fs";
import path from "node:path";
import { acquireServiceLock } from "../infrastructure/filesystem/service-lock.js";
import {
	runDockerTask,
	type DockerTask,
} from "../infrastructure/docker/task.js";
import {
	catalog,
	type AgentConfig,
	type CaseConfig,
	type Kind,
} from "./catalog.js";
import clientScript from "./app.js" with { type: "text" };
import stylesheet from "./styles.css" with { type: "text" };
import html from "./console.html.txt" with { type: "text" };

const prefix = "/docker-eval";
type Row = {
	id: string;
	caseName: string;
	agentName: string;
	createdAt: string;
	status: string;
	durationMs: number | null;
};

function saveArtifact(target: string, data: string | Buffer) {
	const temporary = target + ".tmp";
	writeFileSync(temporary, data);
	renameSync(temporary, target);
}

function validate(kind: Kind, v: Record<string, unknown>) {
	const required =
		kind === "cases"
			? [
					"name",
					"image",
					"repoPath",
					"issue",
					"reference",
					"failToPass",
					"passToPass",
				]
			: ["name", "install", "model"];
	for (const key of required)
		if (typeof v?.[key] !== "string" || !(v[key] as string).trim())
			throw Error("缺少字段 " + key);
	if (kind === "agents") {
		if (!["opencode", "command"].includes(String(v.adapter ?? "opencode")))
			throw Error("未知 Agent 类型");
		if (v.adapter === "command" && (!v.runScript || !v.versionScript))
			throw Error("请填写版本检查和执行脚本");
		if (
			v.env !== undefined &&
			(!Array.isArray(v.env) ||
				!v.env.every(
					(x) => typeof x === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(x),
				))
		)
			throw Error("凭据须使用环境变量名");
	} else {
		if (
			!path.posix.isAbsolute(String(v.repoPath)) ||
			!path.posix.isAbsolute(String(v.execPath ?? "/"))
		)
			throw Error("容器路径必须为绝对路径");
		if (
			!["scripts", "llm", "all", "any"].includes(String(v.policy ?? "scripts"))
		)
			throw Error("未知评分策略");
		if (v.policy && v.policy !== "scripts" && !v.judge)
			throw Error("该策略需要裁判配置");
	}
}

export async function createDockerConsole(
	root: string,
	mode = process.env.EVAL_CASE_STORAGE ?? "sqlite",
) {
	const release = acquireServiceLock(root);
	const sql = new Database(path.join(root, "console.sqlite"), { create: true });
	sql.exec(
		"PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, caseName TEXT,agentName TEXT,createdAt TEXT,status TEXT,durationMs INTEGER,snapshot TEXT NOT NULL)",
	);
	let records;
	try {
		records = await catalog(sql, mode);
	} catch (e) {
		sql.close();
		release();
		throw e;
	}
	const repo = records;
	const dir = (id: string) => path.join(root, "runs", id);
	const rows = () =>
		sql
			.query(
				"SELECT id,caseName,agentName,createdAt,status,durationMs FROM runs ORDER BY rowid DESC",
			)
			.all() as Row[];
	const setStatus = (id: string, status: string, ms: number) => {
		sql.run("UPDATE runs SET status=?,durationMs=? WHERE id=?", [
			status,
			ms,
			id,
		]);
		console.error(
			"[agent-eval] " +
				JSON.stringify({
					at: new Date().toISOString(),
					id,
					stage: "run.status",
					status,
					durationMs: ms,
				}),
		);
	};
	const stale = sql
		.query("SELECT id FROM runs WHERE status IN ('running','interrupted')")
		.all() as { id: string }[];
	const exec = promisify(execFile);
	for (const { id } of stale) {
		const marker = path.join(dir(id), "cleanup-complete");
		if (existsSync(marker)) continue;
		try {
			const { stdout } = await exec(
				"docker",
				["ps", "-aq", "--filter", "label=agent-eval.run=" + id],
				{ timeout: 10000 },
			);
			const ids = stdout.trim().split(/\s+/).filter(Boolean);
			if (ids.length)
				await exec("docker", ["rm", "-fv", ...ids], { timeout: 30000 });
			writeFileSync(marker, "");
		} catch {
			console.error("[agent-eval] interrupted run cleanup pending", id);
		}
	}
	sql.run("UPDATE runs SET status='interrupted' WHERE status='running'");
	let current: { id: string; controller: AbortController } | undefined;
	let draining: Promise<void> | undefined;
	let closing = false;
	async function drain() {
		while (!closing) {
			const pending = sql
				.query(
					"SELECT id,snapshot FROM runs WHERE status='queued' ORDER BY rowid LIMIT 1",
				)
				.get() as { id: string; snapshot: string } | null;
			if (!pending) break;
			const { id } = pending,
				start = Date.now(),
				controller = new AbortController();
			current = { id, controller };
			setStatus(id, "running", 0);
			try {
				const { task } = JSON.parse(pending.snapshot);
				const { patch, ...report } = await runDockerTask(
					task,
					(event) => {
						const line = JSON.stringify({ ...event, id });
						console.error("[agent-eval] " + line);
						appendFileSync(path.join(dir(id), "events.jsonl"), line + "\n");
					},
					controller.signal,
					async (patch) => {
						saveArtifact(path.join(dir(id), "solution.patch"), patch);
					},
					id,
				);
				saveArtifact(path.join(dir(id), "report.json"), JSON.stringify(report));
				setStatus(
					id,
					controller.signal.aborted ? "cancelled" : report.status,
					Date.now() - start,
				);
			} catch (error) {
				const status = controller.signal.aborted ? "cancelled" : "error";
				try {
					saveArtifact(
						path.join(dir(id), "report.json"),
						JSON.stringify({
							status,
							error: error instanceof Error ? error.message : String(error),
						}),
					);
				} finally {
					setStatus(id, status, Date.now() - start);
				}
			} finally {
				current = undefined;
			}
		}
	}
	function kick() {
		if (!closing && !draining)
			draining = drain()
				.catch((e) => console.error("Docker queue", e))
				.finally(() => {
					draining = undefined;
					if (
						!closing &&
						sql.query("SELECT 1 FROM runs WHERE status='queued'").get()
					)
						kick();
				});
	}
	kick();
	async function handle(request: Request) {
		const url = new URL(request.url),
			route = url.pathname.slice(prefix.length);
		if (
			!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
			request.headers.get("sec-fetch-site") === "cross-site" ||
			(request.headers.has("origin") &&
				request.headers.get("origin") !== url.origin)
		)
			return new Response(null, { status: 403 });
		if (
			request.method === "POST" &&
			!request.headers.get("content-type")?.startsWith("application/json")
		)
			return new Response(null, { status: 415 });
		try {
			if (request.method === "GET" && route === "/app.js")
				return new Response(clientScript, {
					headers: { "content-type": "application/javascript" },
				});
			if (request.method === "GET" && route === "/styles.css")
				return new Response(stylesheet, {
					headers: { "content-type": "text/css" },
				});
			if (request.method === "GET" && (route === "" || route === "/"))
				return new Response(html, {
					headers: {
						"content-type": "text/html;charset=utf-8",
						"cache-control": "no-store",
					},
				});
			const entry = /^\/(cases|agents)\/([a-f0-9-]{36})$/.exec(route);
			if (request.method === "GET" && entry) {
				const record = await repo.get(entry[1] as Kind, entry[2]);
				return record
					? Response.json(record)
					: new Response(null, { status: 404 });
			}
			if (request.method === "GET" && route === "/runs")
				return Response.json(rows());
			if (request.method === "GET" && route === "/state")
				return Response.json({
					cases: await repo.list("cases"),
					agents: await repo.list("agents"),
					runs: rows(),
					storage: mode,
				});
			if (
				request.method === "POST" &&
				(route === "/cases" || route === "/agents")
			) {
				const kind = route.slice(1) as Kind;
				const { id, revision, value } = await request.json();
				validate(kind, value);
				if (id && (!Number.isSafeInteger(revision) || revision < 1))
					throw Error("无效修订号");
				return Response.json(
					await repo.save(kind, id ?? randomUUID(), id ? revision : 0, value),
				);
			}
			if (request.method === "POST" && route === "/runs") {
				const { caseId, agentId, policy } = await request.json();
				const [c, a] = await Promise.all([
					repo.get("cases", caseId),
					repo.get("agents", agentId),
				]);
				if (!c || !a) throw Error("请选择已有案例和 Agent");
				const task: DockerTask = {
					...(c.value as CaseConfig),
					policy: policy ?? (c.value as CaseConfig).policy,
					agent: a.value as AgentConfig,
				};
				validate("cases", task as unknown as Record<string, unknown>);
				const id = randomUUID();
				mkdirSync(dir(id), { recursive: true });
				sql.run("INSERT INTO runs VALUES(?,?,?,?, 'queued',NULL,?)", [
					id,
					c.value.name,
					a.value.name,
					new Date().toISOString(),
					JSON.stringify({
						caseId,
						agentId,
						caseRevision: c.revision,
						agentRevision: a.revision,
						task,
					}),
				]);
				kick();
				return Response.json({ id }, { status: 202 });
			}
			const compare = /^\/compare\/([a-f0-9-]{36})$/.exec(route);
			if (request.method === "GET" && compare) {
				const results = sql
					.query(
						"SELECT id,agentName,createdAt,status,snapshot FROM runs WHERE json_extract(snapshot,'$.caseId')=? ORDER BY rowid DESC",
					)
					.all(compare[1]) as {
					id: string;
					agentName: string;
					createdAt: string;
					status: string;
					snapshot: string;
				}[];
				return Response.json(
					results.map(({ snapshot, ...r }) => {
						const file = path.join(dir(r.id), "report.json"),
							report = existsSync(file)
								? JSON.parse(readFileSync(file, "utf8"))
								: {};
						return {
							...r,
							model: JSON.parse(snapshot).task.agent.model,
							steps: report.result?.steps,
							input: report.result?.usage?.input,
							output: report.result?.usage?.output,
							durationMs: report.durationMs,
							scripts: report.scriptPassed,
							score: report.judge?.score,
						};
					}),
				);
			}
			const match = /^\/runs\/([a-f0-9-]{36})(?:\/(patch|cancel|retry))?$/.exec(
				route,
			);
			if (match) {
				const [, id, action] = match;
				const row = sql.query("SELECT * FROM runs WHERE id=?").get(id) as
					| (Row & { snapshot: string })
					| null;
				if (!row) return new Response(null, { status: 404 });
				if (action === "retry" && request.method === "POST") {
					const next = randomUUID();
					mkdirSync(dir(next), { recursive: true });
					sql.run("INSERT INTO runs VALUES(?,?,?,?, 'queued',NULL,?)", [
						next,
						row.caseName,
						row.agentName,
						new Date().toISOString(),
						row.snapshot,
					]);
					kick();
					return Response.json({ id: next }, { status: 202 });
				}
				if (action === "cancel" && request.method === "POST") {
					if (current?.id === id) current.controller.abort();
					else if (row.status === "queued") setStatus(id, "cancelled", 0);
					return Response.json({ id });
				}
				if (request.method === "GET") {
					const artifact = (name: string) => path.join(dir(id), name);
					const hasPatch = existsSync(artifact("solution.patch"));
					if (action === "patch")
						return hasPatch
							? new Response(Bun.file(artifact("solution.patch")), {
									headers: {
										"Content-Disposition":
											'attachment; filename="solution.patch"',
									},
								})
							: new Response(null, { status: 404 });
					const events = existsSync(artifact("events.jsonl"))
						? readFileSync(artifact("events.jsonl"), "utf8")
								.trim()
								.split("\n")
								.filter(Boolean)
								.map((s) => JSON.parse(s))
						: [];
					const report = existsSync(artifact("report.json"))
						? JSON.parse(readFileSync(artifact("report.json"), "utf8"))
						: null;
					return Response.json({
						...row,
						snapshot: JSON.parse(row.snapshot),
						events,
						report,
						hasPatch,
					});
				}
			}
			return new Response(null, { status: 404 });
		} catch (e) {
			return Response.json(
				{ error: e instanceof Error ? e.message : String(e) },
				{ status: 400 },
			);
		}
	}
	return {
		handle,
		close: async () => {
			closing = true;
			current?.controller.abort();
			await draining;
			await repo.close();
			sql.close();
			release();
		},
	};
}
