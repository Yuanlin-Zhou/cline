"""Convert Cline session exports to ContextBench prediction JSONL, offline.

Run with ``python -m contextbench.convert_cline --help``. Only tool results
are evidence; neither prompts, edit requests nor compaction summaries count.
"""

import argparse
import csv
import json
import posixpath
import re
import shlex
from collections import Counter
from pathlib import Path


PROJECT = Path(__file__).resolve().parents[1]


def relative_path(path, root, cwd=None):
    """Lexically normalize paths without depending on the modified worktree."""
    path = str(path).strip().replace("\\", "/")
    root = posixpath.normpath(root)
    if not path or any(c in path for c in ("$", "*", "?", "\n")):
        return None
    absolute = posixpath.normpath(posixpath.join(cwd or root, path))
    if not absolute.startswith(root.rstrip("/") + "/"):
        return None
    rel = absolute[len(root.rstrip("/")) + 1:]
    if any(p in {".git", "node_modules"} for p in rel.split("/")):
        return None
    return rel


def merge_spans(spans):
    result = {}
    for path, intervals in sorted(spans.items()):
        merged = []
        for start, end in sorted(intervals):
            if start < 1 or end < start:
                continue
            if merged and start <= merged[-1]["end"] + 1:
                merged[-1]["end"] = max(end, merged[-1]["end"])
            else:
                merged.append({"start": start, "end": end})
        if merged:
            result[path] = merged
    return result


def add_line(spans, path, number):
    if path and number > 0:
        spans.setdefault(path, []).append((number, number))


def parse_search(text, root, spans):
    current = None
    for line in text.splitlines():
        header = re.fullmatch(r"(.+?):(\d+):(\d+)\s*", line)
        if header:
            current = relative_path(header[1], root)
            continue
        numbered = re.match(r"^\s*>?\s*(\d+):(?: |$)", line)
        if numbered and current:
            add_line(spans, current, int(numbered[1]))
        elif line.strip():
            current = None


def parse_command(command, output, root, spans):
    """Recognize a deliberately small shell grammar; never execute commands.

    Accept optional `cd DIR &&`, one source reader and optional `| head -N`.
    Ambiguous compound commands are reported instead of guessing line ranges.
    """
    try:
        lexer = shlex.shlex(command, posix=True, punctuation_chars=";&|<>")
        lexer.whitespace_split = True
        lexer.commenters = ""
        tokens = list(lexer)
    except ValueError:
        return "invalid_shell"
    cwd = root
    if len(tokens) >= 3 and tokens[0] == "cd" and tokens[2] == "&&":
        cwd = posixpath.normpath(posixpath.join(root, tokens[1]))
        tokens = tokens[3:]
    if not tokens:
        return "empty_command"
    if "|" in tokens:
        i = tokens.index("|")
        tail = tokens[i + 1:]
        if not (len(tail) == 2 and tail[0] == "head" and re.fullmatch(r"-\d+", tail[1])):
            return "unsupported_pipeline"
        tokens = tokens[:i]
    if any(t in {";", "&&", "||", "|", "&", ">", ">>", "<", "<<", ">&"} for t in tokens):
        return "compound_or_redirected_command"
    if re.search(r"\[Command exited with code [1-9]|command not found|No such file or directory", output):
        return "command_error"
    if re.search(r"truncat|partial output|still starting or running", output, re.I):
        return "truncated_or_partial_output"
    name = tokens[0]
    start, stop, path = 1, None, None
    if name == "sed" and len(tokens) == 4 and tokens[1] == "-n":
        match = re.fullmatch(r"(\d+)(?:,(\d+))?p", tokens[2])
        if not match:
            return "unsupported_sed"
        start, stop = int(match[1]), int(match[2] or match[1])
        path = relative_path(tokens[3], root, cwd)
    elif name == "cat" and len(tokens) == 2 and not tokens[1].startswith("-"):
        path = relative_path(tokens[1], root, cwd)
    elif name == "head":
        if len(tokens) == 3 and re.fullmatch(r"-\d+", tokens[1]):
            stop, path = int(tokens[1][1:]), relative_path(tokens[2], root, cwd)
        elif len(tokens) == 4 and tokens[1] == "-n" and tokens[2].isdigit():
            stop, path = int(tokens[2]), relative_path(tokens[3], root, cwd)
        elif len(tokens) == 2 and not tokens[1].startswith("-"):
            stop, path = 10, relative_path(tokens[1], root, cwd)
        else:
            return "unsupported_head"
    elif name in {"grep", "rg"}:
        # Require line numbers, reject count/list/inverted/only-match modes.
        flags = [t for t in tokens[1:] if t.startswith("-")]
        if not any("n" in f and not f.startswith("--") for f in flags):
            return "search_without_line_numbers"
        if any(f.startswith("--") or any(c in f[1:] for c in "clLvqo") for f in flags):
            return "unsupported_search_flags"
        # Option arguments and ambiguous single-file outputs are not guessed.
        single = None
        if len(tokens) == 4 and tokens[1].startswith("-"):
            single = relative_path(tokens[3], root, cwd)
        found = False
        for line in output.splitlines():
            hit = re.match(r"^(.+?)[:-](\d+)[:-]", line)
            if hit:
                path = relative_path(hit[1], root, cwd)
                if path:
                    add_line(spans, path, int(hit[2]))
                    found = True
            elif single:
                hit = re.match(r"^(\d+)[:-]", line)
                if hit:
                    add_line(spans, single, int(hit[1]))
                    found = True
        return "extracted" if found else "no_locatable_search_output"
    else:
        return "unsupported_command"
    if not path:
        return "outside_repository_or_unsupported_path"
    count = len(output.splitlines())
    if not count:
        return "empty_output"
    end = start + count - 1
    if stop is not None:
        end = min(end, stop)
    spans.setdefault(path, []).append((start, end))
    return "extracted"


