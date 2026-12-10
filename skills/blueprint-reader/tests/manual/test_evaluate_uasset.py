import contextlib
import io
import json
import runpy
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


HARNESS = Path(__file__).with_name('evaluate-uasset.py')


class EvaluationTests(unittest.TestCase):
    def setUp(self):
        work = HARNESS.parents[2] / 'work'
        work.mkdir(exist_ok=True)
        temp = tempfile.TemporaryDirectory(dir=work)
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def command(self, manifest):
        path = self.root / 'manifest.json'
        path.write_text(json.dumps(manifest))
        return [str(HARNESS), '--binary', sys.executable, '--manifest', str(path),
                '--out', str(self.root / 'out')]

    def test_bad_inspector_arrays_are_recorded_as_a_failed_case(self):
        asset = self.root / 'test.uasset'
        asset.write_bytes(b'fixture')
        command = self.command({'cases': [{'id': 'sample', 'uasset': str(asset)}]})

        def inspector(argv, *, stdout, stderr, timeout):
            stdout.write(b'{"exports":null,"functions":7}')
            return subprocess.CompletedProcess(argv, 0)

        with patch.object(sys, 'argv', command), patch.object(subprocess, 'run', inspector), \
                contextlib.redirect_stdout(io.StringIO()), self.assertRaises(SystemExit) as result:
            runpy.run_path(str(HARNESS), run_name='__main__')
        self.assertEqual(result.exception.code, 2)
        case = json.loads((self.root / 'out/report.json').read_text())['cases'][0]
        self.assertFalse(case['binary_parse_ok'])
        self.assertEqual(case['comparison'], 'blocked_by_binary_parse_failure')

    def test_invalid_manifest_is_a_usage_error_before_creating_output(self):
        for manifest in [None, {}, {'cases': [None]}, {'cases': [{'id': 42}]},
                         {'cases': [{'id': 'sample'}]}]:
            with self.subTest(manifest=manifest):
                result = subprocess.run([sys.executable, *self.command(manifest)],
                                        text=True, capture_output=True)
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertIn('cases', result.stderr.lower())
                self.assertNotIn('Traceback', result.stderr)
                self.assertFalse((self.root / 'out').exists())
