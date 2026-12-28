#!/usr/bin/env python3
"""Report local origin/main drift or exercise one trusted packaged combination (Mac)."""
import argparse
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile


ROOT = Path(__file__).resolve().parents[1]
SMOKE = 'test_first_start_with_the_real_agent'
MEMORY = 'test_memory_with_only_an_online_model'
ENV = {k: os.environ[k] for k in ('HOME', 'PATH', 'USER', 'TMPDIR', 'LANG',
       'MOZBUILD_STATE_PATH', 'SKINK_SLOT_COUNT', 'SKINK_SLOT_ROOT',
       'SKINK_MODEL_COUNT', 'SKINK_AGENT_COUNT', 'SKINK_TOOL_COUNT') if k in os.environ}
ENV.update(GIT_NO_REPLACE_OBJECTS='1', GIT_NO_LAZY_FETCH='1', MOZ_HEADLESS='1')


def git(repo, *args):
    return subprocess.check_output(['git', *args], cwd=repo, env=ENV, text=True).strip()


def commit(repo, sha):
    if not re.fullmatch('[0-9a-f]{40}', sha) or git(repo, 'cat-file', '-t', sha) != 'commit':
        raise ValueError(f'expected full local commit ID in {repo}: {sha}')
    return sha


def snapshot(repos):
    tips = {k: git(repo, 'rev-parse', '--verify', 'refs/remotes/origin/main^{commit}')
            for k, repo in repos.items()}
    official = {'gecko': tips['gecko']}
    for key in ('agent', 'memory'):
        pin = git(repos['gecko'], 'show', f"{tips['gecko']}:{key}.txt")
        official[key] = commit(repos[key], pin)
    return official, tips


def report(repos, store, target, test):
    official, tips = snapshot(repos)
    target = {k: target.get(k) or v for k, v in tips.items()}
    drift = {}
    for k in ('agent', 'memory'):
        if official[k] != tips[k]:
            drift[k] = git(repos[k], 'rev-list', f'{official[k]}..{tips[k]}').splitlines()
    runs = []
    state = 'untested'
    for path in sorted(store.glob('*/result.json')):
        run = json.loads(path.read_text())
        stale = run['candidate'] != target
        runs.append(dict(run, evidence=str(path.parent), stale=stale))
        if run['test'] != test:
            continue
        if not stale:
            state = run['state']
            if state == 'passed':
                log = path.parent / 'check.log'
                if not log.is_file() or digest(log) != run.get('check_sha256'):
                    state = 'missing-evidence'
        elif state == 'untested':
            state = 'stale'
    return dict(official=official, origin_main=tips, drift=drift, target=target,
                test=test, state=state, runs=runs)


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def verdict(log):
    if re.search(r'^OK \(skipped=1\)$', log, re.M):
        return 'skipped'
    if re.search(r'^Ran 1 test in .*\n\s*OK\s*$', log, re.M):
        return 'passed'
    return 'failed'


def exercise(repos, store, candidate, test, archive, lane):
    if sys.platform != 'darwin':
        raise ValueError('the packaged runner requires macOS')
    if shutil.disk_usage(Path.home()).free < 15 * 1024**3:
        raise ValueError('keep at least 15 GiB free')
    store.mkdir(mode=0o700, parents=True, exist_ok=True)
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ-')
    out = Path(tempfile.mkdtemp(prefix=stamp, dir=store))
    tree = out / 'browser'
    result = dict(candidate=candidate, test=test, state='failed', steps={},
                  tested_memory=None, tested_agent=None)
    env = dict(ENV, SKINK_AGENT_SOURCE=str(repos['agent']))

    def step(name, args, cwd=tree):
        result['steps'][name] = None
        with (out / f'{name}.log').open('wb') as log:
            proc = subprocess.run(args, cwd=cwd, env=env, stdout=log, stderr=subprocess.STDOUT)
        result['steps'][name] = proc.returncode
        proc.check_returncode()

    try:
        try:
            step('checkout', ['git', 'worktree', 'add', '--detach', tree, candidate['gecko']], ROOT)
            (tree / 'agent.txt').write_text(candidate['agent'] + '\n')
            step('goose', ['scripts/fetch-goose.sh'])
            step('build', ['scripts/build.sh', '--faster'])
            app = tree / 'dist/Skink Gecko.app'
            step('package', ['scripts/check.sh', app])
            result['binary_sha256'] = digest(app / 'Contents/Resources/bin/skink-agent')
            if archive:
                env['SKINK_MEMORY_ARCHIVE'] = str(archive)
                result['archive_sha256'] = digest(archive)
            step('check', [*lane, 'scripts/slot.sh', 'tool', '--', './mach', 'python',
                           ROOT / 'scripts/integration_check.py', '900', tree / 'scripts/test_ui_next.py', app,
                           '--output', out / 'output', 'UINext.' + test])
            result['check_sha256'] = digest(out / 'check.log')
            state = verdict((out / 'check.log').read_text(errors='replace'))
            if archive and digest(archive) != result['archive_sha256']:
                raise ValueError('archive changed during check')
        finally:
            if (tree / '.git').is_file():
                step('cleanup', ['git', 'worktree', 'remove', '--force', tree], ROOT)
        if state == 'passed':
            # Other UINext methods may install a stand-in instead.
            if test in (SMOKE, MEMORY):
                result['tested_agent'] = candidate['agent']
            if archive:
                # The release archive contains no authenticated source revision.
                result['tested_memory'] = {'notarized_download_sha256': result['archive_sha256']}
        result['state'] = state
    finally:
        tmp = out / 'result.tmp'
        tmp.write_text(json.dumps(result, indent=2) + '\n')
        tmp.rename(out / 'result.json')
        print(json.dumps(dict(result, evidence=str(out))))
    return 0 if state == 'passed' else 1


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('action', choices=['status', 'run'])
    p.add_argument('--store', type=Path, default=Path.home() / '.skink-dev/integration')
    p.add_argument('--test', default=SMOKE, help='one UINext test method')
    p.add_argument('--archive', type=Path, help=f'notarized download for {MEMORY} only')
    p.add_argument('--lane', type=Path, help='local app queue wrapper')
    siblings = Path(git(ROOT, 'rev-parse', '--path-format=absolute', '--git-common-dir')).parent.parent
    repos = {'gecko': ROOT}
    for k in ('agent', 'memory'):
        p.add_argument(f'--{k}-repo', type=Path, default=siblings / f'skink-{k}')
    for k in ('gecko', 'agent', 'memory'):
        p.add_argument('--' + k, help='full trusted SHA (required for run)')
    a = p.parse_args()
    if not re.fullmatch(r'test_\w+', a.test):
        p.error('expected one test method')
    repos.update(agent=a.agent_repo.resolve(), memory=a.memory_repo.resolve())
    target = {}
    for k, repo in repos.items():
        if git(repo, 'rev-parse', '--show-prefix'):
            p.error(f'not a repository root: {repo}')
        sha = getattr(a, k)
        if sha:
            target[k] = commit(repo, sha)
    store = a.store.resolve()
    if a.action == 'status':
        if a.archive or a.lane:
            p.error('archive and lane are run options')
        print(json.dumps(report(repos, store, target, a.test), indent=2))
        return 0
    if len(target) != 3 or bool(a.archive) != (a.test == MEMORY):
        p.error('run needs three explicit SHAs; supply --archive exactly for ' + MEMORY)
    return exercise(repos, store, target, a.test, a.archive.resolve(strict=True) if a.archive else None,
                    [a.lane.resolve(strict=True)] if a.lane else [])


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
