export function mountDockerPage(root, section) {
	const $ = (id) => root.getElementById(id);
	const esc = (v) =>
		String(v ?? "").replace(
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
	const api = async (route, data) => {
		const r = await fetch(
			"/api/docker-eval/" + route,
			data === undefined
				? {}
				: {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify(data),
					},
		);
		const v = await r.json();
		if (!r.ok) throw Error(v.error || "请求失败");
		return v;
	};
	const labels = {
		queued: "排队中",
		running: "执行中",
		started: "执行中",
		completed: "完成",
		passed: "通过",
		failed: "未通过",
		error: "错误",
		inconclusive: "无法判定",
		cancelled: "已取消",
		interrupted: "已中断",
		pending: "待执行",
		skipped: "跳过",
	};
	const policy = {
		scripts: "脚本决定",
		llm: "LLM 决定",
		all: "两者均通过",
		any: "任一通过",
	};
	const stages = {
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
	};
	const tag = (s) =>
		'<span class="tag ' + esc(s) + '">' + esc(labels[s] || s) + "</span>";
	const time = (ms) =>
		ms == null ? "—" : ms < 1000 ? ms + " ms" : (ms / 1000).toFixed(1) + " s";
	const opts = (items, val) =>
		items
			.map(
				([k, v]) =>
					'<option value="' +
					esc(k) +
					'" ' +
					(k === val ? "selected" : "") +
					">" +
					esc(v) +
					"</option>",
			)
			.join("");
	let lastDetail = "";
	let state = { cases: [], agents: [], runs: [] },
		tab = section,
		selected = "",
		selectedCase = "",
		selectedAgent = "",
		override = "",
		editing = null,
		kind = "",
		busy = false,
		loading = false,
		viewToken = 0;
	async function refresh() {
		state = await api("state");
	}
	function alertError(e) {
		$("error").textContent = e.message || String(e);
	}
	function table() {
		const list = state[tab];
		return (
			'<div class="line top"><h2>' +
			(tab === "cases" ? "案例" : "Agent 配置") +
			'</h2><button class="primary" id="new">新增' +
			(tab === "cases" ? "案例" : " Agent") +
			'</button></div><section class="card">' +
			(list.length
				? list
						.map(
							(x) =>
								'<div class="listrow"><strong>' +
								esc(x.value.name) +
								"</strong><code>" +
								esc(x.value.image || x.value.model) +
								"</code><small>修订 " +
								x.revision +
								'</small><button data-edit="' +
								esc(x.id) +
								'">编辑</button></div>',
						)
						.join("")
				: '<p class="empty">尚无配置。请先新增' +
					(tab === "cases" ? "一个案例" : "一个 Agent") +
					"。</p>") +
			"</section>"
		);
	}
	let compareCase = "";
	async function comparison() {
		const selection = $("compareCase");
		if (!selection) return;
		compareCase = selection.value;
		const chosen = compareCase;
		const runs = await api("compare/" + chosen);
		if (tab !== "compare" || chosen !== compareCase) return;
		$("comparison").innerHTML = runs.length
			? "<table><thead><tr>" +
				[
					"Agent / 模型",
					"运行时间",
					"结论",
					"轮次",
					"输入 / 输出 token",
					"任务耗时",
					"脚本",
					"LLM",
				]
					.map((x) => "<th>" + x + "</th>")
					.join("") +
				"</tr></thead><tbody>" +
				runs
					.map(
						(r) =>
							"<tr><td><strong>" +
							esc(r.agentName) +
							"</strong><br><small>" +
							esc(r.model) +
							"</small></td><td>" +
							esc(new Date(r.createdAt).toLocaleString()) +
							"</td><td>" +
							tag(r.status) +
							"</td><td>" +
							esc(r.steps ?? "—") +
							"</td><td>" +
							esc(r.input ?? "—") +
							" / " +
							esc(r.output ?? "—") +
							"</td><td>" +
							time(r.durationMs) +
							"</td><td>" +
							(r.scripts == null ? "—" : tag(r.scripts ? "passed" : "failed")) +
							"</td><td>" +
							esc(r.score ?? "—") +
							"</td></tr>",
					)
					.join("") +
				"</tbody></table>"
			: '<p class="empty">尚无该案例的运行记录</p>';
	}
	function draw() {
		lastDetail = "";
		if (tab === "compare") {
			$("page").innerHTML =
				'<h2>结果对比</h2><section class="card"><label class="filter">选择案例<select id="compareCase">' +
				opts(
					state.cases.map((x) => [x.id, x.value.name]),
					compareCase,
				) +
				'</select></label><div id="comparison"></div></section>';
			$("compareCase").onchange = () => comparison().catch(alertError);
			if (state.cases.length) comparison().catch(alertError);
			else $("comparison").textContent = "尚无案例";
			return;
		}
		if (tab !== "runs") {
			$("page").innerHTML = table();
			$("new").onclick = () => editor(tab);
			root.querySelectorAll("[data-edit]").forEach((button) => {
				button.onclick = async () => {
					const section = tab;
					try {
						const record = await api(section + "/" + button.dataset.edit);
						if (tab === section) editor(section, record);
					} catch (error) {
						alertError(error);
					}
				};
			});
			return;
		}
		if ((!state.cases.length || !state.agents.length) && !state.runs.length) {
			const needsCase = !state.cases.length;
			$("page").innerHTML =
				'<section class="card setup"><h2>准备第一次评测</h2><p>' +
				(needsCase
					? "先添加案例，指定本地镜像、任务和验收脚本。"
					: "案例已就绪。配置一个 Agent 后即可开始运行。") +
				'</p><a class="button primary" href="#/docker/' +
				(needsCase ? 'cases">添加案例' : 'agents">配置 Agent') +
				"</a><details><summary>试跑内置示例</summary><p>保持 Web 服务运行，在评测系统目录的新终端执行：</p><pre>docker build -t agent-eval-quickstart:max-v1 examples/docker-quickstart\nbun examples/docker-quickstart/start.ts " +
				esc(location.origin) +
				"</pre><p>示例通过固定 CLI 修复一行代码，无需模型密钥。</p></details></section>";
			return;
		}
		$("page").innerHTML =
			'<h2>发起评测</h2><section class="card launch"><label>案例<select id="case">' +
			opts(
				state.cases.map((x) => [x.id, x.value.name]),
				selectedCase,
			) +
			'</select></label><label>Agent<select id="agent">' +
			opts(
				state.agents.map((x) => [x.id, x.value.name]),
				selectedAgent,
			) +
			'</select></label><label>最终判定<select id="policy">' +
			opts([["", "沿用案例配置"], ...Object.entries(policy)], override) +
			'</select></label><button class="primary" id="launch">开始运行</button></section><div class="grid"><section class="card"><h2>运行记录</h2><div id="history"></div></section><section class="card sections" id="detail"></section></div>';
		$("launch").disabled = !state.cases.length || !state.agents.length;
		$("case").onchange = (e) => (selectedCase = e.target.value);
		$("agent").onchange = (e) => (selectedAgent = e.target.value);
		$("policy").onchange = (e) => (override = e.target.value);
		$("launch").onclick = async () => {
			if (busy) return;
			busy = true;
			$("launch").disabled = true;
			lastDetail = "";
			$("detail").textContent = "正在提交运行…";
			try {
				const r = await api("runs", {
					caseId: $("case").value,
					agentId: $("agent").value,
					policy: override || undefined,
				});
				selected = r.id;
				await refresh();
				await details();
				$("error").textContent = "";
			} catch (e) {
				alertError(e);
			} finally {
				busy = false;
				if ($("launch")) $("launch").disabled = false;
			}
		};
		details().catch(alertError);
	}
	function history() {
		if (!$("history")) return;
		$("history").innerHTML =
			state.runs
				.map(
					(r) =>
						'<button class="item ' +
						(r.id === selected ? "selected" : "") +
						'" data-run="' +
						esc(r.id) +
						'"><div class="line"><strong>' +
						esc(r.caseName) +
						"</strong>" +
						tag(r.status) +
						"</div><small>" +
						esc(r.agentName) +
						" · " +
						esc(new Date(r.createdAt).toLocaleString()) +
						"</small></button>",
				)
				.join("") || '<p class="empty">暂无运行记录</p>';
		root.querySelectorAll("[data-run]").forEach(
			(b) =>
				(b.onclick = () => {
					selected = b.dataset.run;
					details().catch(alertError);
				}),
		);
	}
	async function details() {
		if (tab !== "runs") return;
		const token = ++viewToken;
		selected ||= state.runs[0]?.id || "";
		history();
		if (!selected) {
			$("detail").innerHTML =
				'<h2>运行详情</h2><p class="empty">开始运行后，这里会显示评测进度和结果。</p>';
			return;
		}
		const r = await api("runs/" + selected);
		if (token !== viewToken || tab !== "runs") return;
		const signature = JSON.stringify([
			r.id,
			r.status,
			r.events.length,
			r.durationMs,
			r.hasPatch,
		]);
		if (lastDetail === signature) return;
		lastDetail = signature;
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
			esc(task.image) +
			" · " +
			esc(policy[task.policy || "scripts"]) +
			" · 案例 r" +
			r.snapshot.caseRevision +
			" / Agent r" +
			r.snapshot.agentRevision +
			"</small></div>" +
			tag(r.status) +
			'</div><div class="buttons">' +
			(active
				? '<button id="cancel">取消运行</button>'
				: '<button id="retry">按原配置重试</button>') +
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
		if ($("cancel")) $("cancel").onclick = () => action("cancel", r.id);
		if ($("retry")) $("retry").onclick = () => action("retry", r.id);
	}
	async function action(which, id) {
		if (busy) return;
		busy = true;
		try {
			const v = await api("runs/" + id + "/" + which, {});
			selected = v.id;
			await refresh();
			await details();
		} catch (e) {
			alertError(e);
		} finally {
			busy = false;
		}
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
	function editor(k, x) {
		kind = k;
		editing = x;
		const v = x?.value || {},
			f = field;
		$("formError").textContent = "";
		$("title").textContent =
			(x ? "编辑" : "新增") + (k === "cases" ? "案例" : " Agent");
		let content = f("name", "名称", v.name, "text", true);
		if (k === "cases") {
			content +=
				f("image", "本地镜像", v.image) +
				f("repoPath", "容器内仓库路径", v.repoPath || "/repo") +
				f("execPath", "Agent 执行目录", v.execPath || "/") +
				f("policy", "最终判定", v.policy || "scripts", Object.entries(policy)) +
				f("timeoutMs", "执行超时（毫秒）", v.timeoutMs ?? 300000, "number") +
				f("issue", "issue.md · 任务描述", v.issue, "area", true) +
				f("reference", "reference.txt · 裁判参考", v.reference, "area", true) +
				f("failToPass", "fail_to_pass.sh", v.failToPass, "area") +
				f("passToPass", "pass_to_pass.sh", v.passToPass, "area") +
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
				) +
				f("endpoint", "裁判 API 完整地址（可选）", v.judge?.endpoint) +
				f("judgeModel", "裁判模型", v.judge?.model) +
				f("threshold", "通过阈值", v.judge?.threshold ?? 80, "number") +
				f("judgeEnv", "裁判凭据环境变量", v.judge?.apiKeyEnv);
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
		$("editor").showModal();
	}
	$("dismiss").onclick = () => $("editor").close();
	$("edit").onsubmit = async (e) => {
		e.preventDefault();
		if (busy) return;
		busy = true;
		const button = e.submitter;
		button.disabled = true;
		try {
			const v = {};
			for (const el of $("fields").querySelectorAll("input,textarea,select"))
				v[el.id.slice(2)] = el.value;
			if (kind === "cases") {
				v.timeoutMs = Number(v.timeoutMs);
				if (v.endpoint)
					v.judge = {
						endpoint: v.endpoint,
						model: v.judgeModel,
						threshold: Number(v.threshold),
						apiKeyEnv: v.judgeEnv || undefined,
					};
				for (const key of ["endpoint", "judgeModel", "threshold", "judgeEnv"])
					delete v[key];
				for (const key of ["includePaths", "excludePaths"])
					v[key] = v[key]
						.split("\n")
						.map((s) => s.trim())
						.filter(Boolean);
			} else
				v.env = v.env
					.split("\n")
					.map((s) => s.trim())
					.filter(Boolean);
			await api(kind, {
				id: editing?.id,
				revision: editing?.revision,
				value: { ...editing?.value, ...v, judge: v.judge },
			});
			await refresh();
			$("editor").close();
			draw();
		} catch (err) {
			$("formError").textContent = err.message;
		} finally {
			busy = false;
			button.disabled = false;
		}
	};
	const timer = setInterval(async () => {
		if (loading || busy || tab !== "runs" || $("editor").open) return;
		loading = true;
		try {
			if (!$("detail")) {
				const previousCases = state.cases.length,
					previousAgents = state.agents.length;
				await refresh();
				if (
					state.runs.length ||
					state.cases.length !== previousCases ||
					state.agents.length !== previousAgents
				)
					draw();
			} else {
				state.runs = await api("runs");
				await details();
			}
		} catch (e) {
			alertError(e);
		} finally {
			loading = false;
		}
	}, 1800);
	refresh().then(draw).catch(alertError);

	return () => {
		clearInterval(timer);
		++viewToken;
	};
}
