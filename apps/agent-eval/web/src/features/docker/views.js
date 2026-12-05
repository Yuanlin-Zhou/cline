export const labels = {
	queued: "排队中",
	running: "运行中",
	started: "执行中",
	completed: "已完成",
	passed: "通过",
	failed: "失败",
	error: "错误",
	inconclusive: "无法判定",
	cancelled: "已取消",
	interrupted: "已中断",
	pending: "待执行",
	skipped: "跳过",
};
export const stages = {
	"image.check": "检查本地镜像",
	"baseline.fail_to_pass": "原始代码 · 修复测试",
	"baseline.pass_to_pass": "原始代码 · 回归测试",
	"container.start": "启动解题容器",
	"workspace.baseline": "建立源码基线",
	"agent.install": "安装 Agent",
	"agent.probe": "检查模型可用性",
	"agent.task": "执行正式任务",
	"patch.collect": "采集 patch",
	"solution.cleanup": "清理解题容器",
	"grade.fail_to_pass": "修复后 · 修复测试",
	"grade.pass_to_pass": "修复后 · 回归测试",
	"grade.llm": "LLM 评审 patch",
	"grade.llm.install": "安装裁判 Agent",
	"grade.llm.evaluate": "裁判 Agent 评审",
};
export const policy = {
	scripts: "脚本决定",
	llm: "LLM 决定",
	all: "两者均通过",
	any: "任一通过",
};
export const numberOf = (batch, status) => batch.counts[status] ?? 0;
export const isActive = (status) => ["queued", "running"].includes(status);
export const canRetry = (status) =>
	["failed", "error", "interrupted", "inconclusive"].includes(status);
export const moduleOf = ({ value }) => value.module || "默认模块";
export const tag = (status) =>
	`<span class="tag ${esc(status)}">${esc(labels[status] ?? status)}</span>`;
export const time = (ms) =>
	ms == null ? "—" : ms < 1000 ? ms + " ms" : (ms / 1000).toFixed(1) + " s";
export const date = (value) =>
	new Date(value).toLocaleString("zh-CN", { hour12: false });

