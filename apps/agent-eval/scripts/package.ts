import { cp, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = path.resolve(projectRoot, "../..");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const releaseRoot = path.join(projectRoot, "release", stamp);
const packageRoot = path.join(releaseRoot, "package");
const withCline = process.argv.includes("--with-cline");
const vendor = path.join(packageRoot, "vendor");

async function pack(cwd: string, destination: string): Promise<void> {
	const result = Bun.spawn(
		[
			process.execPath,
			"pm",
			"pack",
			"--ignore-scripts",
			"--quiet",
			"--destination",
			destination,
		],
		{ cwd, stdout: "inherit", stderr: "inherit" },
	);
	if ((await result.exited) !== 0) throw new Error(`Packing failed: ${cwd}`);
}

await mkdir(withCline ? vendor : packageRoot, { recursive: true });
const compile = Bun.spawn(
	[
		process.execPath,
		"run",
		"tsc",
		"--noCheck",
		"--outDir",
		path.join(packageRoot, "dist"),
	],
	{ cwd: projectRoot, stdout: "inherit", stderr: "inherit" },
);
if ((await compile.exited) !== 0) throw Error("Release compilation failed");
await cp(
	path.join(projectRoot, "dist/web"),
	path.join(packageRoot, "dist/web"),
	{ recursive: true },
);
await cp(
	path.join(projectRoot, "examples"),
	path.join(packageRoot, "examples"),
	{ recursive: true },
);
await cp(
	path.join(projectRoot, "README.release.md"),
	path.join(packageRoot, "README.md"),
);
await cp(path.join(repoRoot, "LICENSE"), path.join(packageRoot, "LICENSE"));

const overrides: Record<string, string> = {};
for (const name of withCline
	? ["shared", "llms", "agents", "core", "sdk"]
	: []) {
	const sdkRoot = path.join(repoRoot, "sdk/packages", name);
	const manifest = JSON.parse(
		await readFile(path.join(sdkRoot, "package.json"), "utf8"),
	);
	await stat(path.join(sdkRoot, "dist/index.js"));
	await pack(sdkRoot, vendor);
	overrides[manifest.name] =
		`file:vendor/cline-${name}-${manifest.version}.tgz`;
}

await cp(
	path.join(projectRoot, "resources"),
	path.join(packageRoot, "resources"),
	{ recursive: true },
);

const examplePath = path.join(packageRoot, "examples/basic.json");
const example = JSON.parse(await readFile(examplePath, "utf8"));
example.defaults.cwd = ".";
await writeFile(examplePath, `${JSON.stringify(example, null, 2)}\n`);
await writeFile(
	path.join(packageRoot, "package.json"),
	`${JSON.stringify(
		{
			name: "cline-agent-eval",
			version: "0.0.0",
			private: true,
			type: "module",
			packageManager: "bun@1.3.13",
			engines: { node: ">=22", bun: "1.3.13" },
			workspaces: [],
			scripts: {
				start: "bun dist/cli/index.js",
				eval: "bun dist/cli/index.js",
				web: "bun dist/api/server.js",
				"docker:task": "bun dist/cli/docker-task.js",
			},
			dependencies: {
				...overrides,
				mongodb: "6.21.0",
				diff: "8.0.4",
			},
			overrides,
			files: [
				"resources",
				"dist",
				"examples",
				"vendor",
				"README.md",
				"LICENSE",
			],
		},
		null,
		2,
	)}\n`,
);
await pack(packageRoot, releaseRoot);
console.log(`Release directory: ${releaseRoot}`);
