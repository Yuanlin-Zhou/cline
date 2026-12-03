import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
	lstat,
	mkdir,
	readdir,
	readFile,
	realpath,
	writeFile,
} from "node:fs/promises";
import path from "node:path";
import { safeRelative } from "../grading/schema.js";
import type { EvidenceManifest, EvidenceRef } from "../grading/types.js";

export const CAPABILITIES = {
	requested: false,
	started: false,
	completed: false,
	approval: false,
};
export const sha256 = (data: string | Uint8Array) =>
	createHash("sha256").update(data).digest("hex");
export async function hashFile(file: string) {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(file)) hash.update(chunk);
	return hash.digest("hex");
}
export function manifest(): EvidenceManifest {
	return {
		version: 1,
		complete: true,
		eventsComplete: false,
		capabilities: { ...CAPABILITIES },
		issues: [],
		environment: {
			platform: process.platform,
			arch: process.arch,
			node: process.versions.node,
			bun: process.versions.bun,
			graderVersion: "1",
		},
		baseline: [],
		artifacts: [],
		refs: [],
		createdAt: new Date().toISOString(),
	};
}
export function redact(text: string, secrets: string[]) {
	for (const secret of secrets)
		if (secret) text = text.split(secret).join("[REDACTED]");
	return text;
}
export function redactValue<T>(value: T, secrets: string[]): T {
	if (typeof value === "string") return redact(value, secrets) as T;
	if (Array.isArray(value))
		return value.map((v) => redactValue(v, secrets)) as T;
	if (value && typeof value === "object")
		return Object.fromEntries(
			Object.entries(value).map(([k, v]) => [
				redact(k, secrets),
				redactValue(v, secrets),
			]),
		) as T;
	return value;
}
export async function saveEvidence(
	directory: string,
	data: string | Uint8Array,
	label: string,
	refs: EvidenceRef[],
	digest = sha256(data),
) {
	const id = randomUUID();
	const file = `evidence/blobs/${id}`;
	await mkdir(path.join(directory, "evidence/blobs"), { recursive: true });
	await writeFile(path.join(directory, file), data);
	refs.push({
		id,
		label,
		path: file,
		size: Buffer.byteLength(data),
		sha256: digest,
	});
	return id;
}
export async function readEvidence(
	directory: string,
	ref: EvidenceRef,
	maxBytes = 1024 * 1024,
) {
	if (!safeRelative(ref.path)) throw new Error("证据路径无效");
	const root = await realpath(directory);
	const target = await realpath(path.join(root, ref.path));
	const relative = path.relative(root, target);
	if (!safeRelative(relative)) throw new Error("证据路径越界");
	const stat = await lstat(target);
	if (!stat.isFile() || stat.size > maxBytes)
		throw new Error(`证据超过 ${maxBytes} 字节读取限制`);
	const bytes = await readFile(target);
	if (sha256(bytes) !== ref.sha256)
		throw new Error("证据摘要不一致，可能已修改");
	return bytes;
}
export type FileRecord = {
	path: string;
	hash: string;
	size: number;
	text?: string;
};
export type SnapshotTarget = {
	directory: string;
	output: "baseline" | "artifacts";
	evidence: EvidenceManifest;
	secrets: string[];
};
export const ignoredEntries = new Set([
	".git",
	"node_modules",
	".cline",
	".eval-data",
]);

export function excludedDirectory(root: string, dirs: string[]) {
	const key = (value: string) =>
		process.platform === "win32" ? value.toLowerCase() : value;
	const excluded = new Set(dirs.map((dir) => key(dir.replaceAll("\\", "/"))));
	return (file: string) =>
		excluded.has(key(path.relative(root, file).split(path.sep).join("/")));
}

