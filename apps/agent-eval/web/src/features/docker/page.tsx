import { useEffect, useRef } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { mountDockerPage } from "./controller.js";
import stylesheet from "./styles.css?inline";
import panel from "./panel.html?raw";

export default function DockerPage({ section }: { section: string }) {
	const host = useRef<HTMLDivElement>(null);
	const { id } = useParams();
	const { search, state } = useLocation();
	const navigate = useNavigate();
	useEffect(() => {
		const root =
			host.current!.shadowRoot ?? host.current!.attachShadow({ mode: "open" });
		root.innerHTML = `<style>${stylesheet}</style>${panel}`;
		return mountDockerPage(root, section, {
			id,
			initialModule: new URLSearchParams(search).get("module") ?? "",
			selected: state?.selected,
			navigate: (path, selected) => navigate(path, { state: { selected } }),
		});
	}, [section, id, search, state, navigate]);
	return <div ref={host} />;
}
