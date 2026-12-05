import { Database } from "bun:sqlite";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomUUID } from "node:crypto";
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
	type Entry,
	type JudgeAgentConfig,
	type Kind,
} from "./catalog.js";
import {
	batchStore,
	maxConcurrency,
	type RunRow,
	type RunSnapshot,
} from "./batches.js";
import { checkLocalImage } from "../infrastructure/docker/local-image.js";
import {
	validateDockerTask,
	probeDockerAgent,
} from "../infrastructure/docker/task.js";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const policyValues = ["scripts", "llm", "all", "any"];
const moduleOf = (value: { module?: unknown }) =>
	String(value.module || "默认模块");

function saveArtifact(target: string, data: string | Buffer) {
	const temporary = target + ".tmp";
	writeFileSync(temporary, data);
	renameSync(temporary, target);
}

function validateJudge(judge: unknown) {
	if (!judge || typeof judge !== "object" || Array.isArray(judge))
		throw Error("裁判配置须为对象");
	const { endpoint, model, threshold, apiKeyEnv } = judge as Record<
		string,
		unknown
	>;
	const url = typeof endpoint === "string" ? URL.parse(endpoint) : null;
	if (
		!url ||
		!["http:", "https:"].includes(url.protocol) ||
		url.username ||
		url.password
	)
		throw Error("请填写有效的裁判 HTTP(S) API 地址，凭据请使用环境变量");
	if (typeof model !== "string" || !model.trim()) throw Error("请填写裁判模型");
	if (
		typeof threshold !== "number" ||
		!Number.isFinite(threshold) ||
		threshold < 0 ||
		threshold > 100
	)
		throw Error("裁判通过阈值须为 0–100");
	if (
		apiKeyEnv !== undefined &&
		(typeof apiKeyEnv !== "string" ||
			!/^[A-Za-z_][A-Za-z0-9_]*$/.test(apiKeyEnv))
	)
		throw Error("裁判凭据须使用环境变量名");
}

function taskForCase(
	config: CaseConfig,
	agent: AgentConfig,
	judge?: JudgeAgentConfig,
	override?: DockerTask["policy"],
): DockerTask {
	const policy = override ?? config.policy ?? "scripts";
	if (!policyValues.includes(policy)) throw Error("未知评分策略");
	let selectedJudge = config.judge;
	if (policy !== "scripts" && judge) {
		if ("endpoint" in judge) {
			const { endpoint, model, threshold, apiKeyEnv } = judge;
			selectedJudge = { endpoint, model, threshold, apiKeyEnv };
		} else {
			selectedJudge = { agent: judge, threshold: config.judgeThreshold ?? 80 };
		}
	}
	if (policy !== "scripts" && !selectedJudge)
		throw Error("该评分策略需要 LLM 裁判，请绑定裁判 Agent 或改用脚本评分");
	return { ...config, policy, judge: selectedJudge, agent };
}

