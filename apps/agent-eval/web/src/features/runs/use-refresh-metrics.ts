import { useQueryClient } from "@tanstack/react-query";
export function useRefreshMetrics(runId: string, itemId: string) {
	const client = useQueryClient();
	return () =>
		Promise.all(
			["overview", "items/" + itemId].map((path) =>
				client.invalidateQueries({
					queryKey: [`/api/runs/${runId}/${path}`],
					exact: true,
				}),
			),
		);
}
