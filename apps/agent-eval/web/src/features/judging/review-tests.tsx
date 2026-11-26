import { Button, Collapse, Input, Select, Space } from "antd";
import type { ReviewTest } from "../../../../src/contracts/review-tests";

export function ReviewTests({
	value,
	onChange,
}: {
	value: ReviewTest[];
	onChange: (v: ReviewTest[]) => void;
}) {
	const update = (i: number, patch: Partial<ReviewTest>) =>
		onChange(value.map((row, k) => (k === i ? { ...row, ...patch } : row)));
	return (
		<>
			<p className="form-hint">
				无需配置单测即可按参考答案、文件修改和任务结果评分。
			</p>
			<Collapse
				items={[
					{
						key: "tests",
						label: `附加测试证据（可选） · ${value.length} 项`,
						children: (
							<Space direction="vertical" style={{ width: "100%" }}>
								<p>
									平台用 pytest
									在修改前后独立运行同一测试。文件路径相对于管理员配置的测试目录。
								</p>
								{value.map((row, i) => (
									<Space wrap key={i}>
										<Input
											aria-label="测试文件"
											placeholder="tests/test_sort.py"
											value={row.file}
											onChange={(e) => update(i, { file: e.target.value })}
										/>
										<Input
											aria-label="pytest 测试 ID"
											placeholder="test_order"
											value={row.test}
											onChange={(e) => update(i, { test: e.target.value })}
										/>
										<Select
											value={row.group}
											options={["FAIL_TO_PASS", "PASS_TO_PASS"].map(
												(value) => ({ value, label: value }),
											)}
											onChange={(group) => update(i, { group })}
										/>
										<Button
											danger
											onClick={() => onChange(value.filter((_, k) => k !== i))}
										>
											移除
										</Button>
									</Space>
								))}
								<Button
									onClick={() =>
										onChange([
											...value,
											{ file: "", test: "", group: "FAIL_TO_PASS" },
										])
									}
								>
									添加测试
								</Button>
							</Space>
						),
					},
				]}
			/>
		</>
	);
}
