import {
	decide,
	judgePatch,
	parseJudgeAssessment,
	patchJudgePrompt,
	type DecisionPolicy,
	type JudgeConfig,
} from "./patch-judge.js";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { checkLocalImage } from "./local-image.js";

export type DockerAgent = {
	install: string;
	model: string;
	env?: string[];
	adapter?: "opencode" | "command";
	runScript?: string;
	versionScript?: string;
};

export interface DockerTask {
	image: string;
	repoPath: string;
	execPath?: string;
	issue: string;
	reference?: string;
	judge?: JudgeConfig | { agent: DockerAgent; threshold: number };
	policy?: DecisionPolicy;
	failToPass: string;
	passToPass: string;
	agent: DockerAgent;
	includePaths?: string[];
	excludePaths?: string[];
	timeoutMs?: number;
}

export type StageEvent = {
	stage: string;
	status: "started" | "completed" | "error" | "activity";
	at: string;
	durationMs?: number;
	detail?: string;
};

async function docker(
	args: string[],
	input: Buffer | string = "",
	timeout = 30000,
	signal?: AbortSignal,
	observe?: (chunk: Buffer) => void,
) {
	const child = spawn("docker", args, {
		windowsHide: true,
		signal,
		timeout,
		killSignal: "SIGKILL",
	});
	const stdout: Buffer[] = [],
		stderr: Buffer[] = [];
	let bytes = 0;
	for (const [stream, chunks] of [
		[child.stdout, stdout],
		[child.stderr, stderr],
	] as const) {
		stream.on("data", (chunk: Buffer) => {
			bytes += chunk.length;
			if (bytes <= 32 * 1024 * 1024) {
				chunks.push(chunk);
				if (stream === child.stdout) observe?.(chunk);
			} else child.kill("SIGKILL");
		});
	}
	child.stdin.on("error", () => {});
	child.stdin.end(input);
	const code = await new Promise<number | null>((resolve, reject) => {
		child.once("error", reject);
		child.once("close", resolve);
	});
	if (bytes > 32 * 1024 * 1024)
		throw Error("Docker command output exceeded 32 MiB");
	if (code === null) throw Error("Docker command interrupted or timed out");
	return {
		code,
		stdout: Buffer.concat(stdout),
		stderr: Buffer.concat(stderr).toString("utf8"),
	};
}

function success(
	result: Awaited<ReturnType<typeof docker>>,
	operation: string,
) {
	if (result.code !== 0)
		throw Error(operation + " exited with code " + result.code);
	return result.stdout;
}

function openCodeResult(output: Buffer) {
	let reply = "";
	let steps = 0;
	const usage: Record<
		"total" | "input" | "output" | "cacheRead" | "cacheWrite",
		number | null
	> = {
		total: 0,
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
	};
	for (const line of output.toString("utf8").split("\n").filter(Boolean)) {
		const event = JSON.parse(line);
		if (event.type === "error") throw Error("OpenCode reported an error");
		if (event.type === "text" && typeof event.part?.text === "string")
			reply += event.part.text;
		if (event.type === "step_finish") {
			steps++;
			for (const key of [
				"total",
				"input",
				"output",
				"cacheRead",
				"cacheWrite",
			] as const) {
				const t = event.part?.tokens;
				const value =
					key === "cacheRead"
						? t?.cache?.read
						: key === "cacheWrite"
							? t?.cache?.write
							: t?.[key];
				if (!Number.isSafeInteger(value) || value < 0) usage[key] = null;
				else if (usage[key] !== null) usage[key] += value;
			}
		}
	}
	if (!steps) throw Error("OpenCode did not report a completed step");
	return { reply, steps, tokens: usage.total, usage };
}

function agentRuntime(agent: DockerAgent, role: string) {
	const adapter = agent.adapter ?? "opencode";
	if (
		!["opencode", "command"].includes(adapter) ||
		(adapter === "command" &&
			(!agent.runScript?.trim() || !agent.versionScript?.trim()))
	)
		throw Error("Invalid " + role + " adapter configuration");
	if (!agent.install?.trim() || !agent.model?.trim())
		throw Error("Missing " + role + " configuration");
	const env = (agent.env ?? []).flatMap((key) => {
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || !process.env[key])
			throw Error(role + " environment variable is missing or invalid");
		return ["-e", key];
	});
	return { agent, adapter, env };
}

