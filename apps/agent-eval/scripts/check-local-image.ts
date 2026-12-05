import { checkLocalImage } from "../src/infrastructure/docker/local-image.js";

const args = process.argv.slice(2);
if (args.length !== 1) {
	console.error("Usage: bun run docker:check-image <image>");
	process.exitCode = 2;
} else {
	const result = await checkLocalImage(args[0]);
	console.log(JSON.stringify(result));
	process.exitCode = result.status === "ready" ? 0 : 1;
}
