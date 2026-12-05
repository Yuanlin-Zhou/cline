import { copyFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dir, "..");
await Promise.all(
	["app.js", "styles.css", "console.html.txt"].map((name) =>
		copyFile(
			path.join(root, "src/docker-console", name),
			path.join(root, "dist/docker-console", name),
		),
	),
);
