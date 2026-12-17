import path from "node:path";
import { createHash } from "node:crypto";

type Block = Record<string, any>;
export type Event = {
	turn: number;
	compression?: string;
	previousTurn?: number;
	boundary?: number;
	request: string;
	returned: string;
	reason: string;
	source: string;
};
type Group = {
	kind: string;
	name: string;
	file: string;
	signature: string;
	events: Event[];
};
function canonical(v: unknown): unknown {
	if (Array.isArray(v)) return v.map(canonical);
	if (v && typeof v === "object")
		return Object.fromEntries(
			Object.entries(v)
				.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
				.map(([k, x]) => [k, canonical(x)]),
		);
	return v;
}
const readTools = new Set(["read_files", "read_file", "readfile", "read"]);
function explanation(text: string) {
	const cause =
		/(?:truncat(?:ed|ion)|clipp?ed|cropped|compact(?:ed|ion)|summari[sz](?:ed|ation)|summary|摘要|截断|裁剪|压缩)/i;
	const action =
		/(?:re-?read|read\b|retrieve|reopen|读取|重读|再读|重看|重新打开)/i;
	for (const clause of text.split(/[。！？!?\n]/)) {
		if (!action.test(clause)) continue;
		if (
			/(?:not |never |没有|未被|并非|不是).{0,20}(?:truncat|compact|summary|截断|裁剪|压缩|摘要)/i.test(
				clause,
			)
		)
			continue;
		const match = clause.match(cause);
		if (
			match &&
			/because|since|therefore|so\b|need to|due to|only have|由于|因为|因此|所以|需要|只能看到/i.test(
				clause,
			) &&
			!/summary\.[\w]+/i.test(clause)
		)
			return "上下文相关：" + match[0];
		if (
			!match &&
			/after (?:edit|modif)|verify (?:the )?changes|验证修改|核对修改|确认改动/i.test(
				clause,
			)
		)
			return "其他原因：核对修改";
	}
	return "证据不足";
}
export function analyze(messages: Block[], root = "", boundary?: number) {
	const groups = new Map<string, Group>(),
		results = new Map<string, Block>(),
		seen = new Set<string>();
	const blocks = (m: Block): Block[] =>
		Array.isArray(m.content)
			? m.content.filter((b: unknown) => b && typeof b === "object")
			: [];
	for (const m of messages)
		for (const b of blocks(m))
			if (b.type === "tool_result" && b.tool_use_id)
				results.set(b.tool_use_id, b);
	const record = (
		kind: string,
		name: string,
		file: string,
		signature: string,
		event: Event,
	) => {
		const key = JSON.stringify([kind, name, file, signature]);
		const group = groups.get(key) ?? {
			kind,
			name,
			file,
			signature,
			events: [],
		};
		group.events.push(event);
		groups.set(key, group);
	};
	let turn = 0,
		calls = 0;
	let total = 0;
	const lastRead = new Map<string, { index: number; turn: number }>();
	for (const [index, m] of messages.entries()) {
		if (m.role !== "assistant") continue;
		turn++;
		const notes: Array<[string, string]> = [];
		for (const b of blocks(m)) {
			if (["text", "thinking", "reasoning"].includes(b.type)) {
				const value = b.text ?? b.thinking ?? b.reasoning;
				if (typeof value === "string") notes.push([b.type, value]);
				continue;
			}
			if (
				b.type !== "tool_use" ||
				typeof b.name !== "string" ||
				(b.id && seen.has(b.id))
			)
				continue;
			if (b.id) seen.add(b.id);
			calls++;
			const name = b.name,
				input = b.input ?? {},
				result = results.get(b.id);
			const signature = createHash("sha256")
				.update(JSON.stringify(canonical(input)))
				.digest("hex");
			const reason = notes
				.map(([source, value]) => ({ source, reason: explanation(value) }))
				.find((x) => x.reason !== "证据不足");
			const event: Event = {
				turn,
				request: "—",
				returned: !result ? "缺结果" : result.is_error ? "失败" : "已返回",
				reason: reason?.reason ?? "证据不足",
				source: reason?.source ?? "—",
			};
			record("参数完全相同", name, "", signature, event);
			if (!readTools.has(name.toLowerCase())) continue;
			const targets = input.files ?? input.paths ?? [input];
			if (!Array.isArray(targets)) continue;
			const paths = new Map<string, Event>();
			for (const target of targets) {
				const raw =
					typeof target === "string"
						? target
						: (target?.path ?? target?.file_path ?? target?.filePath);
				if (typeof raw !== "string" || !raw) continue;
				const file = root
					? path.relative(root, path.resolve(root, raw))
					: path.normalize(raw);
				const entry = Array.isArray(result?.content)
					? result.content.find(
							(e: Block) =>
								typeof e?.query === "string" &&
								e.query.replace(/:\d+(?:-\d+)?$/, "") === raw,
						)
					: undefined;
				const ranged = [target, input].some(
					(v) =>
						v &&
						[
							"start_line",
							"end_line",
							"offset",
							"limit",
							"startLine",
							"endLine",
						].some((k) => v[k] != null),
				);
				const request = ranged
					? "指定区间"
					: name === "read_files"
						? "全文"
						: "范围未知";
				const output = String(entry?.result ?? "");
				const returned =
					result?.is_error || entry?.success === false
						? "失败"
						: !result
							? "缺结果"
							: /\[(?:output )?truncated|输出已截断|\.\.\. \(truncated/i.test(
										output,
									)
								? "截断"
								: entry?.complete === true && request === "全文"
									? "完整"
									: "完整性未知";
				const prior = paths.get(file);
				paths.set(file, {
					...event,
					request: prior && prior.request !== request ? "多个范围" : request,
					returned:
						prior && prior.returned !== returned ? "混合结果" : returned,
				});
			}
			for (const [file, read] of paths) {
				const key = JSON.stringify([name, file]);
				total++;
				const previous = lastRead.get(key);
				if (previous) {
					read.previousTurn = previous.turn;
					read.boundary = boundary;
					read.compression =
						boundary === undefined
							? "无法判定"
							: previous.index < boundary && index >= boundary
								? "压缩后再次读取"
								: "未跨越已知边界";
				}
				lastRead.set(key, { index, turn });
				record("同文件重读", name, file, "", read);
			}
		}
	}
	const repeats = total - lastRead.size;
	return {
		readStats: { total, repeats, rate: total ? repeats / total : null },
		calls,
		turns: turn,
		groups: [...groups.values()]
			.filter((g) => g.events.length > 1)
			.map((g) => ({
				...g,
				total: g.events.length,
				repeats: g.events.length - 1,
			})),
	};
}
