const text = { bsonType: "string" };
const headers = { bsonType: "object", additionalProperties: text };
export const judgeConfigValidator = {
	bsonType: "object",
	additionalProperties: false,
	properties: {
		enabled: { bsonType: "bool" },
		workspaceEvidence: { bsonType: "bool" },
		referenceAnswer: { ...text, maxLength: 65536 },
		rubric: { ...text, maxLength: 16384 },
		criteria: {
			bsonType: "array",
			items: {
				bsonType: "object",
				required: ["id", "name", "standard"],
				additionalProperties: false,
				properties: {
					id: { ...text, pattern: "^[a-zA-Z0-9-]{1,100}$" },
					name: { ...text, minLength: 1, maxLength: 240 },
					standard: { ...text, minLength: 1, maxLength: 16384 },
				},
			},
		},
		targets: {
			bsonType: "array",
			maxItems: 2,
			uniqueItems: true,
			items: { enum: ["result", "trajectory"] },
		},
		model: {
			bsonType: "object",
			additionalProperties: false,
			properties: {
				providerId: text,
				modelId: text,
				baseUrl: text,
				apiKeyEnv: text,
				contextWindowTokens: {
					bsonType: ["int", "long", "double"],
					minimum: 1,
				},
				tokenEncoding: { enum: ["cl100k_base", "o200k_base"] },
				headers,
				headersEnv: headers,
			},
		},
		affectsOutcome: { bsonType: "bool" },
		passScore: {
			bsonType: ["int", "long", "double"],
			minimum: 0,
			maximum: 100,
		},
		timeoutMs: {
			bsonType: ["int", "long", "double"],
			minimum: 1000,
			maximum: 300000,
		},
		maxInputTokens: { bsonType: ["int", "long", "double"], minimum: 1 },
		maxInputBytes: {
			bsonType: ["int", "long", "double"],
			minimum: 1024,
			maximum: 1048576,
		},
		resultFiles: {
			bsonType: "array",
			maxItems: 20,
			uniqueItems: true,
			items: text,
		},
	},
};