export function esc(value) {
	return String(value ?? "").replace(
		/[&<>"']/g,
		(c) =>
			({
				"&": "&amp;",
				"<": "&lt;",
				">": "&gt;",
				'"': "&quot;",
				"'": "&#39;",
			})[c],
	);
}
export function opts(items, current) {
	return items
		.map(
			([key, label]) =>
				`<option value="${esc(key)}"${key === current ? " selected" : ""}>${esc(label)}</option>`,
		)
		.join("");
}
export function button(label, action, type = "", disabled = false) {
	return `<button type="button" data-action="${esc(action)}" class="${type}" ${disabled ? "disabled" : ""}>${esc(label)}</button>`;
}
function link(label, route, type = "") {
	return `<a class="${type}" href="#/docker/${esc(route)}">${esc(label)}</a>`;
}
function heading(title, description, actions = "") {
	return `<header class="page-heading line"><div><h1>${esc(title)}</h1><p>${esc(description)}</p></div><div class="buttons">${actions}</div></header>`;
}
function table(headers, rows, message) {
	if (!rows.length) return `<p class="empty table-empty">${esc(message)}</p>`;
	return `<div class="table-scroll"><table><thead><tr>${headers.map((value) => `<th scope="col">${value}</th>`).join("")}</tr></thead>
		<tbody>${rows.map((row) => `<tr>${row.map((value) => `<td>${value}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}
const results = (keys) => [
	["", "全部结果"],
	...keys.map((key) => [key, labels[key]]),
];
const checked = (id, name, selection) =>
	`<input type="checkbox" data-case="${esc(id)}" aria-label="${esc("选择 " + name)}" ${selection.has(id) ? "checked" : ""}>`;
const detailLink = (batch) =>
	link(batch.name, "runs/" + batch.id, "text-button");

export function visibleCases(state, filters) {
	return state.cases.filter((entry) => {
		const { id, value } = entry;
		return (
			(!filters.module || filters.module === moduleOf(entry)) &&
			(!filters.status ||
				(state.recent.get(id) ?? "pending") === filters.status) &&
			[value.name, ...(value.tags ?? [])]
				.join(" ")
				.toLocaleLowerCase()
				.includes(filters.query.toLocaleLowerCase().trim())
		);
	});
}
export function caseList(state, filters) {
	const modules = new Map();
	for (const entry of state.cases)
		modules.set(moduleOf(entry), (modules.get(moduleOf(entry)) ?? 0) + 1);
	return (
		heading(
			"Docker 评测案例",
			"按模块管理本地镜像、任务材料和评分策略。",
			button("导入案例", "import") +
				link(
					"新建案例",
					"cases/new" +
						(filters.module
							? "?" + new URLSearchParams({ module: filters.module })
							: ""),
					"button primary",
				),
		) +
		`<div class="catalog-layout"><aside class="card modules"><h2>案例模块</h2>
		${[["", state.cases.length], ...modules]
			.map(
				([name, count]) =>
					`<button data-action="${esc("module:" + name)}" aria-pressed="${filters.module === name}"><span>${esc(name || "全部案例")}</span><small>${count}</small></button>`,
			)
			.join("")}</aside><section class="card table-card">
		<div class="toolbar"><input id="caseQuery" aria-label="搜索案例" placeholder="搜索案例名称或标签" value="${esc(filters.query)}">
		<select id="caseStatus" aria-label="最近结果">${opts(results(["passed", "failed", "error", "inconclusive", "pending", "queued", "running", "cancelled", "interrupted"]), filters.status)}</select>
		${button("清除筛选", "clearFilters")}</div>
		<div class="toolbar"><span id="selectionCount"></span>${button("批量评测", "launch", "primary", true)}${button("导出所选", "exportCases", "", true)}${button("清空选择", "clearSelection", "text-button", true)}</div>
		<div id="caseRows"></div><footer id="caseCount" class="toolbar"></footer></section></div>`
	);
}
function agentLabel(agents, id) {
	return id
		? (agents.find((agent) => agent.id === id)?.value.name ?? "配置已不可用")
		: "未绑定";
}
export function caseRows(state, filters, selection) {
	const visible = visibleCases(state, filters);
	return table(
		[
			`<input type="checkbox" id="allCases" aria-label="全选筛选结果" ${visible.every(({ id }) => selection.has(id)) ? "checked" : ""}>`,
			"案例名称",
			"本地镜像",
			"评分策略",
			"最近结果",
			"操作",
		],
		visible.map(({ id, value }) => [
			checked(id, value.name, selection),
			button(value.name, "case:" + id, "text-button") +
				`<small class="subtext">${esc(value.module || "默认模块")}${(value.tags ?? []).map((value) => ` <span class="tag">${esc(value)}</span>`).join("")}</small><small class="subtext">执行 Agent：${esc(agentLabel(state.agents, value.agentId))} · 裁判 Agent：${esc(agentLabel(state.judges, value.judgeAgentId))}</small>`,
			`<code>${esc(value.image)}</code>`,
			esc(policy[value.policy ?? "scripts"]),
			state.recent.has(id) ? tag(state.recent.get(id)) : "未运行",
			`<div class="buttons">${button("编辑", "edit:" + id, "text-button")}${button("复制", "copy:" + id, "text-button")}</div>`,
		]),
		state.cases.length
			? "没有匹配的案例。请调整筛选条件。"
			: "暂无 Docker 案例。可新建案例或从 JSON 导入。",
	);
}
export function agentList(state) {
	return (
		heading("Docker Agent 配置", "分别管理执行 Agent 和裁判 Agent。") +
		`<section class="card table-card"><div class="toolbar line"><strong>执行 Agent</strong>${button("新建执行 Agent", "new", "primary")}</div>${table(
			["配置名称", "适配器", "模型", "凭据环境变量", "最近探活", "操作"],
			state.agents.map(({ id, revision, value }) => {
				const probe = state.probes.get(id);
				return [
					esc(value.name),
					value.adapter === "command" ? "自定义 CLI" : "OpenCode",
					`<code>${esc(value.model)}</code>`,
					esc(value.env?.join("、") || "—"),
					probe?.revision === revision
						? tag(probe.status) +
							`<small class="subtext">${esc(date(probe.checkedAt))}</small>`
						: "未探活",
					`<div class="buttons">${button("编辑", "edit:" + id, "text-button")}${button("探活", "probe:" + id, "text-button")}</div>`,
				];
			}),
			"暂无执行 Agent。",
		)}</section>
		<section class="card table-card" id="judgeAgents"><div class="toolbar line"><strong>裁判 Agent</strong>${button("新建裁判 Agent", "newJudge", "primary")}</div>${table(
			["配置名称", "适配器", "模型", "凭据环境变量", "操作"],
			state.judges.map(({ id, value }) => [
				esc(value.name),
				value.adapter
					? value.adapter === "command"
						? "自定义 CLI"
						: "OpenCode"
					: "旧版 HTTP",
				`<code>${esc(value.model)}</code>`,
				esc(value.env?.join("、") || "—"),
				button("编辑", "editJudge:" + id, "text-button"),
			]),
			"暂无裁判 Agent。",
		)}</section>`
	);
}
export function batchList(filters) {
	return (
		heading(
			"Docker 评测批次",
			"查看运行进度、每轮结果和重试记录。",
			link("新建批次", "runs/new", "button primary"),
		) +
		`<section class="card table-card"><div class="toolbar">
		<input id="batchQuery" aria-label="搜索批次" placeholder="搜索批次名称或备注" value="${esc(filters.query)}">
		<select id="batchStatus" aria-label="批次状态">${opts([["", "全部状态"], ...["queued", "running", "completed", "cancelled", "interrupted"].map((k) => [k, labels[k]])], filters.status)}</select>
		</div><div id="batchRows"></div></section>`
	);
}
export function batchRows(batches, filters) {
	const visible = batches.filter(
		(b) =>
			(!filters.status || filters.status === b.status) &&
			[b.name, b.note, b.agentName]
				.join(" ")
				.toLocaleLowerCase()
				.includes(filters.query.toLocaleLowerCase().trim()),
	);
	return table(
		[
			"批次名称",
			"状态",
			"执行进度",
			"结果分布",
			"轮次 / 并发",
			"创建时间",
			"操作",
		],
		visible.map((b) => [
			detailLink(b) +
				`<small class="subtext">${esc(b.note || b.agentName)}</small>`,
			tag(b.status),
			`<span>${b.finished} / ${b.total} 已结束</span><progress aria-label="执行进度" value="${b.finished}" max="${b.total || 1}"></progress>`,
			`通过 ${numberOf(b, "passed")} · 失败 ${numberOf(b, "failed")} · 错误 ${numberOf(b, "error")}<small class="subtext">无法判定 ${numberOf(b, "inconclusive")}</small>`,
			b.rounds + " / " + b.concurrency,
			esc(date(b.createdAt)),
			link("查看", "runs/" + b.id, "text-button"),
		]),
		batches.length ? "没有匹配的评测批次。" : "暂无 Docker 评测批次。",
	);
}
export function batchWizard(state, draft, step, selection, checks) {
	const statuses = ["选择案例", "执行配置", "预检与提交"];
	let body;
	if (step === 0) {
		body = state.cases.length
			? `<div class="toolbar inline">
			<input id="wizardQuery" aria-label="搜索待选案例" placeholder="搜索案例名称或标签">
			${button("全选筛选结果", "wizardSelect")}</div>
			<div id="wizardCases" class="checklist"></div>`
			: `<p class="empty">请先添加评测案例。</p><div class="buttons">
			${link("评测案例", "cases", "button")}${link("Agent 配置", "agents", "button")}</div>`;
	} else if (step === 1) {
		body = `<div class="form"><label class="wide">批次名称<input data-draft="name" value="${esc(draft.name)}" placeholder="例如 CLI 回归"></label>
			<label>批次执行 Agent<select data-draft="agentId">${opts(
				[
					["", "沿用案例绑定"],
					...state.agents.map(({ id, value }) => [id, value.name]),
				],
				draft.agentId,
			)}</select></label>
			<label>评分策略<select data-draft="policy">${opts([["", "沿用案例配置"], ...Object.entries(policy)], draft.policy)}</select></label>
			<label>重复轮数<input type="number" min="1" max="100" data-draft="rounds" value="${esc(draft.rounds)}"></label>
			<label>最大并发<input type="number" min="1" max="4" data-draft="concurrency" value="${esc(draft.concurrency)}"></label>
			<label class="wide">备注<textarea rows="2" data-draft="note">${esc(draft.note)}</textarea></label></div>`;
	} else {
		body = `<div id="preflight">${preflight(checks)}</div>
			<p><strong>${esc(draft.name)}</strong> · ${esc(state.agents.find(({ id }) => id === draft.agentId)?.value.name ?? "沿用案例绑定")} · ${esc(policy[draft.policy] ?? "沿用案例配置")}</p>
			<p class="muted">提交时保存案例材料、镜像 ID、Agent 配置和运行参数的快照。</p>`;
	}
	return (
		heading(
			"新建 Docker 评测批次",
			"选择案例，配置执行参数并检查本地镜像。",
			link("返回批次列表", "runs", "button"),
		) +
		`<section class="card table-card"><div class="toolbar steps" aria-label="新建批次步骤">${statuses
			.map(
				(label, i) =>
					`<span ${i === step ? 'aria-current="step"' : ""}>${esc(label)}</span>`,
			)
			.join("")}</div>
			<div class="pane">${body}<div id="wizardError" class="errorbox" role="alert"></div></div>
			<footer class="toolbar line"><span id="wizardCount">${count(selection, draft)}</span><div class="buttons">
			${step > 0 ? button("上一步", "back") : ""}
			${
				step < 2
					? button(
							"下一步",
							"next",
							"primary",
							step === 0 && !state.cases.length,
						)
					: button("重新预检", "preflight") +
						button(
							"提交批次",
							"submitBatch",
							"primary",
							!checks?.every((c) => !c.error),
						)
			}</div></footer></section>`
	);
}
export const count = (selection, draft) =>
	`${selection.size} 个案例 × ${draft.rounds || 0} 轮 = ${selection.size * draft.rounds} 次执行`;
export function wizardCases(entries, selection, agents) {
	return (
		entries
			.map(
				({ id, value }) => `<label class="pick-row">
		${checked(id, value.name, selection)}<span>${esc(value.name)}</span><small>${esc(value.module || "默认模块")} · ${esc(agentLabel(agents, value.agentId))}</small></label>`,
			)
			.join("") || '<p class="empty">没有匹配的案例。</p>'
	);
}
export function preflight(checks) {
	if (!checks) return '<p class="muted">正在检查案例和镜像…</p>';
	return checks
		.map(
			(c) => `<div class="check-outcome ${c.error ? "errorbox" : ""}">
		${tag(c.error ? "error" : "passed")} <strong>${esc(c.caseName)}</strong> ${c.agentName ? `<small>· 执行：${esc(c.agentName)}</small>` : ""} ${c.judgeAgentName ? `<small>· 裁判：${esc(c.judgeAgentName)}</small>` : ""} ${c.error ? esc(c.error) : `<code>${esc(c.image)}</code>`}</div>`,
		)
		.join("");
}
export function batchDetail(batch, filter) {
	const active = isActive(batch.status);
	return (
		heading(
			batch.name,
			`${batch.agentName} · ${batch.caseCount} 个案例 × ${batch.rounds} 轮 · 并发 ${batch.concurrency}`,
			link("返回批次列表", "runs", "button") +
				button("配置快照", "snapshot") +
				(batch.items.some((item) => canRetry(item.status))
					? button("重试失败项", "retryBatch", "primary")
					: "") +
				(active ? button("取消批次", "cancelBatch") : ""),
		) +
		`<div class="summary">${[
			["批次状态", tag(batch.status)],
			["已结束", batch.finished + " / " + batch.total],
			["通过", numberOf(batch, "passed")],
			[
				"失败 / 错误",
				numberOf(batch, "failed") + " / " + numberOf(batch, "error"),
			],
		]
			.map(
				([label, value]) =>
					`<div class="card"><small>${label}</small><strong>${value}</strong></div>`,
			)
			.join("")}</div>
		<section class="card table-card"><div class="toolbar line"><strong>案例执行</strong><div class="buttons">
		<select id="itemStatus" aria-label="执行状态">${opts(results(["passed", "failed", "error", "inconclusive", "running", "queued", "cancelled", "interrupted"]), filter)}</select>
		<a class="button" href="/api/docker-eval/batches/${esc(batch.id)}/export">导出摘要</a></div></div>
		<div id="batchItems">${batchItems(batch, filter)}</div></section>`
	);
}
export function batchItems(batch, filter) {
	return table(
		["案例", "轮次", "状态", "当前阶段", "尝试记录", "耗时", "操作"],
		batch.items
			.filter(({ status }) => !filter || filter === status)
			.map((item) => [
				esc(item.caseName),
				item.round ?? 1,
				tag(item.status),
				esc(
					item.status === "queued" ? "等待执行" : (stages[item.stage] ?? "—"),
				),
				`<select aria-label="尝试记录" data-attempt="${esc(item.id)}">${opts(
					item.attempts.map(({ id, status }, i) => [
						id,
						"第 " + (i + 1) + " 次 · " + (labels[status] ?? status),
					]),
					item.id,
				)}</select>`,
				time(item.durationMs),
				`<div class="buttons">${button("查看明细", "evidence:" + item.id, "text-button")}${canRetry(item.status) ? button("重试", "retryItem:" + item.id, "text-button") : ""}</div>`,
			]),
		"没有匹配的执行项。",
	);
}
