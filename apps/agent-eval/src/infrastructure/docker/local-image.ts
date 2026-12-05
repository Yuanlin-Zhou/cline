import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

type ImageCheck =
	| { status: "ready"; image: string; imageId: string }
	| {
			status: "image_missing" | "invalid_reference" | "executor_error";
			image: string;
			message: string;
	  };

/** Inspect in the executor's Docker context. Subsequent stages must use imageId. */
export async function checkLocalImage(image: string): Promise<ImageCheck> {
	if (!image || /\s/.test(image) || image.startsWith("-")) {
		return {
			status: "invalid_reference",
			image,
			message: "请输入有效的镜像引用",
		};
	}
	try {
		const { stdout } = await exec(
			"docker",
			["image", "inspect", "--format", "{{.Id}}", "--", image],
			{ timeout: 15000, windowsHide: true },
		);
		const imageId = stdout.trim();
		if (!/^sha256:[0-9a-f]{64}$/.test(imageId)) {
			throw new Error("Docker 未返回有效的镜像 ID");
		}
		return { status: "ready", image, imageId };
	} catch (error) {
		const diagnostic =
			error instanceof Error && "stderr" in error
				? String(error.stderr).trim()
				: "";
		const message =
			diagnostic || (error instanceof Error ? error.message : String(error));
		if (
			/^(?:Error response from daemon: |Error: )?No such image:/im.test(
				diagnostic,
			)
		) {
			return { status: "image_missing", image, message };
		}
		if (/invalid reference format/i.test(diagnostic)) {
			return { status: "invalid_reference", image, message };
		}
		return { status: "executor_error", image, message };
	}
}
