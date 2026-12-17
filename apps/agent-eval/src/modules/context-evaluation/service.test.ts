import {test,expect} from "bun:test";
import {parseContextConfig} from "../../contracts/context-evaluation.js";
import {calculateContext} from "./service.js";
test("rejects moving baseline references",()=>{
 expect(()=>parseContextConfig({instanceId:"case",repository:"/repo",baseCommit:"HEAD",workspaceRoot:"/work",goldContext:[]})).toThrow("40");
});
test("worker error is propagated without a model call",async()=>{
 await expect(calculateContext({config:{baseCommit:"HEAD",repository:"/missing"}})).rejects.toThrow("40");
});