export function validateDockerTask(task: DockerTask) {
	const repo = path.posix.normalize(task.repoPath);
	const cwd = task.execPath ?? "/";
	if (
		!path.posix.isAbsolute(repo) ||
		(repo === "/" && !task.includePaths?.length) ||
		!path.posix.isAbsolute(cwd)
	)
		throw Error("Set an absolute execPath and a dedicated absolute repoPath");
	const paths = [...(task.includePaths ?? []), ...(task.excludePaths ?? [])];
	for (const entry of paths) {
		if (
			!entry ||
			entry.startsWith("/") ||
			entry.includes("\\") ||
			entry
				.split("/")
				.some(
					(part) => !part || part === "." || part === ".." || part === ".git",
				)
		)
			throw Error("Invalid repository-relative source path");
	}
	const scope = [
		...(task.includePaths?.length
			? task.includePaths.map((p) => ":(top,literal)" + p)
			: ["."]),
		...(task.excludePaths ?? []).map((p) => ":(top,exclude,literal)" + p),
	];
	const timeout = task.timeoutMs ?? 300000;
	if (!Number.isSafeInteger(timeout) || timeout <= 0 || timeout > 2147483647)
		throw Error("Invalid timeoutMs");
	for (const value of [task.issue, task.failToPass, task.passToPass])
		if (typeof value !== "string" || !value.trim())
			throw Error("Missing task configuration");
	const execution = agentRuntime(task.agent, "Execution Agent");
	const judgeRuntime =
		task.judge && "agent" in task.judge
			? agentRuntime(task.judge.agent, "Judge Agent")
			: undefined;

	const policy = task.policy ?? "scripts";
	if (!["scripts", "llm", "all", "any"].includes(policy))
		throw Error("Unknown decision policy");
	if (policy !== "scripts" && !task.judge)
		throw Error("This policy requires a judge");
	if (
		task.judge &&
		(!task.reference?.trim() ||
			(!("agent" in task.judge) && !task.judge.model?.trim()) ||
			!Number.isFinite(task.judge.threshold) ||
			task.judge.threshold < 0 ||
			task.judge.threshold > 100)
	)
		throw Error("Invalid judge configuration or missing reference");
	return { repo, cwd, scope, execution, judgeRuntime, timeout, policy };
}

export async function runDockerTask(
	task: DockerTask,
	onStage: (event: StageEvent) => void,
	signal?: AbortSignal,
	onPatch?: (patch: Buffer) => Promise<void>,
	runId?: string,
) {
	const result = await executeDockerTask(task, onStage, signal, onPatch, runId);
	if (result.patch === undefined)
		throw Error("Docker task did not produce a report");
	return result;
}

export async function probeDockerAgent(
	image: string,
	agent: DockerTask["agent"],
	signal: AbortSignal,
) {
	const result = await executeDockerTask(
		{
			image,
			agent,
			repoPath: "/repo",
			execPath: "/",
			issue: "Agent probe",
			failToPass: "exit 1",
			passToPass: "exit 0",
			timeoutMs: 120000,
		},
		() => {},
		signal,
		undefined,
		undefined,
		true,
	);
	return { version: result.version, probe: result.probe };
}