// A full task produces both the legacy inventory and its frozen evidence from the same reads.
export async function* scanWorkspace(
	root: string,
	dirs: string[],
	inventory: boolean,
	archive?: SnapshotTarget,
	onProgress?: (files: number) => void,
): AsyncGenerator<FileRecord> {
	const excluded = excludedDirectory(root, dirs);
	let archiving = !!archive;
	let total = 0;
	let count = 0;
	let lastUpdate = 0;
	if (archive) archive.evidence[archive.output] = [];
	function incomplete(error: unknown) {
		if (!archiving || !archive) return;
		archiving = false;
		archive.evidence.complete = false;
		archive.evidence.issues.push(String(error));
	}
	async function* walk(folder: string): AsyncGenerator<FileRecord> {
		for (const entry of await readdir(folder, { withFileTypes: true })) {
			if (!inventory && !archiving) return;
			const absolute = path.join(folder, entry.name);
			if ((entry.isDirectory() || entry.isSymbolicLink()) && excluded(absolute))
				continue;
			const relative = path.relative(root, absolute);
			const name = relative.split(path.sep).join("/");
			if (archiving && archive?.secrets.some((s) => s && name.includes(s)))
				incomplete(new Error("文件路径含凭据，未归档"));
			if (entry.isSymbolicLink()) {
				incomplete(new Error(`证据包含符号链接：${name}`));
				continue;
			}
			if (ignoredEntries.has(entry.name)) continue;
			if (entry.isDirectory()) {
				yield* walk(absolute);
				continue;
			}
			if (!entry.isFile()) {
				incomplete(new Error(`不支持的文件类型：${name}`));
				continue;
			}
			const stat = await lstat(absolute);
			if (archiving && total + stat.size > 100 * 1024 * 1024)
				incomplete(new Error(`归档超过 100 MiB 容量，停止于：${name}`));
			const large = stat.size > 10 * 1024 * 1024;
			let bytes: Buffer | undefined;
			if (archiving || (inventory && !large)) {
				try {
					bytes = await readFile(absolute);
				} catch (error) {
					// Large files only need metadata for the legacy inventory.
					if (!inventory || !large) throw error;
					incomplete(error);
				}
			}
			const digest = bytes && sha256(bytes);
			if (archiving && archive && bytes && digest) {
				try {
					total += bytes.length;
					if (total > 100 * 1024 * 1024)
						throw Error(`归档超过 100 MiB 容量，停止于：${name}`);
					if (archive.secrets.some((s) => s && bytes.includes(Buffer.from(s))))
						throw Error(`文件含凭据，未归档：${name}`);
					const ref = await saveEvidence(
						archive.directory,
						bytes,
						`${archive.output}/${name}`,
						archive.evidence.refs,
						digest,
					);
					archive.evidence[archive.output].push({
						path: name,
						sha256: digest,
						size: bytes.length,
						ref,
					});
				} catch (error) {
					incomplete(error);
				}
			}
			count++;
			if (onProgress && Date.now() - lastUpdate >= 1000) {
				onProgress(count);
				lastUpdate = Date.now();
			}
			if (inventory)
				yield {
					path: relative,
					hash: large ? `large:${stat.size}:${stat.mtimeMs}` : digest!,
					size: large ? stat.size : bytes!.length,
					text:
						bytes && bytes.length <= 128 * 1024 && !bytes.includes(0)
							? bytes.toString("utf8")
							: undefined,
				};
		}
	}
	try {
		yield* walk(root);
		onProgress?.(count);
	} catch (error) {
		incomplete(error);
		if (inventory) throw error;
	}
}

export async function snapshot(
	workspace: string,
	directory: string,
	output: "baseline" | "artifacts",
	evidence: EvidenceManifest,
	secrets: string[],
	dirs: string[] = [],
	onProgress?: (files: number) => void,
) {
	for await (const _ of scanWorkspace(
		workspace,
		dirs,
		false,
		{ directory, output, evidence, secrets },
		onProgress,
	)) {
	}
}
export async function materialize(
	directory: string,
	destination: string,
	evidence: EvidenceManifest,
) {
	if (!evidence.complete) throw new Error("产物快照不完整，不能运行验收命令");
	for (const file of evidence.artifacts) {
		if (!safeRelative(file.path)) throw new Error("产物路径无效");
		const ref = evidence.refs.find((r) => r.id === file.ref);
		if (!ref) throw new Error("缺少文件证据引用");
		const bytes = await readEvidence(directory, ref, 100 * 1024 * 1024);
		const target = path.join(destination, file.path);
		await mkdir(path.dirname(target), { recursive: true });
		await writeFile(target, bytes);
	}
}
