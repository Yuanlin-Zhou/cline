import { TerminalTrace } from "./terminal-trace.js";
import { checkWindow, taskReplyBudget, tokenCount } from "./token-budget.js";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import {
	CORE_BUILD_VERSION,
	type CoreCompactionConfig,
	type CoreSessionConfig,
} from "@cline/core";
import type { ToolPolicy } from "@cline/sdk";
import type {
	CliOverrides,
	EvalCase,
	EvalCaseResult,
	EvalReport,
	EvalSuite,
	ToolMode,
} from "../../contracts/evaluation.js";
import { replayConfig } from "../../contracts/replay.js";
import { judgeBindings } from "../../modules/judging/bindings.js";
import { evaluateAssertions } from "../grading/assertions.js";
import { runIsolated } from "../grading/run.js";
import { gradingSummary } from "../grading/summary.js";
import { preflightJudge } from "../judging/engine.js";
import { judgeSummary } from "../judging/summary.js";
import { resolveFullTaskPrompt } from "./full-task-runtime.js";
import { preflightFunctionCall, runFunctionCall } from "./function-call.js";
import { prepareRequestHeaders } from "./request-headers.js";
import { createEvaluationRuntime, type EvaluationRuntime } from "./runtime.js";

const DEFAULT_SYSTEM_PROMPT = `You are Cline running inside an automated evaluation.
Follow the user's request and use only the tools made available to you. Return a clear final answer without asking for interactive input.`;

function resolveWorkspace(
	value: string | undefined,
	suiteDirectory: string,
): string {
	return path.resolve(suiteDirectory, value ?? ".");
}

function buildToolPolicies(mode: ToolMode): Record<string, ToolPolicy> {
	if (mode === "full") {
		return { "*": { enabled: true, autoApprove: true } };
	}
	if (mode === "none") {
		return { "*": { enabled: false, autoApprove: false } };
	}
	return {
		"*": { enabled: false, autoApprove: false },
		read_files: { enabled: true, autoApprove: true },
		search_codebase: { enabled: true, autoApprove: true },
	};
}

function resolveWorkspaceConfig(
	config: EvalCase["workspace"],
	directory: string,
) {
	return config?.mode === "copy" && config.copyRoot
		? { ...config, copyRoot: path.resolve(directory, config.copyRoot) }
		: config;
}

