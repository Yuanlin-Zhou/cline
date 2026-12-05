import {
	AuditOutlined,
	CodeOutlined,
	FolderOpenOutlined,
	MenuFoldOutlined,
	MenuUnfoldOutlined,
	ProfileOutlined,
	SettingOutlined,
} from "@ant-design/icons";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App, Button as AntButton, ConfigProvider, Menu, Skeleton } from "antd";
import zhCN from "antd/locale/zh_CN";
import { lazy, Suspense, useState } from "react";
import { createRoot } from "react-dom/client";
import {
	createHashRouter,
	Navigate,
	NavLink,
	Outlet,
	RouterProvider,
	useLocation,
	useRouteError,
} from "react-router-dom";
import { Alert, Button, NoticesProvider } from "../components/ui";
import "../styles/app.css";
import "../styles/react.css";
import "../styles/antd.css";

const Cases = lazy(() =>
	import("../features/catalog/page").then((m) => ({ default: m.CasesPage })),
);
const Case = lazy(() =>
	import("../features/case-editor/page").then((m) => ({ default: m.CasePage })),
);
const Imports = lazy(() =>
	import("../features/imports/page").then((m) => ({ default: m.ImportsPage })),
);
const Runs = lazy(() =>
	import("../features/runs/page").then((m) => ({ default: m.RunsPage })),
);
const NewRun = lazy(() =>
	import("../features/runs/new").then((m) => ({ default: m.NewRunPage })),
);
const Run = lazy(() =>
	import("../features/runs/detail").then((m) => ({ default: m.RunPage })),
);
const Verifiers = lazy(() =>
	import("../features/verifiers/page").then((m) => ({
		default: m.VerifiersPage,
	})),
);
const Settings = lazy(() =>
	import("../features/settings/page").then((m) => ({
		default: m.SettingsPage,
	})),
);

