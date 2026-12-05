export function mountDockerPage(
	root: ShadowRoot,
	section: string,
	options: {
		id?: string;
		selected?: string[];
		navigate: (path: string, selected?: string[]) => void;
	},
): () => void;
