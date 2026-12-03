import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	appendFile,
	mkdir,
	readFile,
	realpath,
	writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExecutionUpdate } from "../../contracts/activity.js";
import type {
	EvalCase,
	EvalCaseResult,
	EvalDefaults,
} from "../../contracts/evaluation.js";
import { loadCliVerifierSnapshots } from "../../infrastructure/verifier-source.js";
import {
	applyJudgesOutcome,
	judgeBindings,
} from "../../modules/judging/bindings.js";
import {
	manifest,
	redact,
	redactValue,
	saveEvidence,
	sha256,
	snapshot,
} from "../evidence/evidence.js";
import { resolveFullTaskRuntime } from "../execution/full-task-runtime.js";
import { preflightFunctionCall } from "../execution/function-call.js";
import {
	directWorkspace,
	prepareExecutionWorkspace,
} from "../execution/workspace.js";
import { workspaceLease } from "../execution/workspace-lease.js";
import {
	judgeSecrets,
	preflightJudge,
	scoreWithJudge,
} from "../judging/engine.js";
import { judgePromptVersion } from "../judging/input.js";
import {
	collectReviewTests,
	freezeReviewTests,
} from "../judging/review-tests.js";
import { gradeCase, preflight } from "./engine.js";
import { killTree } from "./process.js";
import type { EvidenceEvent } from "./types.js";
import type { UploadedVerifier } from "./uploaded-verifiers.js";
import { freezeValidationInput } from "./validation-context.js";
import { materializeVerifiers, resolveVerifiers } from "./verifiers.js";

