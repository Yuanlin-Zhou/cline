import {expect,test} from "bun:test";
import {analyze} from "./analyze";
test("counts three reads and associates the cause with the individual repeat",()=>{
 const msg=(id:string,text:string,range=false)=>({role:"assistant",content:[{type:"thinking",thinking:text},{type:"tool_use",id,name:"read_files",input:{files:[{path:"a.py",...(range?{start_line:2}:{})}]}}]});
 const report=analyze([msg("a",""),msg("b","由于之前的上下文被截断，因此需要重新读取全文"),msg("b",""),msg("c","读取 summary.md",true)],"/repo");
 const file=report.groups.find(g=>g.file==="a.py")!;
 expect([file.total,file.repeats]).toEqual([3,2]);expect(file.events[1].reason).toContain("截断");expect(file.events[2].reason).toBe("证据不足");expect(file.events[2].request).toBe("指定区间");expect(report.groups.find(g=>g.kind==="参数完全相同")?.total).toBe(2);
});
