import path from "node:path";
import { createDockerConsole } from "./service.js";
const consoleApp = await createDockerConsole(
	path.resolve(process.env.EVAL_DATA_DIR ?? ".eval-data", "docker"),
);
const server = Bun.serve({
	hostname: "127.0.0.1",
	port: Number(process.env.EVAL_PORT ?? 3130),
	maxRequestBodySize: 8 * 1024 * 1024,
	fetch(req) {
		const url = new URL(req.url);
		if (url.pathname === "/")
			return Response.redirect(new URL("/docker-eval/", url.origin));
		if (!url.pathname.startsWith("/docker-eval"))
			return new Response(null, { status: 404 });
		return consoleApp.handle(req);
	},
});
console.log("Agent Eval → " + server.url + "docker-eval/");
for (const signal of ["SIGINT", "SIGTERM"] as const)
	process.once(signal, async () => {
		await server.stop(true);
		await consoleApp.close();
	});
