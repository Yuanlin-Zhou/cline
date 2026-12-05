export function mountDockerPage(
	root: ShadowRoot,
	section: string,
	options: {
		id?: string;
		initialModule?: string;
		selected?: string[];
		navigate: (path: string, selected?: string[]) => void;
	},
): () => void;
