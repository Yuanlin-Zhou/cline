import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export function calculateContext(input: unknown, signal?: AbortSignal): Promise<any> {
 const worker = fileURLToPath(new URL("../../../resources/context-evaluation/worker.py", import.meta.url));
 return new Promise((resolve, reject) => {
  const child = spawn(process.env.EVAL_CONTEXT_PYTHON || "python3", [worker], {stdio: ["pipe", "pipe", "pipe"], signal});
  let out = "", err = "", settled = false;
  const finish = (error?: Error, value?: unknown) => { if(settled) return; settled=true; clearTimeout(timer); error ? reject(error) : resolve(value); };
  const timer = setTimeout(() => { child.kill("SIGKILL"); finish(Error("上下文指标计算超时（120 秒）")); }, 120000);
  child.on("error", error => finish(error));
  child.stdout.on("data", bytes => {out += bytes; if(out.length > 32 * 1024 * 1024) {child.kill("SIGKILL"); finish(Error("指标输出超过限制"));}});
  child.stderr.on("data", bytes => {err = (err + bytes).slice(-4000);});
  child.stdin.on("error", () => {});
  child.on("close", code => {try { const result = JSON.parse(out); if(code || result.error) finish(Error(result.error || err || "计算失败")); else finish(undefined, result); } catch {finish(Error(err || "计算进程没有返回有效 JSON"));}});
  child.stdin.end(JSON.stringify(input));
 });
}