async function executeDockerTask(
	task: DockerTask,
	onStage: (event: StageEvent) => void,
	signal?: AbortSignal,
	onPatch?: (patch: Buffer) => Promise<void>,
	runId?: string,
	probeOnly = false,
) {
	let currentStage = "";
	async function stage<T>(
		name: string,
		work: () => Promise<T>,
		describe?: (result: T) => string,
	) {
		const started = Date.now();
		const parent = currentStage;
		currentStage = name;
		onStage({ stage: name, status: "started", at: new Date().toISOString() });
		const waiting = setInterval(() => {
			if (currentStage === name)
				onStage({
					stage: name,
					status: "activity",
					at: new Date().toISOString(),
					durationMs: Date.now() - started,
					detail: "等待当前阶段完成",
				});
		}, 30000);
		try {
			const result = await work();
			onStage({
				stage: name,
				status: "completed",
				detail: describe?.(result),
				at: new Date().toISOString(),
				durationMs: Date.now() - started,
			});
			return result;
		} catch (error) {
			onStage({
				stage: name,
				status: "error",
				detail: error instanceof Error ? error.message : String(error),
				at: new Date().toISOString(),
				durationMs: Date.now() - started,
			});
			throw error;
		} finally {
			clearInterval(waiting);
			currentStage = parent;
		}
	}
	const { repo, cwd, scope, execution, judgeRuntime, timeout, policy } =
		validateDockerTask(task);
	const imageId = await stage(
		"image.check",
		async () => {
			const check = await checkLocalImage(task.image);
			if (check.status !== "ready")
				throw Error(check.status + ": " + check.message);
			return check.imageId;
		},
		(id) => id,
	);
	async function inContainer<T>(
		work: (id: string) => Promise<T>,
		solve = false,
	) {
		signal?.throwIfAborted();
		const name = "agent-eval-" + randomUUID();
		success(
			await docker([
				"create",
				"--pull=never",
				...(runId ? ["--label", "agent-eval.run=" + runId] : []),
				"--name",
				name,
				"--entrypoint",
				"sleep",
				imageId,
				"infinity",
			]),
			"container create",
		);
		try {
			const start = async () =>
				success(
					await docker(["start", name], "", 30000, signal),
					"container start",
				);
			if (solve) await stage("container.start", start, () => name);
			else await start();
			return await work(name);
		} finally {
			await stage(
				solve ? "solution.cleanup" : "container.cleanup",
				async () => {
					success(await docker(["rm", "-fv", name]), "container cleanup");
				},
			);
		}
	}
	const checks = [
		["fail_to_pass", task.failToPass],
		["pass_to_pass", task.passToPass],
	] as const;
	const metadata = "/tmp/agent-eval-index-" + randomUUID();
	function exec(
		id: string,
		dir: string,
		args: string[],
		input: Buffer | string = "",
		environment: string[] = [],
		observe?: (chunk: Buffer) => void,
	) {
		return docker(
			["exec", "-i", "-w", dir, ...environment, id, ...args],
			input,
			timeout,
			signal,
			observe,
		);
	}
	async function git(id: string, args: string[], input: Buffer | string = "") {
		return success(
			await exec(
				id,
				repo,
				["git", "--git-dir=" + metadata, "--work-tree=" + repo, ...args],
				input,
			),
			"git " + args[0],
		);
	}
	async function tree(id: string) {
		await git(id, ["add", "-f", "-A", "--", ...scope]);
		return (await git(id, ["write-tree"])).toString().trim();
	}
	async function baseline(id: string) {
		success(
			await exec(id, repo, ["git", "init", "--bare", "--template=", metadata]),
			"initialize baseline",
		);
		return tree(id);
	}
	async function test(id: string, script: string) {
		// The wrapper exits successfully only when it observed the script's
		// exit status. A docker exec failure can itself use exit code 1.
		const marker = "agent-eval-exit-" + randomUUID() + "=";
		const r = await exec(
			id,
			repo,
			["sh", "-c", 'sh -s; printf "\\n%s%d\\n" "$1" "$?" >&2', "eval", marker],
			script,
		);
		success(r, "test runner");
		const separator = r.stderr.lastIndexOf("\n" + marker);
		if (separator < 0) throw Error("Test exit status missing");
		const code = r.stderr.slice(separator + marker.length + 1).trim();
		if (!/^\d+$/.test(code)) throw Error("Invalid test exit status");
		return {
			exitCode: Number(code),
			stdout: r.stdout.toString(),
			stderr: r.stderr.slice(0, separator),
		};
	}
	async function installAgent(
		id: string,
		{ agent, adapter, env }: ReturnType<typeof agentRuntime>,
		phase: string,
	) {
		const version = await stage(
			phase,
			async () => {
				success(await exec(id, cwd, ["sh", "-s"], agent.install), "install");
				return success(
					await exec(
						id,
						cwd,
						adapter === "command"
							? ["sh", "-c", agent.versionScript!]
							: ["opencode", "--version"],
					),
					"Agent version",
				)
					.toString()
					.trim();
			},
			(v) => v,
		);
		const runAgent = async (prompt: string, phase: string, stdin = false) => {
			let pending = "",
				steps = 0;
			function observe(chunk: Buffer) {
				pending += chunk.toString("utf8");
				const lines = pending.split("\n");
				pending = lines.pop()!;
				for (const line of lines) {
					let event;
					try {
						event = JSON.parse(line);
					} catch {
						continue;
					}
					if (event.type === "step_finish")
						onStage({
							stage: phase,
							status: "activity",
							at: new Date().toISOString(),
							detail: "模型轮次 " + ++steps + " 已完成",
						});
				}
			}
			if (adapter === "command") {
				const raw = success(
					await exec(
						id,
						cwd,
						["sh", "-c", agent.runScript!, "agent", agent.model],
						prompt,
						env,
					),
					"Agent command",
				);
				const value = JSON.parse(raw.toString());
				if (typeof value?.reply !== "string")
					throw Error("Agent command must return JSON with a reply string");
				const count = (n: unknown) =>
					typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null;
				const usage = {
					total: count(value.usage?.total),
					input: count(value.usage?.input),
					output: count(value.usage?.output),
				};
				return {
					reply: value.reply,
					steps: count(value.steps),
					usage,
					tokens: usage.total,
				};
			}
			return openCodeResult(
				success(
					await exec(
						id,
						cwd,
						[
							"opencode",
							"run",
							"--format",
							"json",
							"--model",
							agent.model,
							"--",
							...(stdin ? [] : [prompt]),
						],
						stdin ? prompt : "",
						env,
						observe,
					),
					"opencode",
				),
			);
		};
		return { version, runAgent };
	}
	async function setupExecutionAgent(id: string, base?: string) {
		const { version, runAgent } = await installAgent(
			id,
			execution,
			"agent.install",
		);
		const probe = await stage("agent.probe", async () => {
			const response = await runAgent("你好", "agent.probe");
			if (!response.reply.trim()) throw Error("Empty Agent probe reply");
			if (base !== undefined && (await tree(id)) !== base)
				throw Error("Agent setup changed the source baseline");
			return { steps: response.steps, usage: response.usage };
		});
		return { version, probe, runAgent };
	}
	if (probeOnly) {
		const { version, probe } = await inContainer(
			(id) => setupExecutionAgent(id),
			true,
		);
		return { version, probe, patch: undefined };
	}
	const baselineTests = [];
	for (const [name, script] of checks) {
		baselineTests.push(
			await stage(
				"baseline." + name,
				() =>
					inContainer(async (id) => {
						const r = await test(id, script);
						if (r.exitCode !== (name === "fail_to_pass" ? 1 : 0))
							throw Error(
								"invalid_case_baseline: " + name + " (exit " + r.exitCode + ")",
							);
						return { name, ...r };
					}),
				(t) => "退出码 " + t.exitCode,
			),
		);
	}
	const solution = await stage("container.solve", () =>
		inContainer(async (id) => {
			const base = await stage(
				"workspace.baseline",
				() => baseline(id),
				(sha) => sha,
			);
			const { version, probe, runAgent } = await setupExecutionAgent(id, base);
			const start = Date.now();
			const result = await stage("agent.task", () =>
				runAgent("Repository: " + repo + "\n\n" + task.issue, "agent.task"),
			);
			const durationMs = Date.now() - start;
			return stage(
				"patch.collect",
				async () => {
					const final = await tree(id);
					const patch = await git(id, [
						"diff",
						"--binary",
						"--full-index",
						"--no-ext-diff",
						"--no-textconv",
						base,
						final,
						"--",
					]);
					const changed = await git(id, [
						"diff",
						"--name-only",
						"-z",
						base,
						final,
					]);
					return {
						base,
						final,
						patch,
						files: changed.toString().split("\0").filter(Boolean),
						version,
						probe,
						result,
						durationMs,
					};
				},
				(value) =>
					value.files.length + " 个文件，" + value.patch.length + " 字节",
			);
		}, true),
	);
	await onPatch?.(solution.patch);
	const tests = [];
	for (const [name, script] of checks) {
		tests.push(
			await stage(
				"grade." + name,
				() =>
					inContainer(async (id) => {
						if ((await baseline(id)) !== solution.base)
							throw Error("Base tree mismatch");
						if (solution.patch.length)
							await git(
								id,
								["apply", "--index", "--binary", "-"],
								solution.patch,
							);
						if ((await tree(id)) !== solution.final)
							throw Error("Replayed tree mismatch");
						return { name, ...(await test(id, script)) };
					}),
				(t) =>
					(t.exitCode > 1 ? "测试设施异常，退出码 " : "退出码 ") + t.exitCode,
			),
		);
	}
	const scriptPassed = tests.some((t) => t.exitCode === 1)
		? false
		: tests.every((t) => t.exitCode === 0)
			? true
			: null;
	let judge;
	if (task.judge) {
		const config = task.judge;
		try {
			judge = await stage("grade.llm", () => {
				if (!("agent" in config))
					return judgePatch(config, task.reference!, solution.patch, signal);
				return inContainer(async (id) => {
					const { version, runAgent } = await installAgent(
						id,
						judgeRuntime!,
						"grade.llm.install",
					);
					const result = await stage("grade.llm.evaluate", () =>
						runAgent(
							patchJudgePrompt(task.reference!, solution.patch),
							"grade.llm.evaluate",
							true,
						),
					);
					return {
						...parseJudgeAssessment(
							result.reply,
							config.agent.model,
							config.threshold,
						),
						version,
						usage: result.usage,
					};
				});
			});
		} catch (error) {
			signal?.throwIfAborted();
			judge = {
				passed: null,
				error: error instanceof Error ? error.message : "Judge failed",
			};
		}
	}
	const passed = decide(policy, scriptPassed, judge?.passed ?? null);
	return {
		imageId,
		...solution,
		baselineTests,
		tests,
		scriptPassed,
		judge,
		policy,
		status: passed === null ? "inconclusive" : passed ? "passed" : "failed",
	};
}