def convert_session(messages_path, task):
    messages_path = Path(messages_path)
    metadata_path = messages_path.with_name(messages_path.name.replace(".messages.json", ".json"))
    metadata = json.loads(metadata_path.read_text())
    root = metadata.get("workspace_root") or metadata.get("cwd")
    if not root or not posixpath.isabs(root):
        raise ValueError(f"Missing absolute workspace_root/cwd: {metadata_path}")
    data = json.loads(messages_path.read_text())
    if not isinstance(data.get("messages"), list):
        raise ValueError(f"Missing messages array: {messages_path}")
    calls, steps, union = {}, [], {}
    counts, skipped = Counter(), []
    seen_results = set()
    for message_index, message in enumerate(data["messages"]):
        content = message.get("content", [])
        if not isinstance(content, list):
            continue
        for block in content:
            if not isinstance(block, dict):
                continue
            if block.get("type") == "tool_use":
                calls[block.get("id")] = block
                continue
            if block.get("type") != "tool_result":
                continue
            call_id = block.get("tool_use_id")
            signature = (call_id, json.dumps(block, sort_keys=True))
            if signature in seen_results:
                counts["duplicate_result"] += 1
                continue
            seen_results.add(signature)
            call = calls.get(call_id, {})
            name = call.get("name") or block.get("name")
            counts[f"tool:{name}"] += 1
            if name not in {"read_files", "search_codebase", "run_commands"}:
                continue
            spans = {}
            entries = block.get("content", [])
            if not isinstance(entries, list):
                skipped.append({"message_index": message_index, "tool": name, "reason": "unsupported_result_format"})
                continue
            for index, entry in enumerate(entries):
                if not isinstance(entry, dict):
                    continue
                query, output = entry.get("query", ""), entry.get("result", "")
                reason = "extracted"
                if block.get("is_error") or entry.get("success") is False:
                    reason = "failed_tool_result"
                elif not isinstance(output, str):
                    reason = "non_text_result"
                elif name == "read_files":
                    path = relative_path(re.sub(r":\d+(?:-\d+)?$", "", query), root)
                    numbers = re.findall(r"^\s*(\d+)\s*\|", output, re.M)
                    for n in numbers:
                        add_line(spans, path, int(n))
                    if not path or not numbers:
                        reason = "no_locatable_read_output"
                elif name == "search_codebase":
                    parse_search(output, root, spans)
                    if not spans:
                        reason = "no_locatable_search_output"
                else:
                    commands = call.get("input", {}).get("commands", [])
                    # Exported query labels can be truncated. Use the paired call.
                    command = commands[index] if index < len(commands) else query
                    reason = parse_command(command, output, root, spans)
                    query = command
                counts[reason] += 1
                if reason != "extracted":
                    skipped.append({"message_index": message_index, "tool_use_id": call_id,
                                    "tool": name, "query": query, "reason": reason})
            normalized = merge_spans(spans)
            if normalized:
                steps.append({"files": sorted(normalized), "spans": normalized,
                              "tool": name, "tool_use_id": call_id, "message_index": message_index})
                for path, ranges in spans.items():
                    union.setdefault(path, []).extend(ranges)
    final = merge_spans(union)
    if not final:
        raise ValueError(f"No retrievable context extracted: {messages_path}")
    record = {
        "instance_id": task["instance_id"], "repo_url": task["repo_url"],
        "commit": task["base_commit"], "model_patch": "",
        "traj_data": {"pred_steps": steps, "pred_files": sorted(final), "pred_spans": final},
        "conversion": {"source": str(messages_path.resolve()), "session_id": metadata.get("session_id"),
                       "task_dir": task["task_dir"], "policy": "observed_tool_results",
                       "line_coordinates": "recorded_workspace_lines", "model_patch_available": False},
    }
    report = {"task_dir": task["task_dir"], "instance_id": task["instance_id"],
              "source": str(messages_path.resolve()), "steps": len(steps), "files": len(final),
              "lines": sum(r["end"] - r["start"] + 1 for ranges in final.values() for r in ranges),
              "counts": dict(counts), "skipped": skipped}
    return record, report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, default=PROJECT / "com_devagent",
                        help="Export root, one session directory, or one .messages.json")
    parser.add_argument("--issues", type=Path, default=PROJECT / "eval_result/issues.csv")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--report", type=Path, help="Default: OUT.report.json")
    args = parser.parse_args()
    with args.issues.open(encoding="utf-8-sig", newline="") as handle:
        tasks = {r["task_dir"]: r for r in csv.DictReader(handle)}
    if args.input.is_file():
        paths = [args.input]
    elif args.input.name.endswith("-cline-eval-traj"):
        paths = sorted(args.input.glob("*.messages.json"))
    else:
        paths = sorted(args.input.glob("*-cline-eval-traj/*.messages.json"))
    if not paths:
        parser.error("No .messages.json session exports found")
    records, reports, seen = [], [], set()
    for path in paths:
        task_name = path.parent.name.removesuffix("-cline-eval-traj")
        if task_name not in tasks:
            parser.error(f"No task mapping for {path} in {args.issues}")
        if task_name in seen:
            parser.error(f"Multiple sessions for {task_name}; select one .messages.json explicitly")
        seen.add(task_name)
        record, report = convert_session(path, tasks[task_name])
        records.append(record)
        reports.append(report)
    report_path = args.report or Path(str(args.out) + ".report.json")
    protected = {p.resolve() for p in paths} | {args.issues.resolve()}
    protected |= {p.with_name(p.name.replace(".messages.json", ".json")).resolve() for p in paths}
    if args.out.resolve() in protected or report_path.resolve() in protected or args.out.resolve() == report_path.resolve():
        parser.error("Output paths must be distinct from each other and input files")
    args.out.parent.mkdir(parents=True, exist_ok=True)
    report_path.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in records), encoding="utf-8")
    report_path.write_text(json.dumps({"sessions": reports, "limitations": [
        "Unsupported shell commands are omitted; see skipped entries. No logged commands are executed.",
        "Line numbers reflect the workspace when read, without remapping edits to base_commit.",
        "Steps count nonempty retrieval tool results, not all agent turns.",
        "No model patch is inferred. Existing evaluate.py falls back to gold patch: ignore EditLoc results.",
    ]}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for r in reports:
        print(f"{r['task_dir']}: {r['steps']} steps, {r['files']} files, {r['lines']} lines")
    print(f"Wrote {len(records)} predictions: {args.out}\nReport: {report_path}")


if __name__ == "__main__":
    main()
