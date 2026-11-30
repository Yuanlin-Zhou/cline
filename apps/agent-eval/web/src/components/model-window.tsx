import type { TokenEncoding } from "../../../src/contracts/token-window";
import { Field, Select, Text } from "./ui";

type WindowSettings = {
	contextWindowTokens?: number;
	tokenEncoding?: TokenEncoding;
};
export function ModelWindow({
	value,
	onChange,
}: {
	value: WindowSettings;
	onChange: (settings: WindowSettings) => void;
}) {
	return (
		<>
			<Field label="上下文窗口（token）">
				<Text
					type="number"
					min={1}
					placeholder="例如 128000"
					value={value.contextWindowTokens}
					onChange={(v) =>
						onChange({ contextWindowTokens: v ? Number(v) : undefined })
					}
				/>
			</Field>
			<Field
				label="Token 计数编码"
				hint="内网模型请选择兼容编码；与服务端编码不同时，计数为估算值。"
			>
				<Select
					value={value.tokenEncoding ?? ""}
					options={[
						["", "自动选择"],
						["o200k_base", "o200k_base"],
						["cl100k_base", "cl100k_base"],
					]}
					onChange={(v) =>
						onChange({ tokenEncoding: v ? (v as TokenEncoding) : undefined })
					}
				/>
			</Field>
		</>
	);
}
