"""Regression tests for false export success and command injection boundaries."""
import tempfile
from pathlib import Path
import unittest
import csv

from export_timing_insights import inspect_csv, safe_text


class ExportIntegrityTests(unittest.TestCase):
    def parse(self, name, contents):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / name
            path.write_text(contents, encoding='utf-8')
            return inspect_csv(path)

    def test_arbitrary_rectangular_text_is_not_an_export(self):
        with self.assertRaises(ValueError):
            self.parse('threads.csv', 'Error,Message\n1,Unknown command\n')

    def test_truncated_csv_rejected(self):
        with self.assertRaises(csv.Error):
            self.parse('threads.csv', 'Id,Name,Group\n1,"unfinished,CPU\n')

    def test_empty_export_not_success(self):
        self.assertFalse(self.parse('threads.csv', 'Id,Name,Group\n')['valid'])

    def test_native_open_scope_is_preserved(self):
        result = self.parse('events.csv', 'ThreadId,TimerId,StartTime,EndTime,Depth\n2,12,1.1,+inf,0\n')
        self.assertTrue(result['valid'])
        self.assertEqual(result['open_event_count'], 1)

    def test_negative_or_nan_or_reversed_times_rejected(self):
        for start, end in [('NaN', '2'), ('-1', '2'), ('3', '2'), ('1', 'NaN')]:
            with self.subTest(start=start, end=end), self.assertRaises(ValueError):
                self.parse('events.csv', f'ThreadId,TimerId,StartTime,EndTime,Depth\n2,12,{start},{end},0\n')

    def test_response_command_injection_rejected(self):
        for text in ['abc\nOtherCommand', 'abc\rOtherCommand', 'abc" -other', 'abc\x00def']:
            with self.subTest(text=text), self.assertRaises(ValueError):
                safe_text(text, 'test')


if __name__ == '__main__':
    unittest.main()
