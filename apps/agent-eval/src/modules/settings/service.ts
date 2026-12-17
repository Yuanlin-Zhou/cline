import { execFileSync } from "node:child_process";
import { isAbsolute } from "node:path";
import type { EvalDefaults } from "../../contracts/evaluation.js";
import { parseEvalSuite } from "../../contracts/schema.js";
import { validateWorkspacePaths } from "../execution/workspace-validation.js";
import { parseJudgeModel } from "../judging/config.js";
import type { RecordRepository } from "../records.js";

export class SettingsService {
	constructor(private records: RecordRepository) {}
	get() {
		return this.records.require<EvalDefaults>("settings", "default");
	}
	save(input: unknown) {
		const settings = parseEvalSuite({
			defaults: input,
			cases: [{ id: "settings", prompt: "settings" }],
		}).defaults;
		validateWorkspacePaths(
			{
				id: "settings",
				prompt: "settings",
				history: [],
				replayMode: "full-task",
			},
			settings,
		);
		if (settings.autoContext) validateContextRepository(settings.autoContext);
		this.records.put("settings", "default", settings);
		return settings;
	}
	getJudge() {
		return this.records.get("judge-settings", "default") ?? null;
	}
	saveJudge(input: unknown) {
		const model = parseJudgeModel(input);
		this.records.put("judge-settings", "default", model);
		return model;
	}
}

export function validateContextRepository({
	repository,
	baseCommit,
}: NonNullable<EvalDefaults["autoContext"]>) {
	if (!isAbsolute(repository))
		throw Error("请填写服务端本地 Git 仓库的绝对路径");
	try {
		execFileSync(
			"git",
			["-C", repository, "cat-file", "-e", baseCommit + "^{commit}"],
			{ stdio: "ignore", timeout: 5000 },
		);
	} catch {
		throw Error("本地仓库无法访问，或仓库中不存在指定提交");
	}
}
