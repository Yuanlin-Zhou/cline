import type { Database } from "bun:sqlite";
import type { DockerTask } from "../infrastructure/docker/task.js";

export const maxConcurrency = 4;

export type RunSnapshot = {
	caseId: string;
	agentId: string;
	caseRevision: number;
	agentRevision: number;
	judgeAgent?: { id: string; revision: number; name: string };
	task: DockerTask;
	imageReference?: string;
};
export type RunRow = {
	id: string;
	caseName: string;
	agentName: string;
	createdAt: string;
	status: string;
	durationMs: number | null;
	batchId: string | null;
	round: number | null;
	itemId: string | null;
	attempt: number | null;
	stage: string | null;
};
type Batch = {
	id: string;
	name: string;
	note: string;
	agentName: string;
	createdAt: string;
	rounds: number;
	concurrency: number;
	policy: DockerTask["policy"] | null;
};

export function batchStore(sql: Database) {
	sql.exec(`CREATE TABLE IF NOT EXISTS batches (
		id TEXT PRIMARY KEY, name TEXT NOT NULL, note TEXT NOT NULL, agentName TEXT NOT NULL,
		createdAt TEXT NOT NULL, rounds INTEGER NOT NULL, concurrency INTEGER NOT NULL, policy TEXT
	)`);
	const columns = new Set(
		(sql.query("PRAGMA table_info(runs)").all() as { name: string }[]).map(
			({ name }) => name,
		),
	);
	for (const [name, type] of [
		["batchId", "TEXT"],
		["itemId", "TEXT"],
		["round", "INTEGER"],
		["attempt", "INTEGER"],
		["stage", "TEXT"],
	]) {
		if (!columns.has(name))
			sql.exec("ALTER TABLE runs ADD COLUMN " + name + " " + type);
	}
	sql.exec(
		"CREATE INDEX IF NOT EXISTS docker_run_batch ON runs(batchId, itemId, attempt)",
	);
	const insertRun = sql.query(`INSERT INTO runs
		(id, caseName, agentName, createdAt, status, durationMs, snapshot, batchId, itemId, round, attempt)
		VALUES (?, ?, ?, ?, 'queued', NULL, ?, ?, ?, ?, ?)`);
	const getBatch = sql.query<Batch, [string]>(
		"SELECT * FROM batches WHERE id=?",
	);
	const listBatches = sql.query<Batch, []>("SELECT * FROM batches");
	const rowFields =
		"id, caseName, agentName, createdAt, status, durationMs, batchId, itemId, round, attempt, stage";
	const detailRows = sql.query<RunRow, [string]>(
		`SELECT ${rowFields} FROM runs WHERE batchId=? ORDER BY round, rowid`,
	);
	const oldRows = sql.query<RunRow, []>(
		`SELECT ${rowFields} FROM runs WHERE batchId IS NULL ORDER BY rowid DESC`,
	);
	const oldRow = sql.query<RunRow, [string]>(
		`SELECT ${rowFields} FROM runs WHERE batchId IS NULL AND id=?`,
	);
	const pending = sql.query<RunRow & { snapshot: string }, []>(`
		SELECT pending.* FROM runs pending LEFT JOIN batches b ON b.id=pending.batchId
		WHERE pending.status='queued' AND (
			(pending.batchId IS NULL AND NOT EXISTS (SELECT 1 FROM runs WHERE batchId IS NULL AND status='running'))
			OR (pending.batchId IS NOT NULL AND
				(SELECT COUNT(*) FROM runs active WHERE active.batchId=pending.batchId AND active.status='running') < b.concurrency)
		) ORDER BY pending.rowid LIMIT 1`);
	function latestAttempts(rows: RunRow[]) {
		const items = new Map<string, RunRow[]>();
		for (const row of rows) {
			const key = row.itemId ?? row.id;
			const attempts = items.get(key) ?? [];
			attempts.push(row);
			items.set(key, attempts);
		}
		return [...items.values()].map((attempts) => ({
			...attempts.at(-1)!,
			attempts,
		}));
	}
	function legacy(r: RunRow): Batch {
		return {
			id: r.id,
			name: r.caseName,
			note: "单次运行",
			agentName: r.agentName,
			createdAt: r.createdAt,
			rounds: 1,
			concurrency: 1,
			policy: null,
		};
	}
	function summary(batch: Batch, items: RunRow[]) {
		const counts: Record<string, number> = {};
		for (const item of items)
			counts[item.status] = (counts[item.status] ?? 0) + 1;
		const running = counts.running ?? 0,
			queued = counts.queued ?? 0;
		const status = running
			? "running"
			: queued
				? "queued"
				: counts.interrupted
					? "interrupted"
					: counts.cancelled
						? "cancelled"
						: "completed";
		return {
			...batch,
			status,
			counts,
			total: items.length,
			finished: items.length - running - queued,
			caseCount: items.length / batch.rounds,
		};
	}
	return {
		pending: () => pending.get(),
		has: (id: string) => !!getBatch.get(id),
		insertRun,
		create: sql.transaction(
			(
				batch: Batch,
				cases: { caseName: string; agentName: string; snapshot: RunSnapshot }[],
			) => {
				if (getBatch.get(batch.id)) return;
				sql.run("INSERT INTO batches VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
					batch.id,
					batch.name,
					batch.note,
					batch.agentName,
					batch.createdAt,
					batch.rounds,
					batch.concurrency,
					batch.policy ?? null,
				]);
				for (let round = 1; round <= batch.rounds; round++) {
					for (const { caseName, agentName, snapshot } of cases) {
						const id = crypto.randomUUID();
						insertRun.run(
							id,
							caseName,
							agentName,
							batch.createdAt,
							JSON.stringify(snapshot),
							batch.id,
							id,
							round,
							1,
						);
					}
				}
			},
		),
		list() {
			const batchRows = sql
				.query<
					RunRow,
					[]
				>(`SELECT ${rowFields} FROM runs WHERE batchId IS NOT NULL
				AND id IN (SELECT id FROM (SELECT id, row_number() OVER (PARTITION BY batchId,itemId ORDER BY attempt DESC) AS position
				FROM runs WHERE batchId IS NOT NULL) WHERE position=1)`)
				.all();
			const groups = new Map<string, RunRow[]>();
			for (const item of batchRows) {
				const rows = groups.get(item.batchId!) ?? [];
				rows.push(item);
				groups.set(item.batchId!, rows);
			}
			return [
				...listBatches.all().map((b) => summary(b, groups.get(b.id) ?? [])),
				...oldRows.all().map((r) => summary(legacy(r), [r])),
			].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
		},
		detail(id: string) {
			const batch = getBatch.get(id);
			if (batch) {
				const items = latestAttempts(detailRows.all(id));
				return { ...summary(batch, items), items, legacy: false };
			}
			const run = oldRow.get(id);
			return run
				? {
						...summary(legacy(run), [run]),
						items: latestAttempts([run]),
						legacy: true,
					}
				: null;
		},
	};
}
