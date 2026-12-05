import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { batchStore } from "./batches.js";

test("legacy rows remain readable and batches respect concurrency and attempt history", () => {
	using sql = new Database(":memory:");
	sql.exec(
		"CREATE TABLE runs(id TEXT PRIMARY KEY, caseName TEXT, agentName TEXT, createdAt TEXT, status TEXT, durationMs INTEGER, snapshot TEXT NOT NULL)",
	);
	const createdAt = "2026-12-05T00:00:00.000Z";
	sql.run(
		"INSERT INTO runs VALUES ('legacy', '旧案例', 'CLI', ?, 'passed', 1, '{}')",
		[createdAt],
	);
	const store = batchStore(sql);
	expect(store.detail("legacy")).toMatchObject({
		legacy: true,
		status: "completed",
		counts: { passed: 1 },
	});
	const snapshot = {
		caseId: "case",
		caseRevision: 1,
		agentId: "agent",
		agentRevision: 1,
		task: {
			image: "test",
			repoPath: "/repo",
			issue: "case",
			failToPass: "exit 1",
			passToPass: "exit 0",
			agent: { install: "true", model: "model" },
		},
	};
	const batch = {
		id: "batch",
		name: "两轮",
		agentName: "CLI",
		note: "",
		createdAt,
		rounds: 2,
		concurrency: 1,
		policy: null,
	};
	store.create(batch, [{ caseName: "案例", agentName: "CLI", snapshot }]);
	store.create(batch, [{ caseName: "案例", agentName: "CLI", snapshot }]);
	expect(store.detail("batch")?.total).toBe(2);
	const first = store.pending()!;
	sql.run("UPDATE runs SET status='running' WHERE id=?", [first.id]);
	expect(store.pending()).toBeNull();
	sql.run("UPDATE runs SET status='failed' WHERE id=?", [first.id]);
	const second = store.pending()!;
	expect(second.round).toBe(2);
	sql.run("UPDATE runs SET status='passed' WHERE id=?", [second.id]);
	store.insertRun.run(
		"retry",
		first.caseName,
		first.agentName,
		createdAt,
		first.snapshot,
		first.batchId,
		first.itemId,
		first.round,
		2,
	);
	expect(store.list().find(({ id }) => id === "batch")).toMatchObject({
		total: 2,
		finished: 1,
		counts: { queued: 1, passed: 1 },
	});
	expect(
		store.detail("batch")?.items[0].attempts.map(({ status }) => status),
	).toEqual(["failed", "queued"]);
});
