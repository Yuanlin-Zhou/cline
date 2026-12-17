import { parseContextConfig } from "./context-evaluation.js";
import { parseTokenEncoding, positiveTokens } from "./token-window.js";
import { parseGrading } from "../modules/grading/schema.js";
import { parseJudgeBindings } from "../modules/judging/bindings.js";
import { parseJudgeConfig } from "../modules/judging/config.js";
import { parseBadCase, parseImportSource } from "./case-origin.js";
import type {
	EvalAssertions,
	EvalCase,
	EvalDefaults,
	EvalMessage,
	EvalSuite,
	FullTaskRuntime,
	ToolMode,
} from "./evaluation.js";
import { parseFunctionCall } from "./function-call-config.js";
import { parseHeaderConfig } from "./headers.js";
import { parseReviewTests } from "./review-tests.js";
import { parseWorkspace } from "./workspace.js";

const DEFAULT_PROVIDER_ID = "cline";
const DEFAULT_MODEL_ID = "anthropic/claude-sonnet-4.6";
const DEFAULT_MAX_ITERATIONS = 10;
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_TOOL_MODE: ToolMode = "read-only";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOptionalString(value: unknown, path: string): string | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "string" || value.trim() === "") {
		throw new Error(`${path} must be a non-empty string`);
	}
	return value;
}

function readPositiveInteger(
	value: unknown,
	path: string,
	fallback?: number,
): number | undefined {
	if (value === undefined) return fallback;
	if (!Number.isInteger(value) || (value as number) <= 0) {
		throw new Error(`${path} must be a positive integer`);
	}
	return value as number;
}

export function parseToolMode(value: unknown, path: string): ToolMode {
	if (value === "none" || value === "read-only" || value === "full") {
		return value;
	}
	throw new Error(`${path} must be one of: none, read-only, full`);
}

export function parseFullTaskRuntime(
	value: unknown,
	path: string,
): FullTaskRuntime | undefined {
	if (value === undefined) return undefined;
	if (!isRecord(value)) throw Error(`${path} must be an object`);
	if (
		value.promptPreset !== undefined &&
		!["plugin-act", "legacy-eval"].includes(String(value.promptPreset))
	)
		throw Error(`${path}.promptPreset is invalid`);
	const c = value.compaction;
	if (
		c !== undefined &&
		(!isRecord(c) ||
			(c.enabled !== undefined && typeof c.enabled !== "boolean") ||
			(c.strategy !== undefined &&
				!["basic", "agentic"].includes(String(c.strategy))))
	)
		throw Error(`${path}.compaction is invalid`);
	return {
		...(value.promptPreset !== undefined
			? { promptPreset: value.promptPreset as FullTaskRuntime["promptPreset"] }
			: {}),
		...(c !== undefined
			? { compaction: { ...(c as FullTaskRuntime["compaction"]) } }
			: {}),
	};
}

function parseStringArray(value: unknown, path: string): string[] | undefined {
	if (value === undefined) return undefined;
	if (
		!Array.isArray(value) ||
		value.some((item) => typeof item !== "string" || item.length === 0)
	) {
		throw new Error(`${path} must be an array of non-empty strings`);
	}
	return value;
}

function parseAssertions(
	value: unknown,
	path: string,
): EvalAssertions | undefined {
	if (value === undefined) return undefined;
	if (!isRecord(value)) throw new Error(`${path} must be an object`);

	const finishReason = readOptionalString(
		value.finishReason,
		`${path}.finishReason`,
	);
	const validFinishReasons = new Set([
		"completed",
		"max_iterations",
		"aborted",
		"mistake_limit",
		"error",
	]);
	if (finishReason && !validFinishReasons.has(finishReason)) {
		throw new Error(`${path}.finishReason is invalid`);
	}

	const matches = parseStringArray(value.matches, `${path}.matches`);
	for (const [index, pattern] of (matches ?? []).entries()) {
		try {
			new RegExp(pattern, "u");
		} catch {
			throw new Error(
				`${path}.matches[${index}] is not a valid regular expression`,
			);
		}
	}

	return {
		contains: parseStringArray(value.contains, `${path}.contains`),
		notContains: parseStringArray(value.notContains, `${path}.notContains`),
		matches,
		finishReason: finishReason as EvalAssertions["finishReason"],
	};
}

function parseMessage(value: unknown, path: string): EvalMessage {
	if (!isRecord(value)) throw new Error(`${path} must be an object`);
	if (value.role !== "user" && value.role !== "assistant") {
		throw new Error(`${path}.role must be user or assistant`);
	}
	if (typeof value.content !== "string" || value.content.length === 0) {
		throw new Error(`${path}.content must be a non-empty string`);
	}
	return { role: value.role, content: value.content };
}

function parseAutoContext(value: unknown) {
	if (!isRecord(value)) throw Error("请填写 Golden context 配置");
	const { workspaceRoot, ...config } = parseContextConfig({
		...value,
		workspaceRoot: "/",
	});
	return config;
}