function validate(kind: Kind, v: Record<string, unknown>) {
	if (!v || typeof v !== "object" || Array.isArray(v))
		throw Error("配置须为对象");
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
	if (kind !== "cases") {
		if (!["opencode", "command"].includes(String(v.adapter ?? "opencode")))
			throw Error("未知 Agent 类型");
		if (
			v.adapter === "command" &&
			![v.runScript, v.versionScript].every(
				(script) => typeof script === "string" && script.trim(),
			)
		)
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
			v.agentId !== undefined &&
			(typeof v.agentId !== "string" || !uuid.test(v.agentId))
		)
			throw Error("请选择已有的执行 Agent");
		if (
			v.judgeAgentId !== undefined &&
			(typeof v.judgeAgentId !== "string" || !uuid.test(v.judgeAgentId))
		)
			throw Error("请选择已有的裁判 Agent");
		if (
			v.judgeThreshold !== undefined &&
			(typeof v.judgeThreshold !== "number" ||
				!Number.isFinite(v.judgeThreshold) ||
				v.judgeThreshold < 0 ||
				v.judgeThreshold > 100)
		)
			throw Error("裁判通过阈值须为 0–100");
		if (
			v.module !== undefined &&
			(typeof v.module !== "string" || !v.module.trim())
		)
			throw Error("模块名称不能为空");
		for (const key of ["tags", "includePaths", "excludePaths"]) {
			const values = v[key];
			if (
				values !== undefined &&
				(!Array.isArray(values) ||
					!values.every((entry) => typeof entry === "string" && entry.trim()))
			) {
				throw Error(key + " 必须为非空字符串列表");
			}
		}
		if (
			!path.posix.isAbsolute(String(v.repoPath)) ||
			!path.posix.isAbsolute(String(v.execPath ?? "/"))
		)
			throw Error("容器路径必须为绝对路径");
		if (!policyValues.includes(String(v.policy ?? "scripts")))
			throw Error("未知评分策略");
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
	const batches = batchStore(sql);
	const setStage = sql.query("UPDATE runs SET stage=? WHERE id=?");
	sql.exec(
		"CREATE TABLE IF NOT EXISTS agent_probes (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, status TEXT NOT NULL, checkedAt TEXT NOT NULL)",
	);
	const saveProbe = sql.query(
		"INSERT OR REPLACE INTO agent_probes VALUES (?,?,?,?)",
	);
	const dir = (id: string) => path.join(root, "runs", id);
	const rows = () =>
		sql
			.query(
				"SELECT id,caseName,agentName,createdAt,status,durationMs FROM runs ORDER BY rowid DESC",
			)
			.all() as RunRow[];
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
	const running = new Map<
		string,
		{ controller: AbortController; job: Promise<void> }
	>();
	const probes = new Map<
		string,
		{ controller: AbortController; job: Promise<unknown> }
	>();
	let closing = false;
	async function run(
		pending: RunRow & { snapshot: string },
		controller: AbortController,
	) {
		const { id } = pending;
		const start = Date.now();
		setStatus(id, "running", 0);
		try {
			mkdirSync(dir(id), { recursive: true });
			const { task } = JSON.parse(pending.snapshot) as RunSnapshot;
			const { patch, ...report } = await runDockerTask(
				task,
				(event) => {
					if (event.status === "started" && !event.stage.endsWith("cleanup"))
						setStage.run(event.stage, id);
					const line = JSON.stringify({ ...event, id });
					console.error("[agent-eval] " + line);
					appendFileSync(path.join(dir(id), "events.jsonl"), line + "\n");
				},
				controller.signal,
				async (patch) =>
					saveArtifact(path.join(dir(id), "solution.patch"), patch),
				id,
			);
			saveArtifact(path.join(dir(id), "report.json"), JSON.stringify(report));
			setStatus(
				id,
				controller.signal.aborted
					? closing
						? "interrupted"
						: "cancelled"
					: report.status,
				Date.now() - start,
			);
		} catch (error) {
			const status =
				controller.signal.aborted && !closing
					? "cancelled"
					: closing
						? "interrupted"
						: "error";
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
		}
	}
	function kick() {
		while (!closing && running.size + probes.size < maxConcurrency) {
			const pending = batches.pending();
			if (!pending) return;
			const controller = new AbortController();
			const job = run(pending, controller)
				.catch((error) => console.error("Docker queue", error))
				.finally(() => {
					running.delete(pending.id);
					kick();
				});
			running.set(pending.id, { controller, job });
		}
	}
	function cancel(id: string) {
		const active = running.get(id);
		if (active) active.controller.abort();
		else
			sql.run(
				"UPDATE runs SET status='cancelled',durationMs=0 WHERE id=? AND status='queued'",
				[id],
			);
	}
	function retry(row: RunRow & { snapshot: string }) {
		const id = randomUUID();
		batches.insertRun.run(
			id,
			row.caseName,
			row.agentName,
			new Date().toISOString(),
			row.snapshot,
			row.batchId,
			row.itemId,
			row.round,
			row.attempt == null ? null : row.attempt + 1,
		);
		return id;
	}
	const runRow = sql.query<RunRow & { snapshot: string }, [string]>(
		"SELECT * FROM runs WHERE id=?",
	);
	kick();

	async function resolveJudgeAgent(
		config: CaseConfig,
		policy?: DockerTask["policy"],
		cache = new Map<string, Entry | null>(),
	) {
		const id = config.judgeAgentId;
		if (!id || (policy ?? config.policy ?? "scripts") === "scripts")
			return undefined;
		if (!cache.has(id)) cache.set(id, await repo.get("judges", id));
		const judge = cache.get(id);
		if (!judge) throw Error("案例绑定的裁判 Agent 已不存在，请重新绑定");
		return judge;
	}
	const judgeIdentity = (entry: Entry) => ({
		id: entry.id,
		revision: entry.revision,
		name: entry.value.name,
	});

	async function prepareBatch(data: {
		caseIds: string[];
		agentId?: string;
		name: string;
		note?: string;
		rounds: number;
		concurrency: number;
		policy?: DockerTask["policy"];
	}) {
		const { caseIds, agentId, name, note, rounds, concurrency, policy } = data;
		if (
			!Array.isArray(caseIds) ||
			!caseIds.length ||
			!caseIds.every((id) => typeof id === "string" && uuid.test(id)) ||
			new Set(caseIds).size !== caseIds.length
		) {
			throw Error("请选择已有且不重复的案例");
		}
		if (
			typeof name !== "string" ||
			!name.trim() ||
			(note !== undefined && typeof note !== "string")
		)
			throw Error("请填写批次名称，备注须为文本");
		if (
			!Number.isInteger(rounds) ||
			rounds < 1 ||
			rounds > 100 ||
			!Number.isInteger(concurrency) ||
			concurrency < 1 ||
			concurrency > maxConcurrency
		)
			throw Error("轮数须为 1–100，并发须为 1–" + maxConcurrency);
		if (policy !== undefined && !policyValues.includes(policy))
			throw Error("未知评分策略");
		if (
			agentId !== undefined &&
			(typeof agentId !== "string" || !uuid.test(agentId))
		)
			throw Error("请选择有效的批次 Agent");
		const agents = new Map<string, Entry | null>();
		const judges = new Map<string, Entry | null>();
		const images = new Map<
			string,
			Awaited<ReturnType<typeof checkLocalImage>>
		>();
		const checks: {
			caseId: string;
			caseName: string;
			agentName?: string;
			judgeAgentName?: string;
			image?: string;
			imageId?: string;
			error?: string;
		}[] = [];
		const cases: {
			caseName: string;
			agentName: string;
			snapshot: RunSnapshot;
		}[] = [];
		for (const caseId of caseIds) {
			const entry = await repo.get("cases", caseId);
			const caseName = entry?.value.name ?? "案例已不存在";
			const check: (typeof checks)[number] = { caseId, caseName };
			checks.push(check);
			try {
				if (!entry) throw Error("案例已不存在，请重新选择");
				const config = entry.value as CaseConfig;
				const selectedAgentId = agentId ?? config.agentId;
				if (!selectedAgentId)
					throw Error("案例未绑定默认 Agent，请绑定后重试或为批次指定 Agent");
				if (!agents.has(selectedAgentId))
					agents.set(
						selectedAgentId,
						await repo.get("agents", selectedAgentId),
					);
				const agent = agents.get(selectedAgentId);
				if (!agent) throw Error("Agent 配置已不存在，请重新选择");
				check.agentName = agent.value.name;
				const judge = await resolveJudgeAgent(config, policy, judges);
				if (judge) check.judgeAgentName = judge.value.name;
				const task = taskForCase(
					config,
					agent.value as AgentConfig,
					judge?.value as JudgeAgentConfig | undefined,
					policy,
				);
				validateDockerTask(task);
				if (task.judge && "endpoint" in task.judge) {
					validateJudge(task.judge);
					if (task.judge.apiKeyEnv && !process.env[task.judge.apiKeyEnv])
						throw Error("裁判凭据未配置");
				}
				check.image = config.image;
				let image = images.get(config.image);
				if (!image) {
					image = await checkLocalImage(config.image);
					images.set(config.image, image);
				}
				if (image.status !== "ready") {
					throw Error(
						image.status === "image_missing"
							? "缺少本地镜像：" + image.image
							: image.message,
					);
				}
				check.imageId = image.imageId;
				cases.push({
					caseName,
					agentName: agent.value.name,
					snapshot: {
						caseId,
						agentId: selectedAgentId,
						caseRevision: entry.revision,
						agentRevision: agent.revision,
						judgeAgent: judge && judgeIdentity(judge),
						imageReference: task.image,
						task: { ...task, image: image.imageId },
					},
				});
			} catch (error) {
				check.error = error instanceof Error ? error.message : String(error);
			}
		}
		return {
			checks,
			cases,
			configuration: {
				name: name.trim(),
				note: note?.trim() ?? "",
				agentName: agentId
					? (agents.get(agentId)?.value.name ?? "指定 Agent")
					: "沿用案例绑定",
				rounds,
				concurrency,
				policy: policy ?? null,
			},
		};
	}
	async function handle(request: Request) {
		const url = new URL(request.url),
			route = url.pathname.replace(/^\/(?:api\/)?docker-eval/, "");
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
			if (request.method === "POST" && route === "/images/check") {
				const { image } = await request.json();
				if (typeof image !== "string") throw Error("请输入镜像引用");
				return Response.json(await checkLocalImage(image));
			}
			if (request.method === "POST" && route === "/agents/probe") {
				const { agentId, image } = await request.json();
				if (
					typeof agentId !== "string" ||
					!uuid.test(agentId) ||
					typeof image !== "string"
				)
					throw Error("请选择 Agent 和本地镜像");
				const entry = await repo.get("agents", agentId);
				if (!entry) throw Error("Agent 配置已不存在");
				if (probes.has(agentId) || running.size + probes.size >= maxConcurrency)
					return Response.json(
						{ error: "执行器正忙，请稍后再试" },
						{ status: 409 },
					);
				const controller = new AbortController();
				const job = probeDockerAgent(
					image,
					entry.value as AgentConfig,
					controller.signal,
				);
				probes.set(agentId, { controller, job });
				try {
					const result = await job;
					saveProbe.run(
						agentId,
						entry.revision,
						"passed",
						new Date().toISOString(),
					);
					return Response.json(result);
				} catch (error) {
					saveProbe.run(
						agentId,
						entry.revision,
						"error",
						new Date().toISOString(),
					);
					throw error;
				} finally {
					probes.delete(agentId);
					kick();
				}
			}
			if (request.method === "POST" && route === "/cases/import") {
				const { values, commit, module } = await request.json();
				if (!Array.isArray(values) || !values.length)
					throw Error("请选择包含案例列表的 JSON 文件");
				if (
					module !== undefined &&
					(typeof module !== "string" || !module.trim())
				)
					throw Error("目标模块名称不能为空");
				const key = (value: { name: unknown; module?: unknown }) =>
					JSON.stringify([moduleOf(value).trim(), String(value.name).trim()]);
				const existing = new Set(
					(await repo.list("cases")).map(({ value }) =>
						key(value as { name: unknown; module?: unknown }),
					),
				);
				const entries: { id: string; revision: number; value: CaseConfig }[] =
					[];
				const agentIds = values.some((value) => value?.agentId)
					? new Set((await repo.list("agents")).map(({ id }) => id))
					: new Set<string>();
				const judgeIds = values.some((value) => value?.judgeAgentId)
					? new Set((await repo.list("judges")).map(({ id }) => id))
					: new Set<string>();
				const items = values.map(
					(raw: Record<string, unknown>, index: number) => {
						try {
							validate("cases", raw);
							if (typeof raw.agentId === "string" && !agentIds.has(raw.agentId))
								throw Error("绑定的执行 Agent 在当前目录中不存在");
							if (
								typeof raw.judgeAgentId === "string" &&
								!judgeIds.has(raw.judgeAgentId)
							)
								throw Error("绑定的裁判 Agent 在当前目录中不存在");
							const value = (
								module ? { ...raw, module: module.trim() } : raw
							) as CaseConfig;
							const id = key(value);
							if (existing.has(id))
								return { index, name: value.name, status: "duplicate" };
							existing.add(id);
							entries.push({ id: randomUUID(), revision: 1, value });
							return { index, name: value.name, status: "ready" };
						} catch (error) {
							return {
								index,
								status: "invalid",
								error: error instanceof Error ? error.message : String(error),
							};
						}
					},
				);
				if (commit === true) await repo.insertCases(entries);
				return Response.json({
					items,
					imported: commit === true ? entries.length : 0,
				});
			}
			if (route === "/batches" && request.method === "GET")
				return Response.json(batches.list());
			if (
				request.method === "POST" &&
				["/batches", "/batches/preflight"].includes(route)
			) {
				const data = await request.json();
				const id = data.id;
				if (route === "/batches") {
					if (typeof id !== "string" || !uuid.test(id))
						throw Error("缺少有效的批次提交编号");
					if (batches.has(id)) return Response.json({ id }, { status: 202 });
				}
				const prepared = await prepareBatch(data);
				const token = createHash("sha256")
					.update(
						JSON.stringify([
							prepared.configuration,
							prepared.cases.map(({ snapshot }) => [
								snapshot.caseId,
								snapshot.caseRevision,
								snapshot.agentId,
								snapshot.agentRevision,
								snapshot.judgeAgent?.id,
								snapshot.judgeAgent?.revision,
								snapshot.task.image,
							]),
						]),
					)
					.digest("hex");
				if (route === "/batches/preflight")
					return Response.json({ checks: prepared.checks, token });
				if (!prepared.checks.every((check) => !check.error))
					return Response.json(
						{
							error: "批次预检未通过，请重新检查案例配置和镜像",
							checks: prepared.checks,
						},
						{ status: 409 },
					);
				if (data.token !== token)
					return Response.json(
						{ error: "配置或镜像已改变，请重新预检", checks: prepared.checks },
						{ status: 409 },
					);
				if (closing)
					return Response.json({ error: "评测服务正在关闭" }, { status: 503 });
				batches.create(
					{
						id,
						...prepared.configuration,
						createdAt: new Date().toISOString(),
					},
					prepared.cases,
				);
				kick();
				return Response.json({ id }, { status: 202 });
			}
			const batchMatch =
				/^\/batches\/([a-f0-9-]{36})(?:\/(retry|cancel|export))?$/.exec(route);
			if (batchMatch) {
				const [, id, action] = batchMatch;
				const batch = batches.detail(id);
				if (!batch) return new Response(null, { status: 404 });
				if (request.method === "GET") {
					if (action === "export")
						return Response.json(batch, {
							headers: {
								"Content-Disposition":
									'attachment; filename="docker-batch-' + id + '.json"',
							},
						});
					if (!action) return Response.json(batch);
				}
				if (request.method === "POST" && action === "cancel") {
					for (const item of batch.items) cancel(item.id);
					return Response.json({ id });
				}
				if (request.method === "POST" && action === "retry") {
					const { itemId } = await request.json();
					const items = batch.items.filter(
						(item) =>
							(!itemId || item.itemId === itemId || item.id === itemId) &&
							["failed", "error", "interrupted", "inconclusive"].includes(
								item.status,
							),
					);
					const attempts = sql.transaction(() =>
						items.map((item) => retry(runRow.get(item.id)!)),
					)();
					kick();
					return Response.json({ attempts }, { status: 202 });
				}
			}
			const entry = /^\/(cases|agents|judges)\/([a-f0-9-]{36})$/.exec(route);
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
					recent: sql
						.query(`SELECT caseId,status FROM (
						SELECT json_extract(snapshot,'$.caseId') AS caseId,status,
						row_number() OVER (PARTITION BY json_extract(snapshot,'$.caseId') ORDER BY rowid DESC) AS position
						FROM runs
					) WHERE position=1`)
						.all(),
					agents: await repo.list("agents"),
					judges: await repo.list("judges"),
					probes: sql.query("SELECT * FROM agent_probes").all(),
					runs: url.searchParams.has("catalog") ? [] : rows(),
					storage: mode,
				});
			if (
				request.method === "POST" &&
				["/cases", "/agents", "/judges"].includes(route)
			) {
				const kind = route.slice(1) as Kind;
				const { id, revision, value } = await request.json();
				validate(kind, value);
				if (
					kind === "cases" &&
					value.agentId &&
					!(await repo.get("agents", value.agentId))
				)
					throw Error("执行 Agent 配置已不存在，请重新选择");
				if (
					kind === "cases" &&
					value.judgeAgentId &&
					!(await repo.get("judges", value.judgeAgentId))
				)
					throw Error("裁判 Agent 配置已不存在，请重新选择");
				if (id && (!Number.isSafeInteger(revision) || revision < 1))
					throw Error("无效修订号");
				if (kind === "judges") {
					delete value.endpoint;
					delete value.apiKeyEnv;
					delete value.threshold;
					value.adapter ??= "opencode";
				}
				return Response.json(
					await repo.save(kind, id ?? randomUUID(), id ? revision : 0, value),
				);
			}
			if (request.method === "POST" && route === "/runs") {
				const { caseId, agentId, policy } = await request.json();
				const c = await repo.get("cases", caseId);
				if (!c) throw Error("请选择已有案例");
				const config = c.value as CaseConfig;
				const selectedAgentId = agentId ?? config.agentId;
				const a =
					typeof selectedAgentId === "string" && uuid.test(selectedAgentId)
						? await repo.get("agents", selectedAgentId)
						: null;
				if (!a || !selectedAgentId)
					throw Error("请选择已有 Agent 或绑定案例的默认 Agent");
				const judge = await resolveJudgeAgent(config, policy);
				const task = taskForCase(
					config,
					a.value as AgentConfig,
					judge?.value as JudgeAgentConfig | undefined,
					policy,
				);
				const id = randomUUID();
				batches.insertRun.run(
					id,
					c.value.name,
					a.value.name,
					new Date().toISOString(),
					JSON.stringify({
						caseId,
						agentId: selectedAgentId,
						caseRevision: c.revision,
						agentRevision: a.revision,
						judgeAgent: judge && judgeIdentity(judge),
						task,
					}),
					null,
					null,
					null,
					null,
				);
				kick();
				return Response.json({ id }, { status: 202 });
			}
			const match = /^\/runs\/([a-f0-9-]{36})(?:\/(patch|cancel|retry))?$/.exec(
				route,
			);
			if (match) {
				const [, id, action] = match;
				const row = runRow.get(id);
				if (!row) return new Response(null, { status: 404 });
				if (action === "retry" && request.method === "POST") {
					if (row.batchId)
						return Response.json(
							{ error: "请从批次详情重试执行项" },
							{ status: 409 },
						);
					const next = retry(row);
					kick();
					return Response.json({ id: next }, { status: 202 });
				}
				if (action === "cancel" && request.method === "POST") {
					cancel(id);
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
			for (const active of [...running.values(), ...probes.values()])
				active.controller.abort();
			await Promise.allSettled(
				[...running.values(), ...probes.values()].map(({ job }) => job),
			);
			await repo.close();
			sql.close();
			release();
		},
	};
}
