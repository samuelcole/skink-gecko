import contextlib
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import integration as cli


class Integration(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.store = Path(tmp.name) / 'runs'
        self.repos = {}
        self.target = {}
        for name in ('agent', 'memory', 'gecko'):
            repo = Path(tmp.name) / name
            repo.mkdir()
            self.repos[name] = repo
            cli.git(repo, 'init', '-q')
            if name == 'gecko':
                for key, sha in self.target.items():
                    (repo / (key + '.txt')).write_text(sha + '\n')
                cli.git(repo, 'add', '.')
            self.target[name] = self.advance(name)

    def advance(self, name):
        repo = self.repos[name]
        cli.git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.org',
                '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-qm', name)
        cli.git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
        return cli.git(repo, 'rev-parse', 'HEAD')

    def test_local_only(self):
        for sha in ('HEAD', 'origin/main', self.target['agent'][:8], 'a' * 40):
            with self.assertRaises((ValueError, subprocess.CalledProcessError)):
                cli.commit(self.repos['gecko'], sha)

    def test_drift_and_history(self):
        def status(test=cli.SMOKE):
            return cli.report(self.repos, self.store, {}, test)

        self.assertEqual(status()['state'], 'untested')
        self.assertFalse(self.store.exists())
        for n, state in enumerate(['passed', 'skipped', 'failed']):
            out = self.store / str(n)
            out.mkdir(parents=True)
            receipt = dict(candidate=self.target, test=cli.SMOKE, state=state,
                           check_sha256=hashlib.sha256(b'OK').hexdigest())
            (out / 'result.json').write_text(json.dumps(receipt))
            if state == 'passed':
                self.assertEqual(status()['state'], 'missing-evidence')
                (out / 'check.log').touch()
                self.assertEqual(status()['state'], 'missing-evidence')
                (out / 'check.log').write_bytes(b'OK')
            self.assertEqual(status()['state'], state)
        self.assertEqual(status(cli.MEMORY)['state'], 'untested')
        tips = {k: self.advance(k) for k in ('agent', 'memory')}
        data = status()
        self.assertEqual(data['state'], 'stale')
        self.assertEqual(data['official'], self.target)
        self.assertEqual(data['drift'], {k: [v] for k, v in tips.items()})
        self.assertTrue(all(r['stale'] for r in data['runs']))

    def test_deadline_runs_cleanup(self):
        script = self.store.parent / 'fixture.py'
        script.write_text('''import unittest, signal, pathlib
class Test(unittest.TestCase):
    def test_normal(self):
        self.addCleanup(lambda: self.assertEqual(signal.alarm(0), 0))
        self.assertGreater(signal.alarm(60), 0)
    def test_timeout(self):
        self.addCleanup(pathlib.Path('cleaned').touch)
        signal.raise_signal(signal.SIGALRM)
unittest.main()
''')
        result = subprocess.run([sys.executable, cli.ROOT / 'scripts/integration_check.py', '60', script],
                                cwd=script.parent, capture_output=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b'packaged check timed out', result.stderr)
        self.assertIn(b'FAILED (errors=1)', result.stderr)
        self.assertTrue((script.parent / 'cleaned').exists())

    def test_runner(self):
        original = cli.git(self.repos['gecko'], 'show', 'HEAD:agent.txt')
        self.target['agent'] = self.advance('agent')
        archive = self.store.parent / 'archive'
        archive.write_bytes(b'fixture')
        run = subprocess.run

        def fake(args, *, cwd, env, stdout, stderr):
            if args[0] == 'git':
                return run(args, cwd=cwd, env=env, stdout=stdout, stderr=stderr)
            self.assertEqual((cwd / 'agent.txt').read_text().strip(), self.target['agent'])
            if args[0] == 'scripts/build.sh':
                binary = cwd / 'dist/Skink Gecko.app/Contents/Resources/bin/skink-agent'
                binary.parent.mkdir(parents=True)
                binary.write_bytes(b'agent')
            if args[0] == 'queue':
                self.assertEqual(args[1:3], ['scripts/slot.sh', 'tool'])
                self.assertEqual(args[6].name, 'integration_check.py')
                self.assertEqual(args[7], '900')
                self.assertEqual(env.get('SKINK_MEMORY_ARCHIVE'), str(archive) if memory else None)
                stdout.write(b'Ran 1 test in 0.01s\n\n' + summary)
                return subprocess.CompletedProcess(args, code)
            return subprocess.CompletedProcess(args, 0)

        for memory, summary, code, expected in [
            (False, b'OK', 0, 'passed'), (True, b'OK', 0, 'passed'),
            (False, b'OK (skipped=1)', 0, 'skipped'), (False, b'', 0, 'failed'),
            (False, b'OK', 1, 'failed')
        ]:
            output = io.StringIO()
            with patch.object(cli, 'ROOT', self.repos['gecko']), patch.object(cli.sys, 'platform', 'darwin'), \
                    patch('shutil.disk_usage') as disk, patch('subprocess.run', fake), contextlib.redirect_stdout(output):
                disk.return_value.free = 100 * 1024**3
                with self.assertRaises(subprocess.CalledProcessError) if code else contextlib.nullcontext():
                    cli.exercise(self.repos, self.store, self.target, cli.MEMORY if memory else cli.SMOKE,
                                 archive if memory else None, ['queue'])
            result = json.loads(output.getvalue())
            self.assertEqual(result['state'], expected)
            self.assertEqual(result['tested_memory'], {'notarized_download_sha256': cli.digest(archive)} if memory else None)
            self.assertFalse((Path(result['evidence']) / 'browser').exists())
            self.assertEqual((self.repos['gecko'] / 'agent.txt').read_text().strip(), original)


if __name__ == '__main__':
    unittest.main()
