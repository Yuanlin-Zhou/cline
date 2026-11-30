import { tokenCount } from "../execution/token-budget.js";
import type { JudgeModel } from "./types.js";
import { createTwoFilesPatch } from "diff";
import { readEvidence } from "../evidence/evidence.js";
import type { EvidenceManifest, FileEvidence } from "../grading/types.js";
import type { JudgeInput, JudgeSource } from "./types.js";

export async function appendReviewEvidence(
	directory: string,
	evidence: EvidenceManifest,
	input: JudgeInput,
	limit: number,
	model?: JudgeModel,
) {
	const refs = new Map(evidence.refs.map((r) => [r.id, r]));
	const before = new Map(evidence.baseline.map((f) => [f.path, f]));
	const after = new Map(evidence.artifacts.map((f) => [f.path, f]));
	const paths = [...new Set([...before.keys(), ...after.keys()])]
		.filter((p) => before.get(p)?.sha256 !== after.get(p)?.sha256)
		.sort();
	let remaining = limit - tokenCount(JSON.stringify(input), model) - 320;
	let omitted = 0;
	const add = (
		id: string,
		title: string,
		content: unknown,
		complete = true,
	) => {
		const source: JudgeSource = {
			id,
			title,
			content,
			completeness: complete ? "complete" : "partial",
		};
		const size = tokenCount(JSON.stringify(source), model) + 1;
		if (size > remaining) {
			omitted++;
			return false;
		}
		remaining -= size;
		input.sources.push(source);
		return true;
	};
	const index = paths.slice(0, 100).map((p) => ({
		path: p,
		change: !before.has(p) ? "added" : !after.has(p) ? "deleted" : "modified",
	}));
	while (
		!add(
			"review.changes",
			"工作区净修改",
			{
				changedFiles: paths.length,
				files: index,
				incompleteSnapshot: !evidence.complete,
				testCount: evidence.reviewTestRefs?.length ?? 0,
				omittedPaths: paths.length - index.length,
			},
			evidence.complete && index.length === paths.length,
		)
	) {
		if (!index.length) return false;
		index.pop();
		omitted--;
	}
	if (!evidence.reviewTestRefs?.length)
		input.limitations.push(
			"未配置平台复测。按实际修改、回复和产物核对要求，缺少单测本身不扣分。",
		);
	if (!evidence.complete)
		input.limitations.push(
			"工作区快照不完整，无法确认全部新增、删除或未变动文件",
		);
	for (const id of evidence.reviewTestRefs ?? []) {
		const ref = refs.get(id);
		if (!ref) throw Error("缺少平台复测证据");
		const record = JSON.parse(
			(await readEvidence(directory, ref)).toString("utf8"),
		);
		const key = record.file + "::" + record.test;
		add("review.test:" + key, "平台独立复测 · " + key, {
			group: record.group,
			executor: record.executor,
			results: record.results,
		});
		if (record.source)
			add("review.test-source:" + key, "冻结测试源码 · " + key, record.source);
	}
	async function content(file?: FileEvidence) {
		if (!file) return "";
		const ref = refs.get(file.ref);
		if (!ref) throw Error("缺少快照文件引用");
		if (file.size > 65536) return null;
		const bytes = await readEvidence(directory, ref, 65536);
		if (bytes.includes(0)) return null;
		try {
			return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		} catch {
			return null;
		}
	}
	for (const p of paths) {
		if (remaining < 256) {
			omitted++;
			continue;
		}
		const oldFile = before.get(p),
			newFile = after.get(p);
		const oldText = await content(oldFile),
			newText = await content(newFile);
		const patch =
			oldText !== null && newText !== null
				? createTwoFilesPatch(
						oldFile ? p : "/dev/null",
						newFile ? p : "/dev/null",
						oldText,
						newText,
						undefined,
						undefined,
						{ context: 3, maxEditLength: 512 },
					)
				: null;
		if (!patch) {
			add(
				"review.diff:" + p,
				"文件变动摘要 · " + p,
				{
					before: oldFile?.sha256,
					after: newFile?.sha256,
					reason: "二进制、大文件或差异计算超限",
				},
				false,
			);
			continue;
		}
		const length = Math.min(
			8192,
			Math.max(0, Math.floor((remaining - 200) / 4)),
		);
		add(
			"review.diff:" + p,
			"文件修改 · " + p,
			{
				patch: patch.slice(0, length),
				omittedCharacters: Math.max(0, patch.length - length),
			},
			patch.length <= length && evidence.complete,
		);
	}
	if (omitted) input.limitations.push(`送审预算限制，省略 ${omitted} 项材料`);
	return true;
}