function parseDefaults(value: unknown): EvalDefaults {
	if (value !== undefined && !isRecord(value)) {
		throw new Error("defaults must be an object");
	}
	const defaults = value ?? {};
	return {
		...parseHeaderConfig(defaults, "defaults"),
		...(defaults.autoContext === undefined
			? {}
			: { autoContext: parseAutoContext(defaults.autoContext) }),
		providerId:
			readOptionalString(defaults.providerId, "defaults.providerId") ??
			DEFAULT_PROVIDER_ID,
		modelId:
			readOptionalString(defaults.modelId, "defaults.modelId") ??
			DEFAULT_MODEL_ID,
		apiKeyEnv: readOptionalString(defaults.apiKeyEnv, "defaults.apiKeyEnv"),
		...(defaults.contextWindowTokens !== undefined
			? {
					contextWindowTokens: positiveTokens(
						defaults.contextWindowTokens,
						"上下文窗口",
					),
				}
			: {}),
		...(defaults.tokenEncoding !== undefined
			? { tokenEncoding: parseTokenEncoding(defaults.tokenEncoding) }
			: {}),
		baseUrl: readOptionalString(defaults.baseUrl, "defaults.baseUrl"),
		cwd: readOptionalString(defaults.cwd, "defaults.cwd"),
		workspace: parseWorkspace(defaults.workspace, "defaults.workspace"),
		fullTaskRuntime: parseFullTaskRuntime(
			defaults.fullTaskRuntime,
			"defaults.fullTaskRuntime",
		),
		systemPrompt: readOptionalString(
			defaults.systemPrompt,
			"defaults.systemPrompt",
		),
		maxIterations: readPositiveInteger(
			defaults.maxIterations,
			"defaults.maxIterations",
			DEFAULT_MAX_ITERATIONS,
		),
		timeoutMs: readPositiveInteger(
			defaults.timeoutMs,
			"defaults.timeoutMs",
			DEFAULT_TIMEOUT_MS,
		),
		tools:
			defaults.tools === undefined
				? DEFAULT_TOOL_MODE
				: parseToolMode(defaults.tools, "defaults.tools"),
	};
}

function parseCase(value: unknown, index: number): EvalCase {
	const path = `cases[${index}]`;
	if (!isRecord(value)) throw new Error(`${path} must be an object`);
	const id = readOptionalString(value.id, `${path}.id`);
	const prompt = readOptionalString(value.prompt, `${path}.prompt`);
	if (!id || !prompt)
		throw new Error(`${path}.id and ${path}.prompt are required`);
	if (value.history !== undefined && !Array.isArray(value.history)) {
		throw new Error(`${path}.history must be an array`);
	}
	if (
		value.replayMode !== undefined &&
		value.replayMode !== "single-turn" &&
		value.replayMode !== "full-task" &&
		value.replayMode !== "function-call"
	) {
		throw new Error(
			`${path}.replayMode must be single-turn, full-task or function-call`,
		);
	}

	return {
		...parseHeaderConfig(value, path),
		id,
		badCase: parseBadCase(value.badCase),
		importSource: parseImportSource(value.importSource),
		replayMode: value.replayMode as EvalCase["replayMode"],
		functionCall:
			value.replayMode === "function-call" || value.functionCall !== undefined
				? parseFunctionCall(value.functionCall)
				: undefined,
		tags: parseStringArray(value.tags, `${path}.tags`),
		description: readOptionalString(value.description, `${path}.description`),
		history: (value.history ?? []).map((message, messageIndex) =>
			parseMessage(message, `${path}.history[${messageIndex}]`),
		),
		prompt,
		cwd: readOptionalString(value.cwd, `${path}.cwd`),
		...(value.reviewTests === undefined
			? {}
			: { reviewTests: parseReviewTests(value.reviewTests) }),
		workspace: parseWorkspace(value.workspace, `${path}.workspace`),
		...(value.disableAutoContext === true ? { disableAutoContext: true } : {}),
		contextEvaluation:
			value.disableAutoContext === true || value.contextEvaluation === undefined
				? undefined
				: parseContextConfig(value.contextEvaluation),
		fullTaskRuntime: parseFullTaskRuntime(
			value.fullTaskRuntime,
			`${path}.fullTaskRuntime`,
		),
		systemPrompt: readOptionalString(
			value.systemPrompt,
			`${path}.systemPrompt`,
		),
		maxIterations: readPositiveInteger(
			value.maxIterations,
			`${path}.maxIterations`,
		),
		timeoutMs: readPositiveInteger(value.timeoutMs, `${path}.timeoutMs`),
		tools:
			value.tools === undefined
				? undefined
				: parseToolMode(value.tools, `${path}.tools`),
		assertions: parseAssertions(value.assertions, `${path}.assertions`),
		llmJudges: parseJudgeBindings(
			value.llmJudges,
			value.llmJudge,
			String(value.replayMode ?? "single-turn"),
		),
		llmJudge: parseJudgeConfig(
			value.llmJudge,
			String(value.replayMode ?? "single-turn"),
		),
		grading: parseGrading(
			value.grading,
			`${path}.grading`,
			String(value.replayMode ?? "single-turn"),
		),
	};
}

export function parseEvalSuite(value: unknown): EvalSuite {
	if (!isRecord(value))
		throw new Error("evaluation file must contain an object");
	if (value.version !== undefined && value.version !== 1) {
		throw new Error("version must be 1");
	}
	if (!Array.isArray(value.cases) || value.cases.length === 0) {
		throw new Error("cases must be a non-empty array");
	}

	const cases = value.cases.map(parseCase);
	const ids = new Set<string>();
	for (const item of cases) {
		if (ids.has(item.id)) throw new Error(`duplicate case id: ${item.id}`);
		ids.add(item.id);
	}

	return { version: 1, defaults: parseDefaults(value.defaults), cases };
}
