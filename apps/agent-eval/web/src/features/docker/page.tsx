import { useEffect, useRef } from "react";
import { mountDockerPage } from "./controller.js";
import stylesheet from "./styles.css?inline";
import panel from "./panel.html?raw";

export default function DockerPage({ section }: { section: string }) {
	const host = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const root =
			host.current!.shadowRoot ?? host.current!.attachShadow({ mode: "open" });
		root.innerHTML = `<style>${stylesheet}</style>${panel}`;
		return mountDockerPage(root, section);
	}, [section]);
	return <div ref={host} />;
}
