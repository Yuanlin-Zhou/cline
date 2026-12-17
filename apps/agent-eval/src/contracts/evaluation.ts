import type {
	EvidenceManifest,
	Grade,
	GradingConfig,
} from "../modules/grading/types.js";
import type { HeaderConfig } from "./headers.js";

export type EvalMessage = {
	role: "user" | "assistant";
	content: string;
};

export type ToolMode = "none" | "read-only" | "full";

export type EvalAssertions = {
	contains?: string[];
	notContains?: string[];
	matches?: string[];
	finishReason?:
		| "completed"
		| "max_iterations"
		| "aborted"
		| "mistake_limit"
		| "error";
};

export type FullTaskRuntime = {
	promptPreset?: "plugin-act" | "legacy-eval";
	compaction?: { enabled?: boolean; strategy?: "basic" | "agentic" };
};
export type ExecutionRuntimeRecord = {
	version: 1;
	profile: string;
	mode: "act" | "yolo";
	cwd: string;
	providerId: string;
	modelId: string;
	toolMode: ToolMode;
	approval: "automatic";
	systemPrompt: string;
	promptSource: string;
	promptHash: string;
	compaction: { enabled: boolean; strategy: "basic" | "agentic" };
	maxIterations: number;
	timeoutMs: number;
	actualTools?: string[];
	modelRequests: number;
	compactionEvents: unknown[];
	compactionEstimate?: {
		iteration: number;
		inputTokens: number;
		triggerTokens: number;
		maxInputTokens: number;
		reservedOutputTokens: number;
		source: "BPE" | "SDK";
	};
	host: { node: string; platform: string; application: string; sdk: string };
};

export type EvalDefaults = HeaderConfig & {
	autoContext?: Omit<
		import("./context-evaluation.js").ContextConfig,
		"workspaceRoot"
	>;
	contextWindowTokens?: number;
	tokenEncoding?: import("./token-window.js").TokenEncoding;
	fullTaskRuntime?: FullTaskRuntime;
	providerId: string;
	modelId: string;
	apiKeyEnv?: string;
	baseUrl?: string;
	cwd?: string;
	workspace?: import("./workspace.js").WorkspaceConfig;
	systemPrompt?: string;
	maxIterations?: number;
	timeoutMs?: number;
	tools?: ToolMode;
};

export type EvalCase = HeaderConfig & {
	disableAutoContext?: boolean;
	contextEvaluation?: import("./context-evaluation.js").ContextConfig;
	reviewTests?: import("./review-tests.js").ReviewTest[];
	fullTaskRuntime?: FullTaskRuntime;
	badCase?: import("./case-origin.js").BadCase;
	importSource?: import("./case-origin.js").ImportSource;
	llmJudge?: import("../modules/judging/types.js").JudgeConfig;
	llmJudges?: import("../modules/judging/bindings.js").JudgeBinding[];
	id: string;
	replayMode?: "single-turn" | "full-task" | "function-call";
	functionCall?: import("./function-call-config.js").FunctionCallConfig;
	tags?: string[];
	description?: string;
	history: EvalMessage[];
	prompt: string;
	cwd?: string;
	workspace?: import("./workspace.js").WorkspaceConfig;
	systemPrompt?: string;
	maxIterations?: number;
	timeoutMs?: number;
	tools?: ToolMode;
	assertions?: EvalAssertions;
	grading?: GradingConfig;
};

export type EvalSuite = {
	version: 1;
	defaults: EvalDefaults;
	cases: EvalCase[];
};

export type CliOverrides = {
	providerId?: string;
	modelId?: string;
	apiKeyEnv?: string;
	cwd?: string;
	tools?: ToolMode;
	stream: boolean;
};

export type AssertionResult = {
	passed: boolean;
	message: string;
};

export type EvalCaseResult = {
	toolEffectiveness?: Awaited<
		ReturnType<
			typeof import("../modules/tool-effectiveness/report.js").toolReport
		>
	>;
	contextEvaluation?: any;
	runtime?: ExecutionRuntimeRecord;
	llmJudge?: import("../modules/judging/types.js").JudgeResult;
	llmJudges?: import("../modules/judging/bindings.js").BoundJudgeResult[];
	workspaceInfo?: import("./workspace.js").WorkspaceInfo;
	functionCallResponse?: import("./function-call-response.js").FunctionCallResponse;
	id: string;
	description?: string;
	status: "passed" | "failed" | "error" | "inconclusive";
	execution?: { status: "completed" | "error" | "cancelled"; reason?: string };
	grading?: Grade;
	evidence?: EvidenceManifest;
	sessionId: string;
	text: string;
	finishReason?: string;
	durationMs: number;
	iterations: number;
	usage: {
		inputTokens: number;
		outputTokens: number;
		cacheReadTokens?: number;
		cacheWriteTokens?: number;
		totalCost?: number;
	};
	toolCalls: Array<{
		name: string;
		input: unknown;
		output: unknown;
		error?: string;
		durationMs: number;
	}>;
	assertions: AssertionResult[];
	error?: string;
};

export type EvalReport = {
	version: 1;
	startedAt: string;
	endedAt: string;
	providerId: string;
	modelId: string;
	summary: {
		total: number;
		passed: number;
		failed: number;
		inconclusive?: number;
		executionErrors?: number;
		grading?: ReturnType<
			typeof import("../modules/grading/summary.js").gradingSummary
		>;
		judge?: ReturnType<
			typeof import("../modules/judging/summary.js").judgeSummary
		>;
		durationMs: number;
		inputTokens: number;
		outputTokens: number;
		totalCost?: number;
	};
	cases: EvalCaseResult[];
};
