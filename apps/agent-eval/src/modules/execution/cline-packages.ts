import { createRequire } from "node:module";

import { fileURLToPath } from "node:url";

const load = createRequire(import.meta.url);
type Packages = {
	"@cline/core": typeof import("@cline/core");
	"@cline/shared": typeof import("@cline/shared");
	"@cline/sdk": typeof import("@cline/sdk");
	"@cline/llms": typeof import("@cline/llms");
};

export function clinePackage<K extends keyof Packages>(name: K): Packages[K] {
	let entry: string;
	try {
		entry = fileURLToPath(import.meta.resolve(name));
	} catch (cause) {
		throw new Error(
			`此操作需要 Cline 适配器（缺少 ${name}）。请安装带 Cline 适配器的评测包。`,
			{ cause },
		);
	}
	return load(entry);
}
