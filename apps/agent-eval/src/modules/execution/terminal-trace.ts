import { writeSync } from "node:fs";

type Fields = Record<string, string | number | null | undefined>;

// Error messages from providers and tools can contain an entire request.
// Extract stable categories and codes, never the body of an arbitrary error.
export function errorFields(error: unknown): Fields {
	const message = error instanceof Error ? error.message : String(error);
	const code =
		/\b(ENOENT|EACCES|EPERM|ENOSPC|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE)\b/.exec(
			message,
		)?.[1];
	const http =
		/\b(?:HTTP(?:\/\d\.\d)?\s+|status(?: code)?[ :=]+)([45]\d\d)\b/i.exec(
			message,
		)?.[1];
	let reason = "execution_error";
	if (code) reason = "system_error";
	else if (http) reason = "http_error";
	else if (/timeout|timed out|超时/i.test(message)) reason = "timeout";
	else if (/abort|cancel|取消/i.test(message)) reason = "cancelled";
	else if (
		/credential|api key|unauthorized|environment variable .* is not set/i.test(
			message,
		)
	)
		reason = "credentials";
	else if (/worker 消息超过/.test(message)) reason = "worker_message_limit";
	else if (/执行进程退出/.test(message)) reason = "missing_worker_result";
	else if (/进程树清理失败/.test(message)) reason = "process_cleanup";
	return { reason, code, http };
}

export function terminalLine(stage: string, fields: Fields) {
	try {
		writeSync(
			2,
			"[agent-eval] " +
				JSON.stringify({ at: new Date().toISOString(), stage, ...fields }) +
				"\n",
		);
	} catch {
		/* A closed terminal must not change evaluation results. */
	}
}

export class TerminalTrace {
	private stage: string;
	private since = Date.now();
	private readonly started = this.since;
	private timer: ReturnType<typeof setInterval>;
	private activity: string | undefined;
	constructor(
		private readonly ids: Fields,
		stage = "case.start",
	) {
		this.stage = stage;
		terminalLine(this.stage, ids);
		this.timer = setInterval(
			() => this.note("waiting", { lastActivity: this.activity }),
			30000,
		);
		this.timer.unref();
	}
	progress(activity: string) {
		this.activity = activity;
	}
	bind(fields: Fields) {
		Object.assign(this.ids, fields);
	}
	note(event: string, fields: Fields = {}) {
		terminalLine(this.stage, {
			...this.ids,
			event,
			elapsedMs: Date.now() - this.since,
			...fields,
		});
	}
	next(stage: string, fields: Fields = {}) {
		if (stage === this.stage && !Object.keys(fields).length) return;
		const now = Date.now();
		terminalLine(stage, {
			...this.ids,
			previous: this.stage,
			previousMs: now - this.since,
			...fields,
		});
		this.stage = stage;
		this.since = now;
		this.timer.refresh();
		this.activity = undefined;
	}
	finish(status: string, error?: unknown) {
		clearInterval(this.timer);
		this.note("finished", {
			status,
			totalMs: Date.now() - this.started,
			...(error ? errorFields(error) : {}),
		});
	}
}
