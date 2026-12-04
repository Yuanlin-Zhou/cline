import { terminalLine, errorFields } from "../execution/terminal-trace.js";
import path from "node:path";
import type { ExecutionUpdate } from "../../contracts/activity.js";
import type { Run, RunItem } from "../../contracts/catalog.js";
import type { EvalCaseResult } from "../../contracts/evaluation.js";
import { runIsolated } from "../grading/run.js";
import type { QueueRepository } from "./ports.js";

export type Executor = (
	item: RunItem,
	onText: (text: string) => void,
	signal: AbortSignal,
	onUpdate?: (update: ExecutionUpdate) => void,
) => Promise<EvalCaseResult>;
export function makeExecutor(store: QueueRepository): Executor {
	return async (item, onText, signal, onUpdate) =>
		runIsolated({
			definition:
				item.snapshot.definition.replayMode === "full-task" &&
				!item.snapshot.definition.fullTaskRuntime
					? {
							...item.snapshot.definition,
							fullTaskRuntime: {
								promptPreset: "legacy-eval",
								compaction: { enabled: false },
							},
						}
					: item.snapshot.definition,
			defaults: item.snapshot.defaults,
			verifierSnapshots: item.verifierSnapshots ?? [],
			directory: path.join(store.directory, "runs", item.runId, item.id),
			itemId: item.id,
			runId: item.runId,
			round: item.round,
			signal,
			onText,
			onUpdate,
		});
}
export class EvalQueue {
	private draining = false;
	private scheduled = false;
	private controllers = new Map<string, AbortController>();
	constructor(
		readonly store: QueueRepository,
		private execute: Executor = makeExecutor(store),
	) {}
	kick() {
		if (!this.draining && !this.scheduled) {
			this.scheduled = true;
			setTimeout(() => {
				this.scheduled = false;
				void this.drain().catch((error) =>
					console.error("Evaluation queue:", error),
				);
			}, 0);
		}
	}
	cancel(runId: string) {
		const run = this.store.require<Run>("run", runId);
		if (!["queued", "running"].includes(run.status)) return;
		terminalLine("batch.cancel", { runId });
		run.status = "cancelled";
		this.store.put("run", runId, run);
		this.controllers.get(runId)?.abort();
		for (const id of this.store.itemIds(runId, "queued")) {
			const item = this.store.require<RunItem>("item", id);
			item.status = "cancelled";
			item.endedAt = new Date().toISOString();
			this.store.put("item", item.id, item);
			terminalLine("queue.saved", {
				runId,
				itemId: id,
				round: item.round,
				status: "cancelled",
				previous: "queued",
			});
		}
		if (!this.controllers.has(runId)) {
			run.endedAt = new Date().toISOString();
			this.store.put("run", runId, run);
			terminalLine("batch.finished", { runId, status: run.status });
		}
	}
	async idle() {
		while (this.draining || this.scheduled)
			await new Promise((resolve) => setTimeout(resolve, 10));
	}
	private async drain() {
		this.draining = true;
		try {
			while (true) {
				const run = this.store
					.list<Run>("run")
					.find((r) => r.status === "queued");
				if (!run) break;
				terminalLine("batch.start", {
					runId: run.id,
					concurrency: run.concurrency,
				});
				run.status = "running";
				this.store.put("run", run.id, run);
				const controller = new AbortController();
				this.controllers.set(run.id, controller);

				// Finish the whole batch before starting the next repetition.
				for (
					let round = 1;
					round <= (run.repeatCount ?? 1) && !controller.signal.aborted;
					round++
				) {
					const pending = this.store.itemIds(run.id, "queued", round);
					let next = 0;
					await Promise.all(
						Array.from(
							{ length: Math.min(run.concurrency, pending.length) },
							async () => {
								while (!controller.signal.aborted) {
									const id = pending[next++];
									if (!id) break;
									const item = this.store.require<RunItem>("item", id);
									const ids = {
										runId: run.id,
										itemId: item.id,
										caseId: item.snapshot.definition.id,
										round,
									};
									terminalLine("queue.dispatch", ids);
									item.status = "running";
									item.startedAt = new Date().toISOString();
									this.store.progress(item);
									let timer: ReturnType<typeof setTimeout> | undefined;
									const flush = () => {
										clearTimeout(timer);
										timer = undefined;
										if (["queued", "running"].includes(item.status))
											this.store.progress(item);
										else this.store.put("item", item.id, item);
									};
									const schedule = () => {
										timer ??= setTimeout(flush, 250);
									};
									const update = (value: ExecutionUpdate) => {
										if (value.workspace) item.workspace = value.workspace;
										if (value.phase) item.phase = value.phase;
										if (value.sessionId) item.sessionId = value.sessionId;
										if (value.activity) {
											item.activity = value.activity;
											item.lastActivityAt = value.activity.at;
											const recent = (item.activities ??= []);
											const last = recent.at(-1);
											if (
												last?.type === value.activity.type &&
												last?.stage === value.activity.stage &&
												last?.iteration === value.activity.iteration &&
												last?.toolName === value.activity.toolName
											)
												recent[recent.length - 1] = value.activity;
											else recent.push(value.activity);
											item.activities = recent.slice(-30);
										}
										if (value.phase || value.workspace || value.sessionId)
											flush();
										else schedule();
									};
									try {
										const result = await this.execute(
											item,
											(text) => {
												item.text = (item.text + text).slice(-200000);
												item.lastActivityAt = new Date().toISOString();
												schedule();
											},
											controller.signal,
											update,
										);
										item.result = result;
										item.status = controller.signal.aborted
											? "cancelled"
											: result.status;
									} catch (error) {
										item.status = controller.signal.aborted
											? "cancelled"
											: "error";
										item.error =
											error instanceof Error ? error.message : String(error);
									}
									item.endedAt = new Date().toISOString();
									terminalLine("queue.save", {
										...ids,
										status: item.status,
										...(item.error ? errorFields(item.error) : {}),
									});
									flush();
									terminalLine("queue.saved", { ...ids, status: item.status });
								}
							},
						),
					);
				}
				run.status = controller.signal.aborted ? "cancelled" : "completed";
				run.endedAt = new Date().toISOString();
				this.store.put("run", run.id, run);
				terminalLine("batch.finished", { runId: run.id, status: run.status });
				this.controllers.delete(run.id);
			}
		} finally {
			this.draining = false;
		}
	}
}
