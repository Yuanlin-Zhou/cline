import {useRefreshMetrics} from "../runs/use-refresh-metrics";
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Alert, Button, Collapse, Input, Space, Table, Typography } from "antd";
import { send, useApi } from "../../api/client";

export function ContextEvaluation({runId,item}: {runId:string;item:any}) {
 const refresh=useRefreshMetrics(runId,item.id);
 const endpoint = `/api/runs/${runId}/items/${item.id}/context-evaluation`;
 const saved = useApi<any>(endpoint);
 const [repository,setRepository] = useState("");
 const [commit,setCommit] = useState("");
 const [root,setRoot] = useState(item.result?.runtime?.cwd || item.workspace || "");
 const [gold,setGold] = useState("");
 const [imported,setImported] = useState<any>();
 const [fileError,setFileError] = useState("");
 const calculation = useMutation({mutationFn: () => send(endpoint,{config:{
  repository,baseCommit:commit,workspaceRoot:root,instanceId:item.snapshot.definition.id,
  goldContext:JSON.parse(gold),
 },...(imported ? {messages:imported.messages} : {})}),onSuccess:()=>Promise.all([saved.refetch(),refresh()])});
 const result:any = calculation.data ?? saved.data;
 const download = (value:unknown,name:string) => {
  const blob = new Blob([name.endsWith(".jsonl") ? JSON.stringify(value)+"\n" : JSON.stringify(value,null,2)],{type:"application/json"});
  const url = URL.createObjectURL(blob); const a = document.createElement("a");a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 };
 const error = fileError || (calculation.error instanceof Error ? calculation.error.message : "");
 return <Space orientation="vertical" style={{width:"100%"}} size="middle">
  <Typography.Title level={4}>Golden context 指标</Typography.Title>
  <Typography.Paragraph>将轨迹中实际返回的代码与标准上下文比较。基准文件从原始 Git 提交读取，不使用 Agent 修改后的工作区。行内容无法与基准核验时，该粒度显示为不可计算。</Typography.Paragraph>
  {result?.config && <Button onClick={()=>{setRepository(result.config.repository);setCommit(result.config.baseCommit);setRoot(result.config.workspaceRoot);setGold(JSON.stringify(result.config.goldContext,null,2));}}>加载上次计算配置</Button>}
  <label>原始仓库路径（服务端 Git 仓库）<Input value={repository} onChange={e=>setRepository(e.target.value)} placeholder="/path/to/original-repository" /></label>
  <label>原始提交 SHA<Input value={commit} onChange={e=>setCommit(e.target.value)} placeholder="40 位 commit SHA" /></label>
  <label>轨迹中的工作区根路径<Input value={root} onChange={e=>setRoot(e.target.value)} /></label>
  <label>Gold context 标注（JSON 数组，行号从 1 开始）<Input.TextArea value={gold} onChange={e=>setGold(e.target.value)} autoSize={{minRows:4,maxRows:12}} placeholder={'[{"file":"src/main.py","start_line":10,"end_line":20}]'} /></label>
  <label>历史轨迹（可选，不选择时使用当前执行会话）<input type="file" accept=".json" onChange={async e=>{
   setFileError("");setImported(undefined);const file=e.target.files?.[0];if(!file)return;
   try {if(file.size>24*1024*1024)throw Error("轨迹文件超过 24 MiB");const data=JSON.parse(await file.text());if(!Array.isArray(data.messages))throw Error("请选择包含 messages 数组的会话导出文件");setImported(data);}catch(error){setFileError(String(error));}
  }} /></label>
  {error && <Alert type="error" showIcon title={error} />}
  <Button type="primary" loading={calculation.isPending} disabled={!!fileError || ["queued","running"].includes(item.status)} onClick={()=>calculation.mutate()}>计算指标</Button>
  {!result && <Typography.Text type="secondary">尚未计算。填写标注与基准信息后开始计算。</Typography.Text>}
  {result && <>
   <Typography.Text>计算状态：{result.status === "completed" ? "完成" : result.status === "error" ? "计算失败" : "部分可计算"} · 基准 {result.baseCommit}</Typography.Text>
   {!!result.issues?.length && <Alert type="warning" showIcon title="计算范围说明" description={<ul>{result.issues.map((v:string,i:number)=><li key={i}>{v}</li>)}</ul>} />}
   <Table pagination={false} rowKey="key" size="small" dataSource={Object.entries(result.metrics ?? {}).map(([key,value])=>({key,...(value as any)}))} columns={[
    {title:"粒度",dataIndex:"key",render:(v:string)=>({file:"文件",line:"行",symbol:"符号",span:"字节"}[v])},
    {title:"覆盖率",dataIndex:"coverage",render:(v:number)=>v==null?"不可计算":`${(v*100).toFixed(2)}%`},
    {title:"精确率",dataIndex:"precision",render:(v:number)=>v==null?"不可计算":`${(v*100).toFixed(2)}%`},
    {title:"命中 / 标准 / 预测",render:(_:unknown,r:any)=>r.gold_size==null?"—":`${r.intersection} / ${r.gold_size} / ${r.pred_size}`},
   ]}/>
   <Space><Button onClick={()=>download(result,"context-evaluation.json")}>下载计算结果</Button><Button onClick={()=>download(result.prediction,"contextbench-prediction.jsonl")}>下载 ContextBench 轨迹</Button></Space>
   <Collapse items={[{key:"details",label:"轨迹效率与转换诊断",children:<pre style={{maxHeight:360,overflow:"auto",whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{JSON.stringify({trajectory:result.trajectory,conversion:result.conversion},null,2)}</pre>}]} />
  </>}
 </Space>;
}
