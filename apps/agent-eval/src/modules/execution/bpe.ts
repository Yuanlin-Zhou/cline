import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { TokenEncoding } from "../../contracts/token-window.js";

const contraction = "'(?:[sSdDmMtT]|[lL][lL]|[vV][eE]|[rR][eE])";
const patterns = {
	cl100k_base: new RegExp(
		String.raw`${contraction}|[^\r\n\p{L}\p{N}]?\p{L}+|\p{N}{1,3}| ?[^\s\p{L}\p{N}]+[\r\n]*|\s+$|\s*[\r\n]|\s+(?!\S)|\s`,
		"gu",
	),
	o200k_base: new RegExp(
		String.raw`[^\r\n\p{L}\p{N}]?[\p{Lu}\p{Lt}\p{Lm}\p{Lo}\p{M}]*[\p{Ll}\p{Lm}\p{Lo}\p{M}]+(?:${contraction})?|[^\r\n\p{L}\p{N}]?[\p{Lu}\p{Lt}\p{Lm}\p{Lo}\p{M}]+[\p{Ll}\p{Lm}\p{Lo}\p{M}]*(?:${contraction})?|\p{N}{1,3}| ?[^\s\p{L}\p{N}]+[\r\n/]*|\s*[\r\n]+|\s+(?!\S)|\s+`,
		"gu",
	),
};
const tables = new Map<TokenEncoding, Map<string, number>>();
function ranksFor(encoding: TokenEncoding) {
	let ranks = tables.get(encoding);
	if (ranks) return ranks;
	const url = new URL(
		`../../../resources/token-encodings/${encoding}.tiktoken.gz`,
		import.meta.url,
	);
	const data = gunzipSync(readFileSync(url)).toString("ascii");
	ranks = new Map();
	for (const line of data.trimEnd().split("\n")) {
		const [base64, rank] = line.split(" ");
		ranks.set(Buffer.from(base64, "base64").toString("latin1"), Number(rank));
	}
	tables.set(encoding, ranks);
	return ranks;
}

// Merge adjacent symbols in vocabulary rank order. Positions form a linked
// list so merges in long uninterrupted words never shift the remaining text.
function countPiece(bytes: string, ranks: Map<string, number>) {
	if (ranks.has(bytes)) return 1;
	const n = bytes.length;
	const next = Int32Array.from({ length: n + 1 }, (_, i) => i + 1);
	const prev = Int32Array.from({ length: n + 1 }, (_, i) => i - 1);
	const candidates = new Map<number, number[]>();
	const schedule = (i: number) => {
		if (i < 0 || next[i] >= n) return;
		const rank = ranks.get(bytes.slice(i, next[next[i]]));
		if (rank === undefined) return;
		const starts = candidates.get(rank);
		if (starts) starts.push(i);
		else candidates.set(rank, [i]);
	};
	for (let i = 0; i < n - 1; i++) schedule(i);
	let count = n;
	while (candidates.size) {
		let lowest = Infinity;
		for (const rank of candidates.keys()) if (rank < lowest) lowest = rank;
		const starts = candidates.get(lowest)!;
		candidates.delete(lowest);
		for (const i of starts.sort((a, b) => a - b)) {
			const j = next[i];
			if (j < 0 || j >= n || ranks.get(bytes.slice(i, next[j])) !== lowest)
				continue;
			next[i] = next[j];
			prev[next[i]] = i;
			next[j] = -1;
			count--;
			schedule(prev[i]);
			schedule(i);
		}
	}
	return count;
}

export function countEncodedTokens(text: string, encoding: TokenEncoding) {
	const ranks = ranksFor(encoding);
	let count = 0;
	for (const [piece] of text.matchAll(patterns[encoding])) {
		count += countPiece(Buffer.from(piece).toString("latin1"), ranks);
	}
	return count;
}