const Scorers = lazy(() =>
	import("../features/scorers/page").then((m) => ({ default: m.ScorersPage })),
);
const DockerPage = lazy(() => import("../features/docker/page"));
const dockerTabs = {
	cases: "评测案例",
	runs: "评测批次",
	agents: "Agent 配置",
};
const destinations = [
	{ key: "cases", label: "案例集", icon: <FolderOpenOutlined /> },
	{ key: "docker", label: "Docker 评测", icon: <CodeOutlined /> },
	{ key: "runs", label: "评测批次", icon: <ProfileOutlined /> },
	{ key: "verifiers", label: "验证脚本", icon: <CodeOutlined /> },
	{ key: "scorers", label: "LLM 评分器", icon: <AuditOutlined /> },
	{ key: "settings", label: "运行配置", icon: <SettingOutlined /> },
];
const sidebarPreference = "agent-eval.sidebar.collapsed";
function Layout() {
	const [collapsed, setCollapsed] = useState(() => {
		try {
			return localStorage.getItem(sidebarPreference) === "true";
		} catch {
			return false;
		}
	});
	function toggleSidebar() {
		setCollapsed(!collapsed);
		try {
			localStorage.setItem(sidebarPreference, String(!collapsed));
		} catch {
			/* Storage can be unavailable in restricted browsers. */
		}
	}
	const route = useLocation();
	const dockerRoute = route.pathname.split("/")[2];
	const active = /^\/docker(?:\/|$)/.test(route.pathname)
		? "docker"
		: route.pathname.startsWith("/scorers")
			? "scorers"
			: route.pathname.startsWith("/run")
				? "runs"
				: route.pathname.startsWith("/verifiers")
					? "verifiers"
					: route.pathname.startsWith("/settings")
						? "settings"
						: "cases";
	return (
		<NoticesProvider>
			<a className="SkipLink" href="#app">
				跳转到主要内容
			</a>
			<div className="eval-shell">
				<aside className="eval-sidebar" data-collapsed={collapsed}>
					<NavLink
						className="sidebar-brand"
						aria-label="DevAgent / Agent Eval"
						to="/cases"
						title="DevAgent / Agent Eval"
					>
						{collapsed ? (
							"D"
						) : (
							<>
								DevAgent <span>/ Agent Eval</span>
							</>
						)}
					</NavLink>
					<nav id="global-navigation" aria-label="全局导航">
						<Menu
							mode="inline"
							inlineCollapsed={collapsed}
							selectedKeys={[
								active === "docker" ? "docker-" + dockerRoute : active,
							]}
							defaultOpenKeys={active === "docker" ? ["docker"] : []}
							items={destinations.map(({ key, label, icon }) =>
								key === "docker"
									? {
											key,
											icon,
											label,
											children: Object.entries(dockerTabs).map(
												([section, name]) => ({
													key: "docker-" + section,
													label: (
														<NavLink to={`/docker/${section}`}>{name}</NavLink>
													),
												}),
											),
										}
									: {
											key,
											icon,
											title: label,
											label: <NavLink to={`/${key}`}>{label}</NavLink>,
										},
							)}
						/>
					</nav>
					<AntButton
						className="sidebar-toggle"
						type="text"
						onClick={toggleSidebar}
						aria-controls="global-navigation"
						aria-expanded={!collapsed}
						aria-label={collapsed ? "展开导航" : "收起导航"}
						title={collapsed ? "展开导航" : "收起导航"}
						icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
					>
						{collapsed ? null : "收起导航"}
					</AntButton>
				</aside>
				<main id="app" className="AppMain" tabIndex={-1}>
					<Suspense fallback={<Skeleton active />}>
						<Outlet />
					</Suspense>
				</main>
			</div>
		</NoticesProvider>
	);
}
function RouteError() {
	const error = useRouteError();
	return (
		<main className="AppMain">
			<Alert>{error instanceof Error ? error.message : "页面加载失败"}</Alert>
			<Button
				type="button"
				className="btn"
				onClick={() => {
					location.hash = "/cases";
					location.reload();
				}}
			>
				重新加载
			</Button>
		</main>
	);
}
const router = createHashRouter([
	{
		element: <Layout />,
		errorElement: <RouteError />,
		children: [
			{ index: true, element: <Navigate to="/cases" replace /> },
			{ path: "cases/:moduleId?", element: <Cases /> },
			{ path: "case/new", element: <Case /> },
			{ path: "case/:id", element: <Case /> },
			{ path: "import", element: <Imports /> },
			{
				path: "docker",
				children: [
					{ index: true, element: <Navigate replace to="cases" /> },
					{
						path: "cases",
						element: <DockerPage key="cases" section="cases" />,
					},
					{
						path: "cases/new",
						element: <DockerPage key="case-new" section="case-new" />,
					},
					{
						path: "agents",
						element: <DockerPage key="agents" section="agents" />,
					},
					{ path: "runs", element: <DockerPage key="runs" section="runs" /> },
					{ path: "runs/new", element: <DockerPage key="new" section="new" /> },
					{
						path: "runs/:id",
						element: <DockerPage key="batch" section="batch" />,
					},
					{ path: "compare", element: <Navigate replace to="/docker/runs" /> },
				],
			},
			{ path: "runs", element: <Runs /> },
			{ path: "run/new", element: <NewRun /> },
			{ path: "run/:id", element: <Run /> },
			{ path: "verifiers", element: <Verifiers /> },
			{ path: "settings", element: <Settings /> },
			{ path: "scorers", element: <Scorers /> },
			{ path: "*", element: <Navigate to="/cases" replace /> },
		],
	},
]);
const queryClient = new QueryClient({
	defaultOptions: {
		queries: {
			staleTime: 10000,
			retry: (count, error: any) =>
				error?.status >= 400 && error?.status < 500 ? false : count < 1,
			refetchOnWindowFocus: false,
		},
		mutations: { retry: false },
	},
});
queryClient.setQueryDefaults(["trial-state"], { gcTime: Infinity });
createRoot(document.getElementById("root")!).render(
	<ConfigProvider
		wave={{ disabled: true }}
		button={{ autoInsertSpace: false }}
		locale={zhCN}
		theme={{
			token: { colorPrimary: "#1677ff", borderRadius: 8, fontSize: 14 },
			components: { Card: { headerFontSize: 16 } },
		}}
	>
		<App>
			<QueryClientProvider client={queryClient}>
				<RouterProvider router={router} />
			</QueryClientProvider>
		</App>
	</ConfigProvider>,
);
