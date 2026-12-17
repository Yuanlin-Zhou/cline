import {toolReport} from "../../modules/tool-effectiveness/report.js";
import path from "node:path";
import { mkdir, writeFile, rename } from "node:fs/promises";
import type { ApiContext } from "../context.js";
import type { RunItem } from "../../contracts/catalog.js";
import { json } from "../http/helpers.js";
import { readJsonBody } from "../http/json-body.js";
import { readSessionInput } from "../../modules/grading/session-input.js";
import { parseContextConfig } from "../../contracts/context-evaluation.js";
import { calculateContext } from "../../modules/context-evaluation/service.js";

export function contextEvaluationRoutes({store}: ApiContext) {
 const pending = new Set<string>();
 return async (request: Request, url: URL) => {
  const toolsMatch=url.pathname.match(/^\/api\/runs\/([^/]+)\/items\/([^/]+)\/tool-effectiveness$/);
  if(toolsMatch && request.method==="POST"){
   const [,run,id]=toolsMatch;
   const item=store.get<RunItem>("item",id);
   if(!item?.result || item.runId!==run)return json({error:"执行结果不存在"},404);
   const report=await toolReport(path.join(store.directory,"runs",run,id),item.result.sessionId,item.result.workspaceInfo?.path);
   const latest=store.get<RunItem>("item",id);
   if(!latest?.result)return json({error:"执行结果不存在"},404);
   latest.result.toolEffectiveness=report;store.put("item",id,latest);return json(report);
  }
  const match = url.pathname.match(/^\/api\/runs\/([^/]+)\/items\/([^/]+)\/context-evaluation$/);
  if (!match) return;
  const [,runId,itemId] = match;
  const item = store.get<RunItem>("item",itemId);
  if (!item || item.runId !== runId) return json({error:"执行记录不存在"},404);
  if (request.method === "GET") return json(item.result?.contextEvaluation ?? null);
  if (request.method !== "POST") return json({error:"不支持的方法"},405);
  if (["queued","running"].includes(item.status)) return json({error:"请等待执行结束"},409);
  if (pending.has(itemId)) return json({error:"该轨迹正在计算，请稍后查看"},409);
  pending.add(itemId);
  try {
   const body = await readJsonBody(request, 32 * 1024 * 1024);
   const config = parseContextConfig(body.config);
   const directory = path.join(store.directory,"runs",runId,itemId);
   let messages: unknown[], issues: string[];
   if (body.messages !== undefined) {
    if (!Array.isArray(body.messages)) throw Error("历史轨迹 messages 须为数组");
    messages = body.messages; issues = ["导入轨迹的完整性未验证；结果仅覆盖提供的工具返回。"];
   } else {
    const session = await readSessionInput(directory,item.result?.sessionId || item.sessionId || "");
    if (session.status !== "ready") throw Error(session.notice);
    messages = session.messages; issues = session.issues;
   }
   const result = await calculateContext({config,messages,issues,source:body.messages ? "imported-session" : "sdk-session"},request.signal);
   result.config = config;
   result.computedAt = new Date().toISOString();
   const output = path.join(directory,"context-evaluation");
   await mkdir(output,{recursive:true});
   await writeFile(path.join(output,"result.tmp"),JSON.stringify(result,null,2));
   await rename(path.join(output,"result.tmp"),path.join(output,"result.json"));
   await writeFile(path.join(output,"prediction.jsonl"),JSON.stringify(result.prediction)+"\n");
   const current = store.get<RunItem>("item",itemId)!;
   if (!current.result) throw Error("执行结果缺失，无法保存计算结果");
   current.result.contextEvaluation = result;
   store.put("item",itemId,current);
   return json(result);
  } catch(error) { return json({error:error instanceof Error ? error.message : String(error)},400); }
  finally {pending.delete(itemId);}
 };
}
