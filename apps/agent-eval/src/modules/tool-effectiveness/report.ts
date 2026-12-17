import {
	parseSessionCompactionState,
	projectSessionCompactionState,
} from "@cline/core";
import { open } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { readSessionInput } from "../grading/session-input.js";
import { analyze } from "./analyze.js";

export async function readBoundary(
	dir: string,
	id: string,
	messages: unknown[],
	limit: number,
) {
	const handle = await open(
		path.join(dir, id + ".compaction.json"),
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	);
	try {
		const stat = await handle.stat();
		if (!stat.isFile() || stat.size > limit) return;
		const bytes = await handle.readFile();
		if (bytes.length !== stat.size) return;
		const state = parseSessionCompactionState(
			JSON.parse(bytes.toString("utf8")),
		);
		if (
			!state ||
			(state.conversation_id && state.conversation_id !== id) ||
			!state.source_message_count
		)
			return;
		// The SDK checks the original prefix hash or the legacy last-message key.
		if (projectSessionCompactionState(state, messages as typeof state.messages))
			return state.source_message_count;
	} finally {
		await handle.close();
	}
}

export async function toolReport(directory: string, id: string, root?: string) {
	let boundary: number | undefined;
	let issue = "压缩记录或原始消息未通过校验。";
	const session = await readSessionInput(
		directory,
		id,
		false,
		[],
		undefined,
		async (messages, dir, limit) => {
			try {
				boundary = await readBoundary(dir, id, messages, limit);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT")
					issue = "会话目录中没有 compaction.json。";
			}
		},
	);
	if (!boundary) session.issues.push(issue);
	const { readStats, ...analysis } = analyze(session.messages, root, boundary);
	const report: { boundary?: number | null; readStats?: typeof readStats } = {
		boundary: boundary ?? null,
		readStats: session.status === "ready" ? readStats : undefined,
	};
	return {
		...report,
		status: session.status,
		issues: session.issues,
		...analysis,
	};
}
