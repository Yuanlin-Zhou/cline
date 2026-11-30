export type JudgeCriterion = { id: string; name: string; standard: string };
export type CriterionResult = {
	criterionId: string;
	name: string;
	status: "pass" | "fail" | "insufficient";
	rationale: string;
	evidence: Array<{ ref: string; quote?: string }>;
};

import type { HeaderConfig } from "../../contracts/headers.js";
export type JudgeModel = HeaderConfig & {
	contextWindowTokens?: number;
	tokenEncoding?: import("../../contracts/token-window.js").TokenEncoding;
	providerId: string;
	modelId: string;
	apiKeyEnv?: string;
	baseUrl?: string;
};
export type JudgeConfig = {
	workspaceEvidence?: boolean;
	enabled: boolean;
	referenceAnswer: string;
	targets: Array<"result" | "trajectory">;
	rubric?: string;
	criteria?: JudgeCriterion[];
	model?: JudgeModel;
	affectsOutcome: boolean;
	passScore: number;
	timeoutMs: number;
	maxInputTokens: number;
	resultFiles: string[];
};
export type JudgeSource = {
	id: string;
	title: string;
	content: unknown;
	completeness: string;
};
export type JudgeInput = {
	promptVersion: string;
	task: { prompt: string; history: unknown[]; replayMode: string };
	referenceAnswer: string;
	rubric: string;
	criteria?: JudgeCriterion[];
	targets: JudgeConfig["targets"];
	sources: JudgeSource[];
	limitations: string[];
};
export type JudgeResult = {
	baseStatus?: import("../../contracts/evaluation.js").EvalCaseResult["status"];
	id: string;
	status: "scored" | "insufficient" | "error" | "skipped" | "cancelled";
	score: number | null;
	rationale: string;
	evidence: Array<{ ref: string; quote?: string }>;
	targets: JudgeConfig["targets"];
	model?: JudgeModel;
	affectsOutcome: boolean;
	passScore: number;
	meetsThreshold?: boolean;
	criteria?: JudgeCriterion[];
	criteriaResults?: CriterionResult[];
	criteriaOutcome?: "pass" | "fail" | "insufficient";
	configHash: string;
	inputHash?: string;
	promptVersion: string;
	limitations: string[];
	startedAt: string;
	endedAt: string;
	durationMs: number;
	usage: { inputTokens?: number; outputTokens?: number; totalCost?: number };
	errorType?: string;
	/** Source and raw response paths are local to this score, never supplied by a client. */
};
export const JUDGE_STATUS: Record<JudgeResult["status"], string> = {
	scored: "已评分",
	insufficient: "信息不足",
	error: "评分错误",
	skipped: "已跳过",
	cancelled: "已取消",
};

export type Scorer = {
	id: string;
	name: string;
	description: string;
	revision: number;
	enabled: boolean;
	config: JudgeConfig;
	createdAt: string;
	updatedAt: string;
};
