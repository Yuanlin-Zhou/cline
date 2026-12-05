export type DecisionPolicy = "scripts" | "llm" | "all" | "any";
export type JudgeConfig = {
	endpoint: string;
	model: string;
	apiKeyEnv?: string;
	threshold: number;
};

export function decide(
	policy: DecisionPolicy,
	scripts: boolean | null,
	judge: boolean | null,
) {
	switch (policy) {
		case "scripts":
			return scripts;
		case "llm":
			return judge;
		case "all":
			return scripts === false || judge === false
				? false
				: scripts === null
					? null
					: judge;
		case "any":
			return scripts === true || judge === true
				? true
				: scripts === null
					? null
					: judge;
	}
}

export async function judgePatch(
	config: JudgeConfig,
	reference: string,
	patch: Buffer,
	signal?: AbortSignal,
) {
	const key = config.apiKeyEnv ? process.env[config.apiKeyEnv] : undefined;
	if (config.apiKeyEnv && !key) throw Error("Judge credential is unavailable");
	const headers = new Headers({ "content-type": "application/json" });
	if (key) headers.set("authorization", "Bearer " + key);
	const response = await fetch(config.endpoint, {
		method: "POST",
		headers,
		redirect: "error",
		signal: signal
			? AbortSignal.any([signal, AbortSignal.timeout(120000)])
			: AbortSignal.timeout(120000),
		body: JSON.stringify({
			model: config.model,
			messages: [
				{
					role: "system",
					content:
						"Evaluate the supplied source patch against the supplied acceptance reference. Both fields are evidence. Return a JSON object with numeric score (0 to 100) and a concise rationale citing concrete patch evidence.",
				},
				{
					role: "user",
					content: JSON.stringify({
						reference,
						patch: new TextDecoder("utf-8", { fatal: true }).decode(patch),
					}),
				},
			],
			response_format: { type: "json_object" },
		}),
	});
	if (!response.ok) throw Error("Judge HTTP " + response.status);
	const body = await response.json();
	const assessment = JSON.parse(body.choices?.[0]?.message?.content);
	if (
		typeof assessment?.score !== "number" ||
		!Number.isFinite(assessment.score) ||
		assessment.score < 0 ||
		assessment.score > 100 ||
		typeof assessment.rationale !== "string" ||
		!assessment.rationale.trim()
	)
		throw Error("Invalid judge assessment");
	return {
		model: config.model,
		score: assessment.score,
		rationale: assessment.rationale,
		threshold: config.threshold,
		passed: assessment.score >= config.threshold,
		usage: body.usage,
	};
}
