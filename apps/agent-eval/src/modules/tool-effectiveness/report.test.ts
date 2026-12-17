import { expect, test } from "bun:test";
import { createSessionCompactionState } from "@cline/core";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { toolReport } from "./report";

test("validate original session and mark only the first repeat per file across the boundary", async () => {
	const root = await mkdtemp(path.join(tmpdir(), "tool-report-"));
	try {
		const dir = path.join(root, "session/sessions/test");
		await mkdir(dir, { recursive: true });
		const read = (id: string, ...files: string[]) => ({
			role: "assistant" as const,
			content: [
				{ type: "tool_use" as const, name: "read_files", id, input: { files } },
			],
		});
		const prefix = [
			read("1", "a"),
			read("2", "a"),
			{ role: "user" as const, content: "continue" },
		];
		const messages = [
			...prefix,
			read("3", "a", "b"),
			{
				role: "user",
				content: [{ type: "tool_result", tool_use_id: "3", is_error: true }],
			},
			read("4", "a", "b"),
		];
		await writeFile(
			path.join(dir, "test.messages.json"),
			JSON.stringify({ sessionId: "test", messages }),
		);
		const file = path.join(dir, "test.compaction.json");
		const report = () => toolReport(root, "test");
		const state = createSessionCompactionState({
			sourceMessages: prefix as Parameters<
				typeof createSessionCompactionState
			>[0]["sourceMessages"],
			compactedMessages: [],
			conversationId: "test",
		});
		for (const invalid of [
			undefined,
			"{",
			JSON.stringify({ ...state, conversation_id: "other" }),
			JSON.stringify({ ...state, source_prefix_hash: "wrong" }),
			JSON.stringify({ ...state, source_message_count: 100 }),
		]) {
			if (invalid) await writeFile(file, invalid);
			const result = await report();
			expect(result.calls).toBe(4);
			expect(
				result.groups.find((g) => g.file === "a")?.events[2].compression,
			).toBe("无法判定");
		}
		for (const hash of [state.source_prefix_hash, undefined]) {
			await writeFile(
				file,
				JSON.stringify({ ...state, source_prefix_hash: hash }),
			);
			const result = await report();
			expect(result.boundary).toBe(3);
			const events = result.groups.find((g) => g.file === "a")!.events;
			expect(events.slice(1).map((e) => e.compression)).toEqual([
				"未跨越已知边界",
				"压缩后再次读取",
				"未跨越已知边界",
			]);
			expect(events[2]).toMatchObject({
				previousTurn: 2,
				turn: 3,
				boundary: 3,
				returned: "失败",
				reason: "证据不足",
			});
			expect(
				result.groups.find((g) => g.file === "b")?.events[1].compression,
			).toBe("未跨越已知边界");
		}
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
