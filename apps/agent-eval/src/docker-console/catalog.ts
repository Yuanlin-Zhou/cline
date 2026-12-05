import type { Database } from "bun:sqlite";
import type { Collection, MongoClient } from "mongodb";
import type { JudgeConfig } from "../infrastructure/docker/patch-judge.js";
import type { DockerTask } from "../infrastructure/docker/task.js";

export type CaseConfig = Omit<DockerTask, "agent"> & {
	name: string;
	module?: string;
	agentId?: string;
	judgeAgentId?: string;
	judgeThreshold?: number;
	tags?: string[];
};
export type AgentConfig = DockerTask["agent"] & { name: string };
export type JudgeAgentConfig = AgentConfig | (JudgeConfig & { name: string });
export type Kind = "cases" | "agents" | "judges";
export type Entry = {
	id: string;
	revision: number;
	value: CaseConfig | AgentConfig | JudgeAgentConfig;
};

export async function catalog(sql: Database, mode: string) {
	let client: MongoClient | undefined;
	let collection: Collection<Entry & { kind: Kind; _id: string }> | undefined;
	if (mode === "mongodb") {
		if (!process.env.EVAL_MONGODB_URI)
			throw Error("EVAL_MONGODB_URI is required");
		const { MongoClient } = await import("mongodb");
		client = new MongoClient(process.env.EVAL_MONGODB_URI, {
			serverSelectionTimeoutMS: 5000,
		});
		await client.connect();
		collection = client
			.db(process.env.EVAL_MONGODB_DATABASE || "agent_eval")
			.collection(
				process.env.EVAL_DOCKER_COLLECTION || "agent_eval_docker_catalog",
			);
	} else if (mode !== "sqlite") throw Error("Unsupported catalog storage");
	sql.exec(
		"CREATE TABLE IF NOT EXISTS catalog (id TEXT PRIMARY KEY, kind TEXT NOT NULL, revision INTEGER NOT NULL, value TEXT NOT NULL)",
	);
	return {
		async get(kind: Kind, id: string): Promise<Entry | null> {
			if (collection)
				return collection.findOne(
					{ _id: id, kind },
					{ projection: { _id: 0, kind: 0 } },
				);
			const row = sql
				.query("SELECT id,revision,value FROM catalog WHERE kind=? AND id=?")
				.get(kind, id) as {
				id: string;
				revision: number;
				value: string;
			} | null;
			return row && { ...row, value: JSON.parse(row.value) };
		},
		async list(kind: Kind) {
			const fields = [
				"name",
				"image",
				"model",
				"module",
				"tags",
				"policy",
				"adapter",
				"env",
				"agentId",
				"judgeAgentId",
			] as const;
			if (collection)
				return collection
					.find(
						{ kind },
						{
							projection: {
								_id: 0,
								id: 1,
								revision: 1,
								...Object.fromEntries(
									[...fields].map((field) => ["value." + field, 1]),
								),
							},
						},
					)
					.toArray();
			const rows = sql
				.query(
					"SELECT id, revision, value FROM catalog WHERE kind=? ORDER BY rowid",
				)
				.all(kind) as { id: string; revision: number; value: string }[];
			return rows.map(({ value, ...row }) => {
				const record = JSON.parse(value);
				return {
					...row,
					value: {
						...Object.fromEntries(
							fields.map((field) => [field, record[field]]),
						),
					},
				};
			});
		},
		async insertCases(entries: Entry[]) {
			if (collection) {
				if (!entries.length || !client) return;
				await client.withSession(async (session) =>
					session.withTransaction(async () => {
						await collection.insertMany(
							entries.map((entry) => ({
								...entry,
								_id: entry.id,
								kind: "cases",
							})),
							{ session },
						);
					}),
				);
				return;
			}
			sql.transaction(() => {
				const insert = sql.query(
					"INSERT INTO catalog VALUES(?, 'cases', 1, ?)",
				);
				for (const entry of entries)
					insert.run(entry.id, JSON.stringify(entry.value));
			})();
		},
		async save(
			kind: Kind,
			id: string,
			revision: number,
			value: Entry["value"],
		) {
			if (collection) {
				if (revision === 0)
					await collection.insertOne({ _id: id, id, kind, revision: 1, value });
				else if (
					!(
						await collection.updateOne(
							{ _id: id, kind, revision },
							{ $set: { value }, $inc: { revision: 1 } },
						)
					).matchedCount
				)
					throw Error("配置已变更，请刷新后再保存");
			} else if (!revision)
				sql.run("INSERT INTO catalog VALUES(?,?,1,?)", [
					id,
					kind,
					JSON.stringify(value),
				]);
			else if (
				!sql
					.query(
						"UPDATE catalog SET value=?,revision=revision+1 WHERE kind=? AND id=? AND revision=?",
					)
					.run(JSON.stringify(value), kind, id, revision).changes
			)
				throw Error("配置已变更，请刷新后再保存");
			return { id, revision: revision + 1, value };
		},
		close: async () => {
			await client?.close();
		},
	};
}
