"""JSON stdin/stdout bridge. Read baseline blobs from Git, never the worktree."""
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from contextbench.convert_cline import convert_session, merge_spans, relative_path
from contextbench.metrics.compute import compute_granularity_metrics, compute_trajectory_metrics
from contextbench.parsers.trajectory import parse_trajectory
from contextbench.parsers.gold import Gold
from contextbench.extractors import extract_def_set_in_spans
from contextbench.metrics.compute import _step_to_byte_spans, _step_to_line_intervals


def git(repo, *args):
    return subprocess.run(['git', '-C', repo, *args], check=True, capture_output=True, timeout=30).stdout


def calculate(data):
    config = data['config']
    repo = config['repository']
    commit = config['baseCommit']
    if not re.fullmatch(r'[0-9a-fA-F]{40}', commit):
        raise ValueError('baseCommit 必须是完整的 40 位 Git commit SHA')
    resolved = git(repo, 'rev-parse', '--verify', commit + '^{commit}').decode().strip()
    gold_rows = config['goldContext']
    if not isinstance(gold_rows, list):
        raise ValueError('goldContext 必须是标注数组')
    for row in gold_rows:
        if not isinstance(row, dict) or not isinstance(row.get('file'), str):
            raise ValueError('每条 gold 标注必须包含 file、start_line、end_line')
        if any(type(row.get(k)) is not int or row[k] < 1 for k in ['start_line', 'end_line']) or row['end_line'] < row['start_line']:
            raise ValueError('gold 行区间必须是从 1 开始的闭区间')
    with tempfile.TemporaryDirectory(prefix='context-eval-') as temp:
        root = Path(temp)
        messages = root / 'session.messages.json'
        messages.write_text(json.dumps({'messages': data['messages']}))
        messages.with_name('session.json').write_text(json.dumps({'workspace_root': config['workspaceRoot']}))
        task = {'instance_id': config['instanceId'], 'repo_url': repo, 'base_commit': resolved, 'task_dir': config['instanceId']}
        prediction, report = convert_session(messages, task)
        prediction['conversion']['source'] = data.get('source', 'agent-eval-session')
        report['source'] = prediction['conversion']['source']
        baseline = root / 'baseline'
        baseline.mkdir()
        paths = set(prediction['traj_data']['pred_files']) | {r['file'] for r in gold_rows}
        for name in paths:
            parts = name.replace('\\', '/').split('/')
            if not name or name.startswith('/') or any(p in ('', '.', '..', '.git') for p in parts) or ':' in name:
                raise ValueError('非法仓库相对路径: ' + name)
            try:
                mode = git(repo, 'ls-tree', resolved, '--', name).decode().split()[0]
                if mode not in ('100644', '100755'):
                    raise ValueError('基准仅支持普通文件: ' + name)
                content = git(repo, 'show', resolved + ':' + name)
            except (subprocess.CalledProcessError, IndexError):
                raise ValueError('原始提交中不存在文件: ' + name)
            target = baseline / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)
        for row in gold_rows:
            if row['end_line'] > len((baseline / row['file']).read_bytes().splitlines()):
                raise ValueError('gold 行区间超出原始文件: ' + row['file'])
        trajectory_data = prediction['traj_data']
        verified, rejected = {}, []
        sources = {name: (baseline / name).read_bytes().splitlines() for name in paths}
        for step in trajectory_data['pred_steps']:
            mi = step['message_index']
            content = data['messages'][mi]['content']
            observed = {}
            for block in content:
                if not isinstance(block, dict) or block.get('type') != 'tool_result' or block.get('is_error'):
                    continue
                if block.get('tool_use_id') != step['tool_use_id']:
                    continue
                for entry in block.get('content', []):
                    if not isinstance(entry, dict) or entry.get('success') is False:
                        continue
                    query = re.sub(r':\d+(?:-\d+)?$', '', str(entry.get('query', '')))
                    name = relative_path(query, config['workspaceRoot'])
                    for line in str(entry.get('result', '')).splitlines():
                        if step['tool'] == 'read_files':
                            match = re.match(r'^\s*(\d+)\s*\| ?(.*)$', line)
                        elif step['tool'] == 'search_codebase':
                            header = re.fullmatch(r'(.+?):\d+:\d+\s*', line)
                            if header:
                                name = relative_path(header[1], config['workspaceRoot'])
                                continue
                            match = re.match(r'^\s*>?\s*(\d+): ?(.*)$', line)
                        else:
                            hit = re.match(r'^(.+?)[:-](\d+)[:-](.*)$', line)
                            if not hit:
                                continue
                            name = relative_path(hit[1], config['workspaceRoot'])
                            match = (None, hit[2], hit[3])
                        if match and name in step['spans']:
                            observed.setdefault((name, int(match[1])), set()).add(match[2].encode())
            kept = {}
            for name, spans in step['spans'].items():
                lines = sources[name]
                excluded = {}
                for span in spans:
                    for n in range(span['start'], span['end'] + 1):
                        values = observed.get((name, n))
                        if values and 0 < n <= len(lines) and values == {lines[n-1]}:
                            kept.setdefault(name, []).append((n,n))
                            verified.setdefault(name, []).append((n,n))
                        else:
                            reason = '内容与原始提交不一致' if values else '缺少可核验的行号或内容'
                            excluded.setdefault(reason, []).append((n,n))
                for reason, intervals in excluded.items():
                    rejected.append({'message_index':mi, 'tool':step['tool'], 'file':name,
                                     'reason':reason, 'ranges':merge_spans({name:intervals})[name]})
            step['spans'] = merge_spans(kept)
        trajectory_data['pred_spans'] = merge_spans(verified)
        report['excluded_ranges'] = rejected
        report['verified_lines'] = sum(r['end']-r['start']+1 for spans in trajectory_data['pred_spans'].values() for r in spans)
        steps, final = parse_trajectory(prediction)
        gold = Gold({'inst_id': config['instanceId'], 'gold_ctx': gold_rows})
        gs, ps = gold.byte_spans(str(baseline)), _step_to_byte_spans(final, str(baseline))
        issues = list(data.get('issues', []))
        symbol_ok = True
        try:
            gold_defs = extract_def_set_in_spans(gs, str(baseline))
            pred_defs = extract_def_set_in_spans(ps, str(baseline))
        except Exception as error:
            symbol_ok = False
            gold_defs, pred_defs = set(), set()
            issues.append('符号指标不可用: ' + str(error))
        metrics = compute_granularity_metrics(set(final.files), pred_defs, ps, set(gold.files()), gold_defs, gs,
            _step_to_line_intervals(final, str(baseline)), gold.line_spans_init())
        trajectory = None
        if symbol_ok:
            trajectory = compute_trajectory_metrics(steps, set(gold.files()), gold_defs, gs, str(baseline), gold.line_spans_init())
        if trajectory is None:
            from contextbench.metrics.compute import line_total_lines, line_intersection_lines
            union_files, union_lines, count_files, count_lines, curve = set(), {}, 0, 0, []
            for step in steps:
                union_files.update(step.files)
                count_files += len(set(step.files))
                step_lines = _step_to_line_intervals(step, str(baseline))
                count_lines += line_total_lines(step_lines)
                for name, spans in step_lines.items():
                    union_lines.setdefault(name, []).extend(spans)
                size = line_total_lines(gold.line_spans_init())
                curve.append({'step': len(curve)+1, 'coverage': {
                    'file': len(union_files & set(gold.files())) / len(gold.files()) if gold.files() else 1,
                    'line': line_intersection_lines(union_lines, gold.line_spans_init()) / size if size else 0,
                    'symbol': None, 'span': None}})
            trajectory = {'steps': curve,
                'auc_coverage': {k: sum(x['coverage'][k] for x in curve)/len(curve) if curve else 0 for k in ['file','line']},
                'redundancy': {'file': 1-len(union_files)/count_files if count_files else 0,
                    'line': 1-line_total_lines(union_lines)/count_lines if count_lines else 0}}
            for group in ['auc_coverage','redundancy']:
                trajectory[group].update({'symbol':None,'span':None})
        if rejected and verified:
            issues.append(f"行、字节和符号指标仅基于已核验的 {report['verified_lines']} 行，排除区间见转换报告。")
        if not verified:
            issues.append('部分工具返回无法逐行核验为原始提交内容，行/字节/符号指标不可计算。')
            for key in ['line', 'span', 'symbol']:
                metrics[key] = None
                if trajectory:
                    trajectory['auc_coverage'][key] = None
                    trajectory['redundancy'][key] = None
                    for step in trajectory['steps']:
                        step['coverage'][key] = None
        if not symbol_ok:
            metrics['symbol'] = None
        if report['skipped']:
            issues.append('存在未支持或失败的工具返回；详见转换报告。')
        return {'version': 1, 'status': 'partial' if issues else 'completed', 'issues': issues,
            'baseCommit': resolved, 'instanceId': config['instanceId'], 'metrics': metrics,
            'trajectory': trajectory, 'prediction': prediction, 'conversion': report,
            'inputHash': hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest(),
            'algorithmVersion': 'contextbench-v2-verified-ranges'}

if __name__ == '__main__':
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            result = calculate(json.load(sys.stdin))
        print(json.dumps(result))
    except Exception as error:
        print(json.dumps({'error': str(error)}))
        sys.exit(1)
