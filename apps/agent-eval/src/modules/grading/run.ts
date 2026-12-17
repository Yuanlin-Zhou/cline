import {toolReport} from "../tool-effectiveness/report.js";
import { calculateContext } from "../context-evaluation/service.js";
import { readSessionInput as readContextSession } from "./session-input.js";
import { TerminalTrace, errorFields } from "../execution/terminal-trace.js";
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

type IsolatedInput = {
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
};

async function executeIsolated(
	input: IsolatedInput,
	trace: TerminalTrace,
): Promise<EvalCaseResult> {
	trace.next("preflight");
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
	const scanProgress = (stage: "baseline" | "artifacts") => (files: number) => {
		trace.next("workspace." + stage);
		trace.progress("files:" + files);
		input.onUpdate?.({
			activity: {
				type: "workspace.scan",
				stage,
				files,
				at: new Date().toISOString(),
			},
		});
	};
	trace.next("workspace.prepare");
	const workspaceInfo = await prepareExecutionWorkspace(
		directory,
		source,
		workspaceConfig,
		fullTask
			? {
					archive: { directory, output: "baseline", evidence, secrets },
					onProgress: scanProgress("baseline"),
					onBaselineStart: () => trace.next("workspace.baseline"),
					onCopyStart: () => {
						trace.next("workspace.copy");
						input.onUpdate?.({
							activity: {
								type: "workspace.scan",
								stage: "copy",
								at: new Date().toISOString(),
							},
						});
					},
				}
			: {},
	);
	const workspace = workspaceInfo.path;
	trace.next("workspace.prepared");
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
	trace.next("worker.spawn");
	const child = spawn(process.execPath, [worker, suitePath, "--managed"], {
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
	trace.bind({ workerPid: child.pid });
	trace.next("worker.starting");
	const exited = new Promise<void>((resolve, reject) => {
		child.on("close", () => resolve());
		child.on("error", reject);
	});
	let killTimer: ReturnType<typeof setTimeout> | undefined;
	let killing: Promise<void> | undefined;
	let failure = "";
	const kill = () => {
		if (child.pid)
			killing ??= killTree(child.pid).catch((error) => {
				trace.note("cleanup_error", errorFields(error));
				failure ||= String(error);
				evidence.issues.push(String(error));
				evidence.complete = false;
				child.kill("SIGKILL");
				child.stdout.destroy();
				child.stderr.destroy();
			});
	};
	const cancel = () => {
		trace.note("cancel_requested");
		try {
			child.stdin.write("cancel\n");
		} catch {}
		killTimer = setTimeout(kill, 3000);
	};
	child.stdin.on("error", () => {});
	signal?.addEventListener("abort", cancel, { once: true });
	if (signal?.aborted) cancel();
	let result: EvalCaseResult | undefined;
	let stderr = "";
	let text = "";
	let timedOut = false;
	let runtimeRecord: EvalCaseResult["runtime"];
	let diagnostics = "";
	let diagnosticComplete = true;
	let diagnosticSeq = 0;
	let diagnosticBytes = 0;
	const recordDiagnostic = (
		event: Record<string, unknown>,
		reservedStage = false,
	) => {
		const entry = `${JSON.stringify({
			seq: ++diagnosticSeq,
			timestamp: new Date().toISOString(),
			...event,
		})}\n`;
		const limit = 4 * 1024 * 1024 - (reservedStage ? 0 : 1024);
		if (diagnosticBytes + Buffer.byteLength(entry) <= limit) {
			diagnosticBytes += Buffer.byteLength(entry);
			diagnostics += entry;
			persisted = persisted.then(() =>
				appendFile(path.join(directory, "evidence/diagnostics.jsonl"), entry),
			);
		} else diagnosticComplete = false;
	};
	child.once("exit", (code, signal) => {
		trace.next("worker.exit", { code, signal });
		recordDiagnostic(
			{ type: "worker_stage", stage: "worker_exited", code, signal },
			true,
		);
	});
	const timeout = setTimeout(
		() => {
			trace.note("outer_timeout");
			timedOut = true;
			failure = "执行超时（包含启动与清理）";
			// A descendant may still own a pipe after the worker has exited.
			if (child.exitCode === null && child.signalCode === null) kill();
			child.stdout.destroy();
			child.stderr.destroy();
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
					trace.note("protocol_error", { reason: "worker_message_limit" });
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
						trace.bind({ sessionId });
						trace.next("session.created");
						emit("session.started");
						input.onUpdate?.({
							sessionId,
							activity: { type: "session", at: new Date().toISOString() },
						});
					}
					if (event.type === "activity") {
						trace.progress(event.activity.type);
						if (event.activity.type === "done") trace.next("agent.done");
						input.onUpdate?.({ activity: event.activity });
					}
					if (event.type === "text") {
						text = (text + String(event.text)).slice(-2000000);
						input.onText?.(String(event.text));
					}
					if (event.type === "result" || event.type === "error") {
						trace.next("worker." + event.type + "_received", {
							status: event.result?.status,
							finishReason: event.result?.finishReason,
							...(event.error || event.result?.error
								? errorFields(event.error || event.result.error)
								: {}),
						});
						if (event.type === "result") result = event.result;
						else failure ||= event.error;
						recordDiagnostic(
							{ type: "worker_stage", stage: event.type + "_received" },
							true,
						);
						trace.next("worker.cleanup");
						// The SDK is disposed and the complete terminal frame is in
						// memory. Reap the managed worker and its process tree before
						// snapshotting, even if repository code kept a handle alive.
						kill();
					}
					if (event.type === "diagnostic") {
						event.event = redactValue(event.event, secrets);
						if (
							event.event?.type === "worker_stage" &&
							[
								"sdk_initializing",
								"sdk_ready",
								"sdk_start",
								"sdk_returned",
								"sdk_disposing",
								"sdk_disposed",
								"sdk_timeout",
								"function_call",
							].includes(event.event.stage)
						)
							trace.next(event.event.stage);
						if (event.event?.type === "execution_config")
							runtimeRecord = event.event.config;
						recordDiagnostic(event.event, event.event?.type === "worker_stage");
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
		trace.next("worker.closed");
		recordDiagnostic({ type: "worker_stage", stage: "worker_closed" }, true);
	} catch (error) {
		trace.note("worker_io_error", errorFields(error));
		failure ||= String(error);
		if (child.exitCode === null && child.signalCode === null) kill();
		child.stdout.destroy();
		child.stderr.destroy();
		await killing;
		await exited.catch(() => {});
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
	trace.next("evidence.persist", {
		status: result.execution.status,
		...(result.error ? errorFields(result.error) : {}),
	});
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
	if (fullTask) trace.next("workspace.artifacts");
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
	if (fullTask) trace.next("review.collect");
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
	trace.next("validation.freeze");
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
			onRule: (index, kind, result) =>
				result
					? trace.note("rule_finished", {
							index,
							kind,
							status: result.status,
							...(result.status === "error" ? errorFields(result.message) : {}),
						})
					: trace.next("grading.rule", { index, kind }),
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
		trace.next("judge", { index: scores.length + 1 });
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
		trace.note("judge_finished", {
			status: score.status,
			errorType: score.errorType,
		});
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
	if (definition.contextEvaluation) {
  try {
   const session = await readContextSession(directory, result.sessionId);
   if (session.status !== "ready") throw Error(session.notice);
   result.contextEvaluation = await calculateContext({config: {...definition.contextEvaluation,
    workspaceRoot: workspaceInfo.path}, messages: session.messages, issues: session.issues}, input.signal);
   result.contextEvaluation.config = definition.contextEvaluation;
  } catch(error) { result.contextEvaluation = {status:"error",issues:[String(error)]}; }
 }
 try { result.toolEffectiveness = await toolReport(directory,result.sessionId,workspaceInfo.path); } catch(error) {result.toolEffectiveness = {status:"unavailable",issues:[String(error)],calls:0,turns:0,groups:[]};}
 trace.next("result.save", { status: result.status });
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
	input: IsolatedInput,
): Promise<EvalCaseResult> {
	const trace = new TerminalTrace({
		runId: input.runId ?? path.basename(path.dirname(input.directory)),
		itemId: input.itemId ?? path.basename(input.directory),
		caseId: input.definition.id,
		round: input.round,
	});
	let release: (() => void) | undefined;
	try {
		const config = input.definition.workspace ?? input.defaults.workspace;
		if (
			input.definition.replayMode === "full-task" &&
			config?.mode === "direct"
		) {
			trace.next("workspace.lock");
			const root = await directWorkspace(
				input.definition.cwd ?? input.defaults.cwd,
				input.directory,
			);
			release = await workspaceLease(root, input.signal);
		}
		const result = await executeIsolated(input, trace);
		trace.finish(
			result.execution?.status === "cancelled" ? "cancelled" : result.status,
			result.error,
		);
		return result;
	} catch (error) {
		trace.finish(input.signal?.aborted ? "cancelled" : "error", error);
		throw error;
	} finally {
		release?.();
	}
}