async function executeIsolated(input: {
	definition: EvalCase;
	defaults: EvalDefaults;
	directory: string;
	verifierSnapshots?: UploadedVerifier[];
	itemId?: string;
	runId?: string;
	round?: number;
	signal?: AbortSignal;
	onText?: (text: string) => void;
	onWorkspace?: (workspace: string) => void;
	onPhase?: (phase: "executing" | "verifying" | "judging") => void;
	onUpdate?: (update: ExecutionUpdate) => void;
}): Promise<EvalCaseResult> {
	const { definition, defaults, directory, signal } = input;
	if (definition.replayMode === "full-task")
		definition.fullTaskRuntime = resolveFullTaskRuntime(definition, defaults);
	const started = Date.now();
	await mkdir(directory, { recursive: true });
	const snapshots =
		input.verifierSnapshots ??
		(await loadCliVerifierSnapshots(
			definition,
			path.resolve(directory, "../../.."),
		));
	const resolved = await resolveVerifiers(definition, undefined, snapshots);
	const verifiers = [
		...resolved.configured,
		...(await materializeVerifiers(resolved.uploaded, directory)),
	];
	preflight(definition, verifiers);
	preflightFunctionCall(definition, defaults);
	judgeBindings(definition).forEach((b) => {
		preflightJudge(b.config);
	});
	const sourceInput =
		definition.replayMode === "full-task"
			? (definition.cwd ?? defaults.cwd)
			: undefined;
	const source = sourceInput
		? await realpath(path.resolve(sourceInput))
		: undefined;
	if (
		source &&
		verifiers.some((v) =>
			v.files.some((file) => {
				const relative = path.relative(path.resolve(source), file);
				return (
					relative === "" ||
					(!relative.startsWith(`..${path.sep}`) &&
						relative !== ".." &&
						!path.isAbsolute(relative))
				);
			}),
		)
	)
		throw new Error(
			"正式验收脚本不能位于 Agent fixture 内，请将验证器移到独立目录",
		);
	const secrets = [
		...judgeBindings(definition)
			.filter((b) => b.config.enabled)
			.flatMap((b) => judgeSecrets(b.config)),
		defaults.apiKeyEnv ? (process.env[defaults.apiKeyEnv] ?? "") : "",
		...verifiers.flatMap((v) => v.env.map((k) => process.env[k] ?? "")),
	];
	if (
		definition.grading &&
		secrets.some(
			(secret) => secret && JSON.stringify(definition.grading).includes(secret),
		)
	)
		throw new Error("判分规则不得包含凭据值，请使用非敏感验收条件");
	if (definition.grading)
		await writeFile(
			path.join(directory, "case.json"),
			JSON.stringify(redactValue({ definition, defaults }, secrets), null, 2),
		);
	const evidence = manifest();
	const events: EvidenceEvent[] = [];
	let seq = 0;
	let sessionId = "";
	let persisted = Promise.resolve();
	await mkdir(path.join(directory, "evidence"), { recursive: true });
	const emit = (
		type: EvidenceEvent["type"],
		payload: EvidenceEvent["payload"] = {},
	) => {
		const event: EvidenceEvent = {
			schemaVersion: 1,
			eventId: randomUUID(),
			itemId: input.itemId ?? path.basename(directory),
			sessionId,
			seq: ++seq,
			timestamp: new Date().toISOString(),
			type,
			payload,
		};
		events.push(event);
		persisted = persisted.then(() =>
			appendFile(
				path.join(directory, "evidence/events.jsonl"),
				`${redact(JSON.stringify(event), secrets)}\n`,
			),
		);
	};
	const fullTask = definition.replayMode === "full-task";
	const workspaceConfig = fullTask
		? (definition.workspace ?? defaults.workspace)
		: undefined;
	const scanProgress = (stage: "baseline" | "artifacts") => (files: number) =>
		input.onUpdate?.({
			activity: {
				type: "workspace.scan",
				stage,
				files,
				at: new Date().toISOString(),
			},
		});
	const workspaceInfo = await prepareExecutionWorkspace(
		directory,
		source,
		workspaceConfig,
		fullTask
			? {
					archive: { directory, output: "baseline", evidence, secrets },
					onProgress: scanProgress("baseline"),
					onCopyStart: () =>
						input.onUpdate?.({
							activity: {
								type: "workspace.scan",
								stage: "copy",
								at: new Date().toISOString(),
							},
						}),
				}
			: {},
	);
	const workspace = workspaceInfo.path;
	const reviewTests =
		definition.replayMode === "full-task"
			? await freezeReviewTests(definition.reviewTests ?? [], secrets)
			: [];
	input.onWorkspace?.(workspace);
	input.onUpdate?.({ workspace });
	signal?.throwIfAborted();
	input.onPhase?.("executing");
	input.onUpdate?.({ phase: "executing" });
	// Only the parent owns grading. The worker receives the ordinary execution input.
	const suite = {
		version: 1,
		defaults: { ...defaults, cwd: workspace },
		cases: [
			{
				...definition,
				reviewTests: undefined,
				llmJudge: undefined,
				llmJudges: undefined,
				grading: undefined,
				assertions: definition.grading ? undefined : definition.assertions,
				cwd: workspace,
			},
		],
	};
	const suitePath = path.join(directory, "suite.json");
	await writeFile(suitePath, JSON.stringify(suite));
	const worker = fileURLToPath(
		new URL(
			import.meta.url.endsWith(".ts")
				? "../../worker/entry.ts"
				: "../../worker/entry.js",
			import.meta.url,
		),
	);
	const child = spawn(process.execPath, [worker, suitePath], {
		cwd: workspace,
		windowsHide: true,
		detached: process.platform !== "win32",
		stdio: ["pipe", "pipe", "pipe"],
		env: {
			...process.env,
			CLINE_DATA_DIR: path.join(directory, "session"),
			CLINE_SESSION_DATA_DIR: path.join(directory, "session", "sessions"),
			CLINE_SANDBOX: "1",
			CLINE_SANDBOX_DATA_DIR: path.join(directory, "session"),
			CLINE_LOG_ENABLED: "0",
		},
	});
	const exited = new Promise<void>((resolve, reject) => {
		child.on("close", () => resolve());
		child.on("error", reject);
	});
	let killTimer: ReturnType<typeof setTimeout> | undefined;
	let killing: Promise<void> | undefined;
	const kill = () => {
		if (child.pid)
			killing ??= killTree(child.pid).catch((error) => {
				evidence.issues.push(String(error));
				evidence.complete = false;
				child.kill("SIGKILL");
			});
	};
	const cancel = () => {
		try {
			child.stdin.write("cancel\n");
		} catch {}
		killTimer = setTimeout(kill, 3000);
	};
	child.stdin.on("error", () => {});
	signal?.addEventListener("abort", cancel, { once: true });
	if (signal?.aborted) cancel();
	let result: EvalCaseResult | undefined;
	let failure = "";
	let stderr = "";
	let text = "";
	let timedOut = false;
	let runtimeRecord: EvalCaseResult["runtime"];
	let diagnostics = "";
	let diagnosticComplete = true;
	let diagnosticSeq = 0;
	let diagnosticBytes = 0;
	const timeout = setTimeout(
		() => {
			timedOut = true;
			failure = "执行超时（包含启动与清理）";
			kill();
		},
		(definition.timeoutMs ?? defaults.timeoutMs ?? 300000) + 30000,
	);
	try {
		const readOutput = async () => {
			let buffer = "";
			const decoder = new TextDecoder();
			for await (const bytes of child.stdout) {
				buffer += decoder.decode(bytes, { stream: true });
				if (buffer.length > 8 * 1024 * 1024) {
					failure = "worker 消息超过 8 MiB 限制";
					kill();
					break;
				}
				let index: number;
				while ((index = buffer.indexOf("\n")) >= 0) {
					const line = buffer.slice(0, index);
					buffer = buffer.slice(index + 1);
					let event: any;
					try {
						event = redactValue(JSON.parse(line), secrets);
					} catch {
						diagnosticComplete = false;
						continue;
					}
					if (event.type === "session") {
						sessionId = event.sessionId;
						emit("session.started");
						input.onUpdate?.({
							sessionId,
							activity: { type: "session", at: new Date().toISOString() },
						});
					}
					if (event.type === "activity")
						input.onUpdate?.({ activity: event.activity });
					if (event.type === "text") {
						text = (text + String(event.text)).slice(-2000000);
						input.onText?.(String(event.text));
					}
					if (event.type === "result") result = event.result;
					if (event.type === "error") failure = event.error;
					if (event.type === "diagnostic") {
						event.event = redactValue(event.event, secrets);
						if (event.event?.type === "execution_config")
							runtimeRecord = event.event.config;
						const entry = `${JSON.stringify({
							seq: ++diagnosticSeq,
							timestamp: new Date().toISOString(),
							...event.event,
						})}\n`;
						if (diagnosticBytes + Buffer.byteLength(entry) <= 4 * 1024 * 1024) {
							diagnosticBytes += Buffer.byteLength(entry);
							diagnostics += entry;
							persisted = persisted.then(() =>
								appendFile(
									path.join(directory, "evidence/diagnostics.jsonl"),
									entry,
								),
							);
						} else diagnosticComplete = false;
					}
				}
			}
			if (buffer.trim()) diagnosticComplete = false;
		};
		const readErrors = async () => {
			const decoder = new TextDecoder();
			for await (const bytes of child.stderr)
				stderr = (stderr + redact(decoder.decode(bytes), secrets)).slice(-8000);
		};
		await Promise.all([readOutput(), readErrors(), exited]);
		await killing;
	} catch (error) {
		failure = String(error);
		kill();
		await killing;
	} finally {
		clearTimeout(timeout);
		clearTimeout(killTimer);
		signal?.removeEventListener("abort", cancel);
	}
	if (!result || failure)
		result = {
			id: definition.id,
			sessionId,
			status: "error",
			text,
			durationMs: Date.now() - started,
			iterations: 0,
			usage: { inputTokens: 0, outputTokens: 0 },
			toolCalls: [],
			assertions: [],
			error: failure || stderr || `执行进程退出 (${child.exitCode})`,
		};
	if (!result.text && text) result.text = redact(text, secrets);
	if (definition.grading) result.assertions = [];
	result.runtime ??= runtimeRecord;
	result.workspaceInfo = workspaceInfo;
	result.execution = {
		status: signal?.aborted
			? "cancelled"
			: result.status === "error"
				? "error"
				: "completed",
		reason:
			timedOut || result.error?.includes("evaluation timed out")
				? "task_timeout"
				: result.error,
	};
	if (result.execution.status === "error")
		emit("execution.error", { error: result.error });
	emit("session.ended", { status: result.execution.status });
	await persisted;
	evidence.eventsComplete =
		result.execution.status === "completed" && diagnosticComplete;
	if (!diagnosticComplete) evidence.issues.push("诊断轨迹已截断或消息无效");
	await saveEvidence(
		directory,
		await readFile(path.join(directory, "evidence/events.jsonl")),
		"事件轨迹",
		evidence.refs,
	);
	if (result.runtime)
		await saveEvidence(
			directory,
			JSON.stringify(result.runtime),
			"生效执行配置 v1",
			evidence.refs,
		);
	if (diagnostics)
		await saveEvidence(
			directory,
			diagnostics,
			"SDK 诊断轨迹（不证明实际执行）",
			evidence.refs,
		);
	if (result.functionCallResponse)
		await saveEvidence(
			directory,
			JSON.stringify(result.functionCallResponse),
			"原始函数调用响应 v1",
			evidence.refs,
		);
	await saveEvidence(
		directory,
		JSON.stringify(result, null, 2),
		"执行结果",
		evidence.refs,
	);
	if (definition.replayMode === "full-task")
		await snapshot(
			workspace,
			directory,
			"artifacts",
			evidence,
			secrets,
			workspaceConfig?.evidenceExcludeDirs,
			scanProgress("artifacts"),
		);
	if (definition.replayMode === "full-task")
		evidence.reviewTestRefs = await collectReviewTests(
			reviewTests,
			directory,
			evidence,
			secrets,
			signal,
		);
	await saveEvidence(
		directory,
		JSON.stringify(evidence, null, 2),
		"文件清单",
		evidence.refs,
	);
	await freezeValidationInput({
		directory,
		definition,
		result,
		evidence,
		secrets,
		itemId: input.itemId,
		runId: input.runId,
		round: input.round,
	});
	input.onPhase?.("verifying");
	input.onUpdate?.({
		phase: "verifying",
		activity: { type: "phase", at: new Date().toISOString() },
	});
	if (definition.grading)
		result.grading = await gradeCase({
			definition,
			result,
			directory,
			evidence,
			events,
			verifiers,
			signal,
			secrets,
		});
	result.evidence = evidence;
	if (result.grading) result.status = result.grading.verdict;
	const baseStatus = result.status;
	const scores: import("../judging/bindings.js").BoundJudgeResult[] = [];
	for (const binding of judgeBindings(definition).filter(
		(b) => b.config.enabled,
	)) {
		const config = binding.config;
		let score: import("../judging/types.js").JudgeResult;
		input.onPhase?.("judging");
		input.onUpdate?.({
			phase: "judging",
			activity: {
				type: "phase",
				stage: "judging",
				at: new Date().toISOString(),
			},
		});
		if (result.execution.status !== "completed" || signal?.aborted) {
			const at = new Date().toISOString();
			score = {
				id: randomUUID(),
				status: signal?.aborted ? "cancelled" : "skipped",
				score: null,
				rationale:
					"执行未正常结束，未自动调用 Judge；可使用已有历史材料试评分。",
				evidence: [],
				targets: config.targets,
				model: config.model,
				affectsOutcome: config.affectsOutcome,
				passScore: config.passScore,
				configHash: sha256(JSON.stringify(config)),
				promptVersion: judgePromptVersion(config),
				...(config.criteria?.length ? { criteria: config.criteria } : {}),
				limitations: [],
				startedAt: at,
				endedAt: at,
				durationMs: 0,
				usage: {},
			};
		} else {
			score = await scoreWithJudge({
				config,
				directory,
				evidence,
				caseId: definition.id,
				sessionId: result.sessionId,
				signal,
			});
		}
		scores.push({
			...score,
			baseStatus,
			bindingId: binding.bindingId,
			name: binding.name,
			scorerId: binding.scorerId,
			sourceRevision: binding.sourceRevision,
		});
	}
	if (definition.llmJudges) result.llmJudges = scores;
	else if (scores.length) result.llmJudge = scores[0];
	applyJudgesOutcome(result, scores);
	await writeFile(
		path.join(directory, "execution.json"),
		JSON.stringify(result, null, 2),
	);
	await writeFile(
		path.join(directory, "evidence/manifest.json"),
		JSON.stringify(evidence, null, 2),
	);
	return result;
}

export async function runIsolated(
	input: Parameters<typeof executeIsolated>[0],
): Promise<EvalCaseResult> {
	const config = input.definition.workspace ?? input.defaults.workspace;
	if (
		input.definition.replayMode === "full-task" &&
		config?.mode === "direct"
	) {
		const root = await directWorkspace(
			input.definition.cwd ?? input.defaults.cwd,
			input.directory,
		);
		const release = await workspaceLease(root, input.signal);
		try {
			return await executeIsolated(input);
		} finally {
			release();
		}
	}
	return executeIsolated(input);
}
