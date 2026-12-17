# Context evaluation runtime

Python modules in contextbench/ are vendored from the local ContextBench implementation (2026-12-09). worker.py provides the JSON protocol and baseline verification; it never evaluates edit localization or substitutes a gold patch for a model patch.

Requirements: Python 3.10+, Git; install optional symbol support with:

    python3 -m pip install -r resources/context-evaluation/requirements.txt

Set EVAL_CONTEXT_PYTHON to a Python executable if necessary. File/line metrics remain available without tree-sitter; symbol metrics explicitly report unavailable.

Open an ended run item → Golden context. Supply a server-side Git repository, the full original commit SHA, the workspace path recorded in the trajectory, and goldContext as an array of {file,start_line,end_line}. Optionally upload a historical *.messages.json export. Download results or the ContextBench prediction. Missing or compressed history is reported as partial. This action does not call a model or change the run verdict.

Case JSON accepts optional contextEvaluation with instanceId, repository, baseCommit, workspaceRoot and goldContext to compute automatically after isolated execution. Repository objects must already exist locally. The evaluator uses git show COMMIT:path into a temporary baseline; it never checks out or changes the source repository. Search and shell outputs without verifiable line content retain file scores but suppress coordinate-dependent metrics.

Offline API: pass {config,messages,issues?} as JSON on stdin to worker.py, read JSON on stdout. Legacy batch conversion is available via python3 -m contextbench.convert_cline from this directory. Python tests: python3 -m unittest discover -s resources/context-evaluation -p test_worker.py -v.