function resolveApiKey(apiKeyEnv: string | undefined): string | undefined {
	if (!apiKeyEnv) return undefined;
	const apiKey = process.env[apiKeyEnv];
	if (!apiKey) {
		throw new Error(`environment variable ${apiKeyEnv} is not set`);
	}
	return apiKey;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

async function runCase(input: {
	cline: EvaluationRuntime | undefined;
	caseDefinition: EvalCase;
	suite: EvalSuite;
	overrides: CliOverrides;
	suiteDirectory: string;
	signal?: AbortSignal;
	onSession?: (sessionId: string) => void;
	onText?: (text: string) => void;
	onDiagnostic?: (event: unknown) => void;
}): Promise<EvalCaseResult> {
	const { cline, caseDefinition, suite, overrides, suiteDirectory } = input;
	if (caseDefinition.replayMode === "function-call") {
		return runFunctionCall({
			definition: caseDefinition,
			defaults: {
				...suite.defaults,
				...(overrides.providerId ? { providerId: overrides.providerId } : {}),
				...(overrides.modelId ? { modelId: overrides.modelId } : {}),
				...(overrides.apiKeyEnv ? { apiKeyEnv: overrides.apiKeyEnv } : {}),
			},
			signal: input.signal,
			onSession: (id) => {
				input.onSession?.(id);
				input.onDiagnostic?.({ type: "worker_stage", stage: "function_call" });
			},
			onText: input.onText,
		});
	}
	if (!cline) throw new Error("SDK runtime unavailable");
	const defaults = suite.defaults;
	const sessionId = randomUUID();
	input.onSession?.(sessionId);
	const execution = replayConfig(caseDefinition, defaults, overrides.tools);
	const toolMode = execution.tools;
	const timeoutMs =
		caseDefinition.timeoutMs ?? defaults.timeoutMs ?? 5 * 60 * 1000;
	const startedAt = Date.now();
	const abort = () => {
		void cline.stop(sessionId).catch(() => undefined);
	};
	input.signal?.throwIfAborted();
	input.signal?.addEventListener("abort", abort, { once: true });
	let timedOut = false;
	const timeout = setTimeout(() => {
		timedOut = true;
		input.onDiagnostic?.({ type: "worker_stage", stage: "sdk_timeout" });
		void cline.stop(sessionId).catch(() => undefined);
	}, timeoutMs);

	let windowError: Error | undefined;
	let runtimeRecord: EvalCaseResult["runtime"];
	let request: ReturnType<typeof prepareRequestHeaders> | undefined;
	try {
		request = prepareRequestHeaders(defaults, caseDefinition, {
			sessionId,
			caseId: caseDefinition.id,
			evaluationId: randomUUID(),
		});
		const headers = request.headers;
		const modelBudget = {
			...defaults,
			modelId: overrides.modelId ?? defaults.modelId,
		};
		const replyBudget = taskReplyBudget(defaults.contextWindowTokens);
		const cwd = overrides.cwd
			? path.resolve(overrides.cwd)
			: resolveWorkspace(caseDefinition.cwd ?? defaults.cwd, suiteDirectory);
		const fullTask = caseDefinition.replayMode === "full-task";
		const resolved = fullTask
			? await resolveFullTaskPrompt(
					caseDefinition,
					defaults,
					cwd,
					overrides.providerId ?? defaults.providerId,
				)
			: undefined;
		const runtimeMode =
			resolved?.profile.promptPreset === "plugin-act"
				? "act"
				: toolMode === "full"
					? "yolo"
					: "act";
		const record = () =>
			input.onDiagnostic?.({ type: "execution_config", config: runtimeRecord });
		if (resolved) {
			runtimeRecord = {
				version: 1,
				profile: `${resolved.profile.promptPreset}-v1`,
				mode: runtimeMode,
				cwd,
				providerId: overrides.providerId ?? defaults.providerId,
				modelId: overrides.modelId ?? defaults.modelId,
				toolMode,
				approval: "automatic",
				systemPrompt: resolved.prompt,
				promptSource: resolved.source,
				promptHash: resolved.hash,
				compaction: {
					enabled: resolved.profile.compaction.enabled ?? true,
					strategy: resolved.profile.compaction.strategy ?? "agentic",
				},
				maxIterations: execution.maxIterations,
				timeoutMs,
				modelRequests: 0,
				compactionEvents: [],
				host: {
					node: process.versions.node,
					platform: process.platform,
					application: "agent-eval/0.0.0",
					sdk: CORE_BUILD_VERSION,
				},
			};
			record();
		}
		const unsubscribeRuntime = runtimeRecord
			? cline.subscribe((event) => {
					const e = event as unknown as {
						type: string;
						payload?: { event?: { type?: string; reason?: string } };
					};
					if (
						e.type.includes("compact") ||
						e.payload?.event?.type?.includes("compact") ||
						e.payload?.event?.reason?.includes("compaction")
					) {
						runtimeRecord!.compactionEvents.push(event);
						record();
					}
				})
			: undefined;
		try {
			input.onDiagnostic?.({ type: "worker_stage", stage: "sdk_start" });
			const compaction: CoreCompactionConfig | undefined = runtimeRecord
				? {
						...runtimeRecord!.compaction,
						localBudget: {
							...(defaults.contextWindowTokens && replyBudget
								? {
										maxInputTokens: Math.max(
											1,
											defaults.contextWindowTokens - replyBudget,
										),
										countTokens: (text: string) =>
											tokenCount(text, modelBudget),
									}
								: {}),
							onEstimate: (estimate) => {
								runtimeRecord!.compactionEstimate = {
									...estimate,
									reservedOutputTokens: replyBudget ?? 0,
									source: replyBudget ? "BPE" : "SDK",
								};
							},
						},
					}
				: undefined;
			const hooks: CoreSessionConfig["hooks"] = {
				beforeModel: ({ request }) => {
					try {
						checkWindow(modelBudget, request, replyBudget);
					} catch (error) {
						// The SDK can convert a hook exception to a generic error finish.
						windowError =
							error instanceof Error ? error : new Error(String(error));
						if (runtimeRecord) record();
						throw windowError;
					}
					if (runtimeRecord) {
						runtimeRecord.systemPrompt = request.systemPrompt ?? "";
						runtimeRecord.promptHash = createHash("sha256")
							.update(runtimeRecord.systemPrompt)
							.digest("hex");
						runtimeRecord.actualTools = (request.tools ?? []).map(
							(t) => t.name,
						);
						runtimeRecord.modelRequests++;
						record();
					}
					return undefined;
				},
			};
			const result = await cline.start({
				prompt: caseDefinition.prompt,
				initialMessages: caseDefinition.history,
				interactive: false,
				source: "cli",
				sessionMetadata: {
					evaluationCaseId: caseDefinition.id,
				},
				config: {
					sessionId,
					providerId: overrides.providerId ?? defaults.providerId,
					modelId: overrides.modelId ?? defaults.modelId,
					apiKey: resolveApiKey(overrides.apiKeyEnv ?? defaults.apiKeyEnv),
					baseUrl: defaults.baseUrl,
					...(replyBudget ? { maxTokensPerTurn: replyBudget } : {}),
					...(headers ? { headers } : {}),
					...(request.dynamic || defaults.contextWindowTokens
						? {
								providerConfig: {
									providerId: overrides.providerId ?? defaults.providerId,
									modelId: overrides.modelId ?? defaults.modelId,
									...(request.dynamic ? { fetch: request.fetch } : {}),
									maxInputTokens: defaults.contextWindowTokens,
								},
							}
						: {}),
					cwd,
					workspaceRoot: cwd,
					mode: runtimeMode,
					...(compaction ? { compaction } : {}),
					...(runtimeRecord || defaults.contextWindowTokens ? { hooks } : {}),
					systemPrompt:
						resolved?.prompt ??
						caseDefinition.systemPrompt ??
						defaults.systemPrompt ??
						DEFAULT_SYSTEM_PROMPT,
					maxIterations: execution.maxIterations,
					enableTools: toolMode !== "none",
					enableSpawnAgent: false,
					enableAgentTeams: false,
					disableMcpSettingsTools: true,
				},
				toolPolicies: buildToolPolicies(toolMode),
			});

			input.onDiagnostic?.({ type: "worker_stage", stage: "sdk_returned" });
			if (timedOut) {
				throw new Error(`evaluation timed out after ${timeoutMs}ms`);
			}
			if (windowError) throw windowError;
			if (!result.result) {
				throw new Error("Cline session ended without an AgentResult");
			}
			const agentResult = result.result;
			const assertions = evaluateAssertions(
				agentResult.text,
				agentResult.finishReason,
				caseDefinition.assertions,
			);
			const passed = assertions.every((assertion) => assertion.passed);
			return {
				runtime: runtimeRecord,
				id: caseDefinition.id,
				description: caseDefinition.description,
				status: passed ? "passed" : "failed",
				sessionId,
				text: agentResult.text,
				finishReason: agentResult.finishReason,
				durationMs: agentResult.durationMs,
				iterations: agentResult.iterations,
				usage: agentResult.usage,
				toolCalls: agentResult.toolCalls.map((call) => ({
					name: call.name,
					input: call.input,
					output: call.output,
					error: call.error,
					durationMs: call.durationMs,
				})),
				assertions,
			};
		} finally {
			unsubscribeRuntime?.();
		}
	} catch (error) {
		return {
			runtime: runtimeRecord,
			id: caseDefinition.id,
			description: caseDefinition.description,
			status: "error",
			sessionId,
			text: "",
			durationMs: Date.now() - startedAt,
			iterations: 0,
			usage: { inputTokens: 0, outputTokens: 0 },
			toolCalls: [],
			assertions: [],
			error: timedOut
				? `evaluation timed out after ${timeoutMs}ms`
				: errorMessage(error),
		};
	} finally {
		request?.dispose();
		clearTimeout(timeout);
		input.signal?.removeEventListener("abort", abort);
	}
}

export async function runEvalSuite(input: {
	suite: EvalSuite;
	suitePath: string;
	runId?: string;
	overrides: CliOverrides;
	onCaseStart?: (caseDefinition: EvalCase) => void;
	onCaseComplete?: (result: EvalCaseResult) => void;
	onText?: (text: string) => void;
	onSession?: (sessionId: string) => void;
	onDiagnostic?: (event: unknown) => void;
	onActivity?: (event: unknown) => void;
	signal?: AbortSignal;
	/** Worker runs an already-prepared workspace and never isolates recursively. */
	executionOnly?: boolean;
}): Promise<EvalReport> {
	const { suite, suitePath, overrides, onCaseStart, onCaseComplete } = input;
	const startedAt = new Date();
	const suiteDirectory = path.dirname(suitePath);
	resolveApiKey(overrides.apiKeyEnv ?? suite.defaults.apiKeyEnv);
	if (!input.executionOnly)
		for (const c of suite.cases)
			judgeBindings(c).forEach((b) => {
				preflightJudge(b.config);
			});
	for (const definition of suite.cases)
		preflightFunctionCall(definition, {
			...suite.defaults,
			...(overrides.providerId ? { providerId: overrides.providerId } : {}),
			...(overrides.modelId ? { modelId: overrides.modelId } : {}),
			...(overrides.apiKeyEnv ? { apiKeyEnv: overrides.apiKeyEnv } : {}),
		});
	const shouldIsolate = (c: EvalCase) =>
		!input.executionOnly &&
		(!!c.contextEvaluation || !!c.grading ||
			judgeBindings(c).some((b) => b.config.enabled) ||
			(c.replayMode === "full-task" &&
				!!(c.workspace ?? suite.defaults.workspace)));
	const needsRuntime = suite.cases.some(
		(c) => c.replayMode !== "function-call" && !shouldIsolate(c),
	);
	if (needsRuntime)
		input.onDiagnostic?.({ type: "worker_stage", stage: "sdk_initializing" });
	const cline = needsRuntime ? await createEvaluationRuntime() : undefined;
	if (cline) input.onDiagnostic?.({ type: "worker_stage", stage: "sdk_ready" });
	let directTrace: TerminalTrace | undefined;
	const unsubscribe = cline?.subscribe((event) => {
		if (event.type === "agent_event") {
			input.onActivity?.(event.payload.event);
			directTrace?.progress(event.payload.event.type);
			if (event.payload.event.type === "done") directTrace?.next("agent.done");
		}
		if (event.type === "agent_event") {
			const value = event.payload.event;
			if (
				("contentType" in value &&
					(value.contentType === "text" || value.contentType === "tool")) ||
				["iteration_start", "iteration_end", "done", "error"].includes(
					value.type,
				)
			) {
				const record = { ...value } as Record<string, unknown>;
				delete record.accumulated;
				if (
					(value.type === "content_end" &&
						"contentType" in value &&
						value.contentType === "text") ||
					value.type === "done"
				) {
					delete record.text;
					delete record.result;
				}
				input.onDiagnostic?.({
					...event,
					payload: { ...event.payload, event: record },
				});
			}
		}
		if (
			event.type === "agent_event" &&
			event.payload.event.type === "content_start" &&
			event.payload.event.contentType === "text" &&
			event.payload.event.text
		) {
			if (overrides.stream) process.stderr.write(event.payload.event.text);
			input.onText?.(event.payload.event.text);
		}
	});

	const results: EvalCaseResult[] = [];
	const gradingRunId = input.runId ?? randomUUID();
	try {
		for (const caseDefinition of suite.cases) {
			input.signal?.throwIfAborted();
			onCaseStart?.(caseDefinition);
			const isolated = shouldIsolate(caseDefinition);
			if (!isolated && !input.executionOnly)
				directTrace = new TerminalTrace({
					runId: gradingRunId,
					caseId: caseDefinition.id,
				});
			const result = isolated
				? await runIsolated({
						definition: {
							...caseDefinition,
							...(overrides.tools ? { tools: overrides.tools } : {}),
							workspace: resolveWorkspaceConfig(
								caseDefinition.workspace ?? suite.defaults.workspace,
								suiteDirectory,
							),
							cwd: overrides.cwd
								? path.resolve(overrides.cwd)
								: (caseDefinition.cwd ?? suite.defaults.cwd)
									? resolveWorkspace(
											caseDefinition.cwd ?? suite.defaults.cwd,
											suiteDirectory,
										)
									: undefined,
						},
						defaults: {
							...suite.defaults,
							...(overrides.providerId
								? { providerId: overrides.providerId }
								: {}),
							...(overrides.modelId ? { modelId: overrides.modelId } : {}),
							...(overrides.apiKeyEnv
								? { apiKeyEnv: overrides.apiKeyEnv }
								: {}),
							...(overrides.tools ? { tools: overrides.tools } : {}),
						},
						directory: path.join(
							path.resolve(
								process.env.EVAL_DATA_DIR ??
									path.join(suiteDirectory, ".eval-data"),
							),
							"runs",
							gradingRunId,
							randomUUID(),
						),
						signal: input.signal,
						onText: (text) => {
							if (overrides.stream) process.stderr.write(text);
							input.onText?.(text);
						},
						onWorkspace: (workspace) =>
							process.stderr.write(`[workspace] ${workspace}\n`),
					})
				: await runCase({
						cline,
						caseDefinition,
						suite,
						overrides,
						suiteDirectory,
						signal: input.signal,
						onSession: (sessionId) => {
							directTrace?.bind({ sessionId });
							input.onSession?.(sessionId);
						},
						onDiagnostic: (event) => {
							const record = event as { type?: string; stage?: string };
							if (record.type === "worker_stage" && record.stage)
								directTrace?.next(record.stage);
							input.onDiagnostic?.(event);
						},
						onText: input.onText,
					});
			directTrace?.finish(result.status, result.error);
			directTrace = undefined;
			results.push(result);
			onCaseComplete?.(result);
		}
	} catch (error) {
		directTrace?.finish("error", error);
		throw error;
	} finally {
		unsubscribe?.();
		if (cline)
			input.onDiagnostic?.({ type: "worker_stage", stage: "sdk_disposing" });
		await cline?.dispose("evaluation finished");
		if (cline)
			input.onDiagnostic?.({ type: "worker_stage", stage: "sdk_disposed" });
	}

	const endedAt = new Date();
	const totalCost = results.reduce(
		(sum, result) => sum + (result.usage.totalCost ?? 0),
		0,
	);
	return {
		version: 1,
		startedAt: startedAt.toISOString(),
		endedAt: endedAt.toISOString(),
		providerId: overrides.providerId ?? suite.defaults.providerId,
		modelId: overrides.modelId ?? suite.defaults.modelId,
		summary: {
			total: results.length,
			passed: results.filter((result) => result.status === "passed").length,
			failed: results.filter((result) =>
				suite.cases.some(
					(c) =>
						c.grading ||
						judgeBindings(c).some(
							(b) => b.config.enabled && b.config.affectsOutcome,
						),
				)
					? result.status === "failed"
					: result.status !== "passed",
			).length,
			inconclusive: results.filter((result) => result.status === "inconclusive")
				.length,
			executionErrors: results.filter(
				(result) =>
					result.execution?.status === "error" || result.status === "error",
			).length,
			judge: judgeSummary(
				results.map((result, index) => ({
					id: String(index),
					runId: gradingRunId,
					snapshot: {
						id: suite.cases[index].id,
						moduleId: "cli",
						revision: 1,
						updatedAt: startedAt.toISOString(),
						definition: suite.cases[index],
						defaults: suite.defaults,
					},
					moduleName: "CLI",
					status: result.status,
					text: result.text,
					result,
				})),
			),
			grading: gradingSummary(
				results.map((result, index) => ({
					status: result.status,
					result,
					snapshot: {
						id: suite.cases[index].id,
						definition: suite.cases[index],
					},
				})),
			),
			durationMs: endedAt.getTime() - startedAt.getTime(),
			inputTokens: results.reduce(
				(sum, result) => sum + result.usage.inputTokens,
				0,
			),
			outputTokens: results.reduce(
				(sum, result) => sum + result.usage.outputTokens,
				0,
			),
			...(totalCost > 0 ? { totalCost } : {}),
		},
		cases: results,
	};
}
