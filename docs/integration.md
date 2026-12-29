# Checking an integration candidate

Before merging a browser-facing agent change, check that one change in the packaged window. Pick a test that exercises what changed. A first-start smoke test alone doesn't cover a new tool or permission. Run the full window suite at checkpoints and before landing a pin update. Neither a merged PR nor an agent-only test is a packaged check.

## Read the drift report

Use Python 3.11+ and full local clones. By default `skink-agent` and `skink-memory` sit beside the main Gecko checkout; override with `--agent-repo` and `--memory-repo`. Refresh `origin/main` in all three repos separately before a sweep (`git fetch origin` in each). The report uses those local snapshots, not the network, branches checked out in other windows, or edits to pin files.

```sh
python3 scripts/integration.py status
```

Exit zero means the report was produced. Read `drift` in the JSON: any key means that pin differs, even if the list of commits reachable from main but not the pin is empty (for example, a pin ahead of main). Compare `official` (Gecko main and its pins) with `origin_main` (three tips). Missing objects or refs are errors, not an all-clear.

`target` defaults to the tips. Pass the same three IDs and `--test` as a run to query another combination. `state` describes **one test** on the latest matching attempt by start time: `untested`, `stale` (only other combinations), `failed`, `skipped`, `missing-evidence` or `passed`. `runs` includes all recorded attempts, step exits, evidence directories and whether each candidate differs from the target. A pass never clears pin drift. Check `tested_agent` and `tested_memory` separately; neither the candidate fields nor a successful build establish coverage.

## Run one check (Mac)

Only run code you have reviewed and trust. This executes the selected Gecko tree's build scripts, pinned dependencies and agent, with normal developer access. It is not a sandbox. Never feed the output of a sweep directly into `run`. Follow the [build prerequisites](../README.md#build-it), check `df -h ~` and leave 15 GiB free after the build. Set the three variables below to full reviewed local commit IDs, not branch names. On a shared machine add `--lane /absolute/path/to/queue-wrapper` (the wrapper must run its arguments and return their exit status).

```sh
python3 scripts/integration.py run --gecko "$GECKO" --agent "$AGENT" --memory "$MEMORY" \
  --test test_first_start_with_the_real_agent
```

Only a pass exits zero. The runner changes `agent.txt` only in a new detached Gecko worktree. `scripts/build.sh --faster` builds from the committed agent archive or reuses the matching cache. The normal build, agent and tools queues still apply. After `scripts/check.sh`, one `UINext` method runs headless with a temporary profile and data root. Its 900-second deadline covers the test method, not waiting for queues, starting the tools or running cleanup. Queue waits can be indefinite; use `scripts/slot.sh status` to check progress. Other methods may use a stand-in, so only the default and the memory check below report a tested agent. Methods needing extra fixtures may skip; run those separately with the [packaged test instructions](../README.md#test-the-packaged-app).

`--memory` records a proposed revision only. To test an actual download, use `--test test_memory_with_only_an_online_model --archive /absolute/path/to/Skink-Memory.zip`. This method uses the packaged agent, a local stand-in server and the existing notarization check. A pass reports the archive's SHA-256, **not** its source commit. Compare it with the release manifest and build records separately. No unsigned development install counts as a download. The smoke test doesn't use an archive at all.

## Evidence and cleanup

Use the same `--store DIR` for run and status (default `~/.skink-dev/integration`). Keep this local and private; inspect logs and screenshots before sharing. Each run has its own directory, with `result.json` written last. The runner removes its own worktree on success or failure. After interruption, check `git worktree list` and that the command and children are stopped. Inspect any remaining `browser` worktree inside that run directory. Only if it is the disposable checkout and has nothing to save, run `git worktree remove --force /absolute/path/to/that/run/browser`. Don't prune other worktrees. Retain the evidence; removing a run directory also removes its history from the report.

Run the synthetic checks with `python3 scripts/test_integration.py`.
