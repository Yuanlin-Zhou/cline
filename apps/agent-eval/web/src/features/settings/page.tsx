import { Switch, Input } from "antd";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { EvalDefaults } from "../../../../src/contracts/evaluation";
import { parseEvalSuite } from "../../../../src/contracts/schema";
import { message, send, useApi } from "../../api/client";
import { assertValidEditors } from "../../components/editor-validity";
import {
	Alert,
	Box,
	Button,
	DataState,
	Heading,
	useNotice,
} from "../../components/ui";
import { useDraft } from "../../hooks/draft";
import { JudgeModelEditor } from "../judging/editor";
import { ConfigEditor } from "./config-editor";

function SettingsForm({ initial }: { initial: EvalDefaults }) {
	const draft = useDraft(initial);
	const config = draft.value.autoContext;
 const [goldText,setGoldText] = useState(JSON.stringify(initial.autoContext?.goldContext ?? [],null,2));
 const notice = useNotice();
	const client = useQueryClient();
	const save = useMutation({
		mutationFn: async () => {
			assertValidEditors();
			const parsed = parseEvalSuite({
				defaults: config ? {...draft.value,autoContext:{...config,goldContext:JSON.parse(goldText)}} : draft.value,
				cases: [{ id: "settings", prompt: "settings" }],
			}).defaults;
			return send<EvalDefaults>("/api/settings", parsed, "PUT");
		},
		onSuccess: (value) => {
			draft.setValue(value);
			draft.markSaved(value);
			client.setQueryData(["/api/settings"], value);
			notice("运行配置已保存");
		},
	});
	return (
		<Box title="被测模型与默认执行配置">
			<ConfigEditor value={draft.value} onChange={draft.setValue} />
			<Box title="Golden context">
    <label><Switch checked={!!config} onChange={enabled=>draft.setValue({...draft.value,autoContext:enabled ? initial.autoContext ?? {instanceId:"",repository:"",baseCommit:"",goldContext:[]} : undefined})}/> 评测结束后自动计算 Golden context</label>
    {config && <div className="form-grid">
     {([["instanceId","适用案例 ID"],["repository","原始仓库本地绝对路径"],["baseCommit","原始提交 SHA"]] as const).map(([key,label])=><label key={key}>{label}<Input value={config[key]} onChange={e=>draft.setValue({...draft.value,autoContext:{...config,[key]:e.target.value}})} /></label>)}
     <label>Gold context 标注（JSON 数组）<Input.TextArea rows={4} value={goldText} onChange={e=>setGoldText(e.target.value)} placeholder={'[{"file":"src/main.py","start_line":1,"end_line":10}]'} /></label>
    </div>}
   </Box>
   <Alert>{save.error && message(save.error)}</Alert>
			<Button primary disabled={save.isPending} onClick={() => save.mutate()}>
				{save.isPending ? "保存中…" : "保存运行配置"}
			</Button>
		</Box>
	);
}
export function SettingsPage() {
	const settings = useApi<EvalDefaults>("/api/settings");
	return (
		<>
			<Heading
				title="运行配置"
				description="新案例使用的默认配置；已保存案例和历史快照不追溯修改"
			/>
			<DataState query={settings}>
				{settings.data && <SettingsForm initial={settings.data} />}
			</DataState>
			<JudgeSettings />
		</>
	);
}
function JudgeSettings() {
	const query = useApi<any>("/api/judge-settings");
	const [draft, setDraft] = useState<any>();
	const notice = useNotice();
	useEffect(() => {
		if (query.data !== undefined)
			setDraft(
				query.data ?? {
					providerId: "openai-compatible",
					modelId: "",
					baseUrl: "",
					apiKeyEnv: "",
				},
			);
	}, [query.data]);
	const save = useMutation({
		mutationFn: () => send("/api/judge-settings", draft, "PUT"),
		onSuccess: () => notice("Judge 默认配置已保存"),
	});
	return (
		<Box title="Judge 默认模型">
			<DataState query={query}>
				{draft && <JudgeModelEditor value={draft} onChange={setDraft} />}
			</DataState>
			<Alert>{save.error && message(save.error)}</Alert>
			<Button disabled={!draft || save.isPending} onClick={() => save.mutate()}>
				保存 Judge 默认配置
			</Button>
		</Box>
	);
}
