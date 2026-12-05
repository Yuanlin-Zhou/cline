import { mkdir, writeFile, copyFile } from "node:fs/promises";
import path from "node:path";
const root = path.resolve(import.meta.dir, "..");
const out = path.join(root, "dist/standalone/docker-console");
await mkdir(out, { recursive: true });
const build = await Bun.build({
	entrypoints: [path.join(root, "src/docker-console/main.ts")],
	outdir: out,
	target: "bun",
	external: ["mongodb"],
	naming: "server.js",
});
if (!build.success)
	throw new AggregateError(build.logs, "Docker console build failed");
await writeFile(
	path.join(out, "package.json"),
	JSON.stringify(
		{
			name: "agent-eval-docker-console",
			private: true,
			type: "module",
			scripts: { start: "bun server.js" },
			optionalDependencies: { mongodb: "6.21.0" },
		},
		null,
		2,
	),
);
const cli = await Bun.build({
	entrypoints: [path.join(root, "scripts/run-docker-task.ts")],
	outdir: out,
	target: "bun",
	naming: "task.js",
});
if (!cli.success)
	throw new AggregateError(cli.logs, "Docker task CLI build failed");
await copyFile(
	path.join(root, "docs/docker-console.md"),
	path.join(out, "README.md"),
);
console.log(out);
