import {
	agentList,
	batchDetail,
	batchItems,
	batchList,
	batchRows,
	batchWizard,
	button,
	caseList,
	caseRows,
	count,
	esc,
	isActive,
	opts,
	policy,
	preflight,
	stages,
	tag,
	time,
	visibleCases,
	wizardCases,
} from "./views.js";

export function mountDockerPage(
	root,
	tab,
	{ id, initialModule, selected, navigate },
) {
	const $ = (name) => root.getElementById(name);
	const requests = new AbortController();
	async function api(route, data) {
		const response = await fetch("/api/docker-eval/" + route, {
			signal: requests.signal,
			...(data === undefined
				? {}
				: {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify(data),
					}),
		});
		const value = await response.json().catch(() => null);
		if (!response.ok)
			throw Object.assign(
				new Error(
					value?.error ||
						(response.status === 404
							? "记录不存在"
							: "请求失败 (" + response.status + ")"),
				),
				{ value },
			);
		return value;
	}
	const selection = new Set(selected);
	const filters = { query: "", status: "", module: initialModule || "" };
	const newCasePage = tab === "case-new";
	const draft = {
		id: crypto.randomUUID(),
		name: "",
		note: "",
		agentId: "",
		policy: "",
		rounds: 1,
		concurrency: 1,
	};
	let state = {
		cases: [],
		agents: [],
		judges: [],
		recent: new Map(),
		probes: new Map(),
	};
	let batches = [],
		batch,
		step = 0,
		checks,
		preflightToken,
		editing,
		kind,
		busy = false,
		loading = false;
	let wizardQuery = "",
		evidenceId,
		evidenceSignature,
		dialogEpoch = 0,
		importValues,
		importModule;
	const attemptSelection = new Map();
	const go = (route, selected) => navigate("/docker/" + route, selected);
	async function loadCatalog() {
		const value = await api("state?catalog");
		state = {
			...value,
			recent: new Map(value.recent.map((r) => [r.caseId, r.status])),
			probes: new Map(value.probes.map((p) => [p.id, p])),
		};
		const valid = new Set(state.cases.map(({ id }) => id));
		for (const id of selection) if (!valid.has(id)) selection.delete(id);
	}
	function error(message, target = "error") {
		if (!requests.signal.aborted && $(target)) $(target).textContent = message;
	}
	function caseListRoute(module = filters.module) {
		return "cases" + (module ? "?" + new URLSearchParams({ module }) : "");
	}
	function updateCases() {
		$("caseRows").innerHTML = caseRows(state, filters, selection);
		$("caseCount").textContent =
			"共 " + visibleCases(state, filters).length + " 个案例";
		$("selectionCount").textContent = "已选 " + selection.size + " 个案例";
		for (const key of ["launch", "exportCases", "clearSelection"])
			root.querySelector('[data-action="' + key + '"]').disabled =
				!selection.size;
	}
	function updateBatchList() {
		$("batchRows").innerHTML = batchRows(batches, filters);
	}
	function updateItems() {
		$("batchItems").innerHTML = batchItems(batch, filters.status);
		for (const select of $("batchItems").querySelectorAll("[data-attempt]")) {
			const saved = attemptSelection.get(select.dataset.attempt);
			if (Array.from(select.options).some((option) => option.value === saved))
				select.value = saved;
		}
	}
	function wizardEntries() {
		return visibleCases(state, { query: wizardQuery, status: "", module: "" });
	}
	function updateWizardCases() {
		$("wizardCases").innerHTML = wizardCases(
			wizardEntries(),
			selection,
			state.agents,
		);
	}
	function render() {
		if (requests.signal.aborted) return;
		switch (tab) {
			case "cases":
				$("page").innerHTML = caseList(state, filters);
				updateCases();
				break;
			case "agents":
				$("page").innerHTML = agentList(state);
				break;
			case "runs":
				$("page").innerHTML = batchList(filters);
				updateBatchList();
				break;
			case "batch":
				$("page").innerHTML = batchDetail(batch, filters.status);
				updateItems();
				break;
			case "new":
				$("page").innerHTML = batchWizard(
					state,
					draft,
					step,
					selection,
					checks,
				);
				if ($("wizardCases")) {
					$("wizardQuery").value = wizardQuery;
					updateWizardCases();
				}
		}
	}
	function dialog(title, content) {
		dialogEpoch++;
		evidenceId = null;
		evidenceSignature = null;
		$("dialogTitle").textContent = title;
		$("detail").innerHTML = content;
		error("", "dialogError");
		if (!$("inspector").open) $("inspector").showModal();
	}
	$("closeInspector").onclick = () => $("inspector").close();
	$("inspector").onclose = () => {
		dialogEpoch++;
		evidenceId = null;
	};
	function download(name, data) {
		const url = URL.createObjectURL(
			new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
		);
		const link = document.createElement("a");
		link.href = url;
		link.download = name;
		link.click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}
	async function runPreflight() {
		step = 2;
		checks = undefined;
		preflightToken = undefined;
		render();
		const { checks: result, token } = await api("batches/preflight", {
			...draft,
			agentId: draft.agentId || undefined,
			policy: draft.policy || undefined,
			caseIds: [...selection],
		});
		checks = result;
		preflightToken = token;
		render();
	}
	async function refreshBatch() {
		const next = await api("batches/" + id);
		if (JSON.stringify(next) !== JSON.stringify(batch)) {
			batch = next;
			render();
		}
	}
	function confirm(title, description, action) {
		dialog(
			title,
			`<p>${esc(description)}</p><div class="buttons">${button("确认", action, "primary")}</div>`,
		);
	}
	async function mutateBatch(action, itemId) {
		const response = await api(
			"batches/" + id + "/" + action,
			itemId ? { itemId } : {},
		);
		$("inspector").close();
		if (batch.legacy && response.attempts?.length) {
			go("runs/" + response.attempts[0]);
			return;
		}
		await refreshBatch();
	}
	function formatImport(items) {
		const labels = {
			ready: "可导入",
			duplicate: "重复，将跳过",
			invalid: "无效，将跳过",
		};
		return (
			'<ul class="checklist">' +
			items
				.map(
					(item) =>
						`<li>${esc(item.name || "案例 " + (item.index + 1))} · ${esc(labels[item.status])}${item.error ? " · " + esc(item.error) : ""}</li>`,
				)
				.join("") +
			"</ul>"
		);
	}
	async function openSnapshot(runId) {
		const token = dialogEpoch;
		const run = await api("runs/" + runId);
		if (token !== dialogEpoch) return;
		const { task, caseRevision, agentRevision, imageReference } = run.snapshot;
		$("snapshotValue").innerHTML =
			`<dl class="snapshot"><dt>案例</dt><dd>${esc(run.caseName)} · 修订 ${esc(caseRevision)}</dd>
			<dt>Agent</dt><dd>${esc(run.agentName)} · ${esc(task.agent.model)} · 修订 ${esc(agentRevision)}</dd>
			<dt>本地镜像</dt><dd><code>${esc(imageReference || task.image)}</code></dd>
			${imageReference ? `<dt>镜像 ID</dt><dd><code>${esc(task.image)}</code></dd>` : ""}
			<dt>评分策略</dt><dd>${esc(policy[task.policy ?? "scripts"])}</dd>
			<dt>裁判 Agent</dt><dd>${task.judge ? esc([run.snapshot.judgeAgent?.name, task.judge.model, "阈值 " + task.judge.threshold].filter(Boolean).join(" · ")) : "未使用"}</dd></dl>
			${[
				["任务描述", task.issue],
				["修复测试", task.failToPass],
				["回归测试", task.passToPass],
				["参考答案", task.reference],
			]
				.map(
					([label, value]) =>
						`<details><summary>${label}</summary><pre>${esc(value || "—")}</pre></details>`,
				)
				.join("")}`;
	}
	async function renderEvidence() {
		const token = dialogEpoch;
		const r = await api("runs/" + evidenceId);
		if (token !== dialogEpoch || !$("inspector").open) return;
		const signature = JSON.stringify([
			r.id,
			r.status,
			r.events.length,
			r.durationMs,
			r.hasPatch,
		]);
		if (evidenceSignature === signature) return;
		evidenceSignature = signature;
		const rep = r.report || {},
			task = r.snapshot.task,
			active = ["queued", "running"].includes(r.status);
		const events = r.events,
			trace = Object.entries(stages)
				.map(([k, v]) => {
					const e = events
							.filter((e) => e.stage === k && e.status !== "activity")
							.at(-1),
						s =
							(e?.status === "started" && !active ? r.status : e?.status) ||
							(!task.judge && k === "grade.llm"
								? "skipped"
								: active
									? "pending"
									: "skipped");
					return (
						'<li><i class="' +
						({ completed: "ok", error: "bad", started: "live" }[s] || "") +
						'"></i><span>' +
						esc(v) +
						(e?.detail ? "<br><small>" + esc(e.detail) + "</small>" : "") +
						"</span>" +
						tag(s) +
						"<small>" +
						time(e?.durationMs) +
						"</small></li>"
					);
				})
				.join("");
		const reportTest = (t) =>
			"<details><summary>" +
			esc(t.name) +
			" · 退出码 " +
			t.exitCode +
			"</summary><pre>" +
			esc([t.stdout, t.stderr].filter(Boolean).join("\n") || "无输出") +
			"</pre></details>";
		const judgement = rep.judge;
		$("detail").innerHTML =
			'<div class="line"><div><h2 class="wrap">' +
			esc(r.caseName) +
			"</h2><small>" +
			esc(r.agentName) +
			" · " +
			esc(r.snapshot.imageReference || task.image) +
			" · " +
			esc(policy[task.policy || "scripts"]) +
			" · 案例 r" +
			r.snapshot.caseRevision +
			" / Agent r" +
			r.snapshot.agentRevision +
			"</small></div>" +
			tag(r.status) +
			'</div><div class="buttons">' +
			(r.hasPatch
				? '<a class="button" href="/api/docker-eval/runs/' +
					esc(r.id) +
					'/patch">下载 patch</a>'
				: "") +
			"</div>" +
			(rep.error ? '<div class="errorbox">' + esc(rep.error) + "</div>" : "") +
			'<h3>执行时间线</h3><ul class="timeline">' +
			trace +
			"</ul><details><summary>阶段日志（" +
			events.length +
			"）</summary><pre>" +
			esc(
				events
					.map((e) => [e.at, e.stage, e.status, e.detail || ""].join("  "))
					.join("\n"),
			) +
			'</pre></details><div class="metrics"><span>总耗时 ' +
			time(r.durationMs) +
			"</span><span>任务耗时 " +
			time(rep.durationMs) +
			"</span><span>模型轮次 " +
			(rep.result?.steps ?? "—") +
			"</span><span>Token（输入 / 输出 / 总量） " +
			[
				rep.result?.usage?.input,
				rep.result?.usage?.output,
				rep.result?.usage?.total,
			]
				.map((x) => x ?? "—")
				.join(" / ") +
			'</span></div><div class="split"><div class="tile"><h3>脚本评分</h3>' +
			(rep.scriptPassed == null
				? rep.tests
					? "无法判定"
					: "—"
				: tag(rep.scriptPassed ? "passed" : "failed")) +
			[...(rep.baselineTests || []), ...(rep.tests || [])]
				.map(
					(t, i) =>
						"<small>" +
						(i < 2 ? "原始代码" : "修复后") +
						"</small>" +
						reportTest(t),
				)
				.join("") +
			'</div><div class="tile"><h3>LLM 评分</h3>' +
			(judgement
				? "<strong>" +
					esc(judgement.score ?? "—") +
					" / 100</strong><small> · 阈值 " +
					esc(judgement.threshold ?? task.judge?.threshold) +
					"</small><pre>" +
					esc(judgement.rationale || judgement.error) +
					"</pre>"
				: task.judge
					? active
						? "待评分"
						: "未执行"
					: "未配置") +
			"</div></div>";
	}
	function field(key, title, value = "", type = "text", wide = false) {
		const id = "f_" + key;
		const control =
			type === "area"
				? '<textarea rows="3" id="' + id + '">' + esc(value) + "</textarea>"
				: Array.isArray(type)
					? '<select id="' + id + '">' + opts(type, value) + "</select>"
					: '<input id="' +
						id +
						'" value="' +
						esc(value) +
						'" type="' +
						type +
						'">';
		return (
			'<label class="' +
			(wide ? "wide" : "") +
			'">' +
			title +
			control +
			"</label>"
		);
	}
	function editor(k, x, mode = "edit") {
		kind = k;
		editing = mode === "copy" ? null : x;
		const v = x?.value || {},
			f = field;
		$("formError").textContent = "";
		$("title").textContent =
			(mode === "view"
				? "查看"
				: mode === "copy"
					? "复制"
					: x
						? "编辑"
						: "新建") +
			(k === "cases"
				? " Docker 评测案例"
				: k === "judges"
					? "裁判 Agent"
					: "执行 Agent");
		let content = f(
			"name",
			"名称",
			mode === "copy" ? v.name + "（副本）" : v.name,
			"text",
			true,
		);
		if (k === "cases") {
			const bindingOptions = (entries, id) => [
				["", "未绑定"],
				...entries.map(({ id, value }) => [id, value.name]),
				...(id && !entries.some((entry) => entry.id === id)
					? [[id, "配置已不可用，请重新绑定"]]
					: []),
			];
			content +=
				f("module", "案例模块", v.module || filters.module || "默认模块") +
				f("tags", "标签（逗号分隔）", v.tags?.join("，")) +
				f(
					"agentId",
					"执行 Agent",
					v.agentId || "",
					bindingOptions(state.agents, v.agentId),
				) +
				f(
					"judgeAgentId",
					"裁判 Agent",
					v.judgeAgentId || "",
					bindingOptions(state.judges, v.judgeAgentId),
				) +
				'<p class="field-hint wide">批次可以覆盖执行 Agent。LLM 评分使用案例绑定的裁判 Agent。<a href="#/docker/agents">管理 Agent 配置</a></p>' +
				f("image", "本地镜像", v.image, "text", true) +
				'<div class="wide"><div class="buttons">' +
				button("检测镜像", "checkImage") +
				'<span id="imageResult" role="status"></span></div></div>' +
				f("repoPath", "容器内仓库路径", v.repoPath || "/repo") +
				f("execPath", "Agent 执行目录", v.execPath || "/") +
				f("policy", "最终判定", v.policy || "scripts", Object.entries(policy)) +
				f("timeoutMs", "执行超时（毫秒）", v.timeoutMs ?? 300000, "number") +
				'<h3 class="wide">任务材料</h3>' +
				f("issue", "issue.md · 任务描述", v.issue, "area", true) +
				f("failToPass", "修复测试 · 失败 → 通过", v.failToPass, "area") +
				f("passToPass", "回归测试 · 通过 → 通过", v.passToPass, "area") +
				f("reference", "参考答案 · 供 LLM 裁判", v.reference, "area", true) +
				f(
					"includePaths",
					"采集路径（每行一个，可选）",
					v.includePaths?.join("\n"),
					"area",
				) +
				f(
					"excludePaths",
					"排除路径（每行一个，可选）",
					v.excludePaths?.join("\n"),
					"area",
				);
		} else if (k === "judges") {
			content +=
				f("endpoint", "裁判 API 地址", v.endpoint, "url", true) +
				f("model", "裁判模型", v.model) +
				f("threshold", "通过阈值", v.threshold ?? 80, "number") +
				f("apiKeyEnv", "裁判凭据环境变量", v.apiKeyEnv, "text", true);
		} else {
			content +=
				f("adapter", "适配器", v.adapter || "opencode", [
					["opencode", "OpenCode"],
					["command", "自定义 CLI"],
				]) +
				f("model", "模型", v.model) +
				f(
					"install",
					"容器内安装脚本",
					v.install || "opencode --version",
					"area",
					true,
				) +
				f(
					"env",
					"凭据环境变量名（每行一个）",
					v.env?.join("\n"),
					"area",
					true,
				) +
				f("versionScript", "版本检查脚本", v.versionScript, "area", true) +
				f(
					"runScript",
					"执行脚本（stdin 接收任务，输出 JSON）",
					v.runScript,
					"area",
					true,
				);
		}
		$("fields").innerHTML = content;
		const readOnly = mode === "view";
		$("save").hidden = readOnly;
		for (const el of $("fields").querySelectorAll("input, textarea, select")) {
			if (el instanceof HTMLSelectElement) el.disabled = readOnly;
			else el.readOnly = readOnly;
		}
		if (readOnly) {
			$("fields").insertAdjacentHTML(
				"beforeend",
				'<div class="wide buttons">' +
					button(
						"加入批次",
						"launchOne:" + x.id,
						"primary",
						!state.agents.length,
					) +
					"</div>",
			);
		}
		if (k === "agents") {
			const toggle = () =>
				["runScript", "versionScript"].forEach(
					(key) =>
						($("f_" + key).parentElement.style.display =
							$("f_adapter").value === "command" ? "grid" : "none"),
				);
			$("f_adapter").onchange = toggle;
			toggle();
		}
		if (!newCasePage) $("editor").showModal();
	}
	$("dismiss").onclick = () =>
		newCasePage ? go(caseListRoute()) : $("editor").close();
	$("edit").oninput = () => error("", "formError");
	$("edit").onsubmit = async (e) => {
		e.preventDefault();
		if (busy || $("save").hidden) return;
		busy = true;
		error("", "formError");
		const button = $("save");
		button.disabled = true;
		try {
			const v = {};
			for (const el of $("fields").querySelectorAll("input,textarea,select"))
				v[el.id.slice(2)] = el.value;
			if (kind === "cases") {
				v.timeoutMs = Number(v.timeoutMs);
				v.module = v.module.trim() || "默认模块";
				v.tags = [
					...new Set(
						v.tags
							.split(/[,，]/)
							.map((tag) => tag.trim())
							.filter(Boolean),
					),
				];
				v.agentId ||= undefined;
				v.judgeAgentId ||= undefined;
				for (const key of ["includePaths", "excludePaths"])
					v[key] = v[key]
						.split("\n")
						.map((s) => s.trim())
						.filter(Boolean);
			} else if (kind === "judges") {
				v.endpoint = v.endpoint.trim();
				v.model = v.model.trim();
				v.threshold = v.threshold.trim() ? Number(v.threshold) : null;
				v.apiKeyEnv = v.apiKeyEnv.trim() || undefined;
			} else {
				v.env = v.env
					.split("\n")
					.map((s) => s.trim())
					.filter(Boolean);
			}
			await api(kind, {
				id: editing?.id,
				revision: editing?.revision,
				value: { ...editing?.value, ...v },
			});
			if (newCasePage) {
				go(caseListRoute(filters.module ? v.module : ""));
				return;
			}
			await loadCatalog();
			$("editor").close();
			render();
		} catch (err) {
			$("formError").textContent = err.message;
		} finally {
			busy = false;
			button.disabled = false;
		}
	};

	async function handleAction(action) {
		const separator = action.indexOf(":");
		const key = separator < 0 ? action : action.slice(0, separator);
		const value = separator < 0 ? "" : action.slice(separator + 1);
		switch (key) {
			case "new":
				editor(tab);
				break;
			case "newJudge":
				editor("judges");
				break;
			case "editJudge":
				editor("judges", await api("judges/" + value));
				break;
			case "module":
				filters.module = value;
				render();
				break;
			case "clearFilters":
				Object.assign(filters, { query: "", status: "", module: "" });
				render();
				break;
			case "clearSelection":
				selection.clear();
				updateCases();
				break;
			case "edit":
			case "copy":
			case "case":
				editor(
					tab,
					await api(tab + "/" + value),
					key === "case" ? "view" : key,
				);
				break;
			case "checkImage": {
				const input = $("f_image").value.trim();
				$("imageResult").textContent = "正在检查…";
				const result = await api("images/check", { image: input });
				$("imageResult").textContent =
					result.status === "ready"
						? "本地镜像可用"
						: result.status === "image_missing"
							? "缺少本地镜像：" + result.image
							: result.message;
				break;
			}
			case "launch":
				go("runs/new", [...selection]);
				break;
			case "launchOne":
				$("editor").close();
				go("runs/new", [value]);
				break;
			case "exportCases": {
				const records = [];
				for (const id of selection)
					records.push((await api("cases/" + id)).value);
				download("docker-cases.json", records);
				break;
			}
			case "import":
				importValues = null;
				dialog(
					"导入 Docker 案例",
					`<div class="form"><label class="wide">案例 JSON<input id="importFile" type="file" accept=".json,application/json"></label>
					<label class="wide">目标模块（留空沿用文件配置）<input id="importModule" value="${esc(filters.module)}"></label></div>
					<div class="toolbar inline">${button("预览导入", "previewImport")}</div><div id="importSummary"></div>`,
				);
				break;
			case "previewImport": {
				const file = $("importFile").files[0];
				if (!file) throw Error("请选择案例 JSON 文件");
				const data = JSON.parse(await file.text());
				importValues = Array.isArray(data) ? data : data.cases;
				importModule = $("importModule").value.trim() || undefined;
				const result = await api("cases/import", {
					values: importValues,
					module: importModule,
				});
				$("importSummary").innerHTML =
					formatImport(result.items) +
					button(
						"确认导入",
						"confirmImport",
						"primary",
						!result.items.some((item) => item.status === "ready"),
					);
				break;
			}
			case "confirmImport": {
				const result = await api("cases/import", {
					values: importValues,
					module: importModule,
					commit: true,
				});
				await loadCatalog();
				render();
				dialog(
					"导入完成",
					`<p>已导入 ${result.imported} 个案例。</p>` +
						formatImport(result.items),
				);
				break;
			}
			case "probe":
				dialog(
					"Agent 探活",
					`<label>本地镜像<input id="probeImage" value="${esc(state.cases[0]?.value.image)}"></label>
					<div class="toolbar inline">${button("运行探活", "runProbe:" + value, "primary")}</div><p id="probeResult" role="status"></p>`,
				);
				break;
			case "runProbe": {
				$("probeResult").textContent = "正在安装 CLI 并检查模型响应…";
				try {
					const result = await api("agents/probe", {
						agentId: value,
						image: $("probeImage").value.trim(),
					});
					$("probeResult").textContent =
						"探活通过 · " + (result.version || "版本未返回");
				} catch (error) {
					$("probeResult").textContent = "";
					throw error;
				} finally {
					await loadCatalog();
					render();
				}
				break;
			}
			case "wizardSelect":
				for (const { id } of wizardEntries()) selection.add(id);
				updateWizardCases();
				$("wizardCount").textContent = count(selection, draft);
				break;
			case "back":
				step--;
				render();
				break;
			case "next":
				if (step === 0) {
					if (!selection.size) throw Error("请选择至少一个案例");
					step++;
					render();
				} else {
					if (!draft.name.trim()) throw Error("请填写批次名称");
					if (
						!Number.isInteger(draft.rounds) ||
						draft.rounds < 1 ||
						draft.rounds > 100 ||
						!Number.isInteger(draft.concurrency) ||
						draft.concurrency < 1 ||
						draft.concurrency > 4
					)
						throw Error("轮数须为 1–100，并发须为 1–4");
					await runPreflight();
				}
				break;
			case "preflight":
				await runPreflight();
				break;
			case "submitBatch": {
				try {
					const result = await api("batches", {
						...draft,
						agentId: draft.agentId || undefined,
						policy: draft.policy || undefined,
						caseIds: [...selection],
						token: preflightToken,
					});
					go("runs/" + result.id);
				} catch (error) {
					if (error.value?.checks) {
						checks = error.value.checks;
						render();
						root.querySelector('[data-action="submitBatch"]').disabled = true;
					}
					throw error;
				}
				break;
			}
			case "snapshot": {
				const unique = new Map();
				for (const item of batch.items)
					if (item.round == null || item.round === 1)
						unique.set(item.id, item.caseName);
				dialog(
					"配置快照",
					`<p>${batch.rounds} 轮 · 并发 ${batch.concurrency}</p>
					<label>案例<select id="snapshotCase">${opts([...unique], "")}</select></label><div id="snapshotValue"></div>`,
				);
				if ($("snapshotCase").value)
					await openSnapshot($("snapshotCase").value);
				break;
			}
			case "evidence":
				dialog("执行明细", '<p class="empty">正在加载执行明细…</p>');
				evidenceId = attemptSelection.get(value) || value;
				await renderEvidence();
				break;
			case "retryBatch":
				confirm(
					"重试失败项",
					"按原配置快照重试失败、错误、中断或无法判定的执行项。",
					"confirmRetry",
				);
				break;
			case "retryItem":
				confirm(
					"重试执行项",
					"按原配置重试该执行项，保留已有尝试记录。",
					"confirmRetry:" + value,
				);
				break;
			case "cancelBatch":
				confirm(
					"取消批次",
					"取消排队和运行中的执行项，保留已完成的结果。",
					"confirmCancel",
				);
				break;
			case "confirmRetry":
				await mutateBatch("retry", value);
				break;
			case "confirmCancel":
				await mutateBatch("cancel");
				break;
		}
	}
	const editTargets = new Set(["checkImage"]);
	const wizardTargets = new Set(["next", "preflight", "submitBatch"]);
	root.addEventListener(
		"click",
		async (event) => {
			const button = event.target.closest("[data-action]");
			if (!button || busy) return;
			const action = button.dataset.action;
			const key = action.split(":")[0];
			const target = editTargets.has(key)
				? "formError"
				: $("inspector").open
					? "dialogError"
					: wizardTargets.has(key)
						? "wizardError"
						: "error";
			error("", target);
			busy = true;
			button.disabled = true;
			try {
				await handleAction(action);
			} catch (failure) {
				if ($(target)) error(failure.message, target);
				if (key === "checkImage") $("imageResult").textContent = "";
				if ((key === "next" || key === "preflight") && step === 2 && !checks)
					$("preflight").textContent = "预检未完成，请重新预检。";
			} finally {
				busy = false;
				if (!["clearFilters", "clearSelection", "module"].includes(key))
					button.disabled = false;
			}
		},
		{ signal: requests.signal },
	);
	root.addEventListener(
		"input",
		({ target }) => {
			if (target.id === "caseQuery") {
				filters.query = target.value;
				updateCases();
			}
			if (target.id === "batchQuery") {
				filters.query = target.value;
				updateBatchList();
			}
			if (target.id === "wizardQuery") {
				wizardQuery = target.value;
				updateWizardCases();
			}
			if (target.dataset.draft) {
				draft[target.dataset.draft] =
					target.type === "number" ? Number(target.value) : target.value;
				$("wizardCount").textContent = count(selection, draft);
				error("", "wizardError");
			}
		},
		{ signal: requests.signal },
	);
	root.addEventListener(
		"change",
		({ target }) => {
			if (target.id === "caseStatus") {
				filters.status = target.value;
				updateCases();
			}
			if (target.id === "batchStatus") {
				filters.status = target.value;
				updateBatchList();
			}
			if (target.id === "itemStatus") {
				filters.status = target.value;
				updateItems();
			}
			if (target.id === "snapshotCase")
				openSnapshot(target.value).catch((e) =>
					error(e.message, "dialogError"),
				);
			if (target.dataset.attempt)
				attemptSelection.set(target.dataset.attempt, target.value);
			if (["importModule", "importFile"].includes(target.id))
				$("importSummary").replaceChildren();
			if (target.id === "allCases") {
				for (const { id } of visibleCases(state, filters))
					target.checked ? selection.add(id) : selection.delete(id);
				updateCases();
			}
			if (target.dataset.case) {
				const id = target.dataset.case;
				target.checked ? selection.add(id) : selection.delete(id);
				if (tab === "cases") updateCases();
				else {
					$("wizardCount").textContent = count(selection, draft);
					error("", "wizardError");
				}
			}
		},
		{ signal: requests.signal },
	);
	async function initialize() {
		if (tab === "batch") {
			await refreshBatch();
			return;
		}
		if (tab === "runs") batches = await api("batches");
		else await loadCatalog();
		if (newCasePage) {
			const form = $("edit");
			form.classList.add("case-page-form");
			$("page").replaceChildren(form);
			$("dismiss").textContent = "返回案例列表";
			const title = document.createElement("h1");
			title.id = "title";
			$("title").replaceWith(title);
			editor("cases");
			return;
		}
		render();
	}
	initialize().catch((failure) => {
		error(failure.message);
		if (!requests.signal.aborted)
			$("page").innerHTML = '<p class="empty">加载失败，请刷新页面重试。</p>';
	});
	const timer = setInterval(async () => {
		if (
			loading ||
			busy ||
			requests.signal.aborted ||
			!$("page").children.length
		)
			return;
		if (tab !== "runs" && tab !== "batch") return;
		loading = true;
		try {
			if (tab === "runs" && $("batchRows")) {
				batches = await api("batches");
				updateBatchList();
			} else if (tab === "batch" && (isActive(batch?.status) || evidenceId)) {
				await refreshBatch();
				if (evidenceId) await renderEvidence();
			}
		} catch (failure) {
			error(failure.message);
		} finally {
			loading = false;
		}
	}, 1800);
	return () => {
		clearInterval(timer);
		requests.abort();
	};
}
