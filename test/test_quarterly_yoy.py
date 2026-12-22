import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location(
    'yoy', Path(__file__).resolve().parents[1] / 'scripts' / 'backfill-quarterly-yoy.py')
yoy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(yoy)


class QuarterlyRevenueTest(unittest.TestCase):
    def extract(self, q1=None, q2=20, nine=60, scope='CFS', q1_total=None, saved=()):
        importer = yoy.RevenueImporter([{'ticker': '000001', 'fiscalMonth': 12}], '2026-12-22')
        for q, label, end, cells in (
            (1, '1분기', '03-31', [q1, q1_total]),
            (2, '반기', '06-30', [q2, 30]),
            (3, '3분기', '09-30', [30, nine]),
            (None, '사업', '12-31', [100])
        ):
            if q == 1 and q1 is None and q1_total is None:
                continue
            cols = [f'전기 {label} 3개월', f'전기 {label} 누적'] if q else ['전기']
            row = ['손익계산서 - 연결', '[000001]', '기업', '', '', '', '12', '2025-' + end,
                   label + '보고서', 'KRW', 'ifrs-full_Revenue', '매출액']
            name = f'2025_{q or 4}Q_PL_20261201000000.zip'
            importer.source_files.append({'name': name})
            importer.ingest_rows(yoy.bulk.PREFIX + cols,
                                 [row + ['' if c is None else str(c) for c in cells]],
                                 component='PL', source_file=name, expected_quarter=q)
        original = {'bundles': {'000001': {'basis': scope, 'financials': list(saved)}}}
        data = yoy.extract(importer, original)
        return data['bundles'].get('000001', {}).get('quarters', {})

    def test_original_and_reconciled_comparatives(self):
        for kw in ({'q1': 10}, {'q1_total': 10}, {}):
            result = self.extract(**kw)
            self.assertEqual([result[f'2024Q{q}']['revenue'] for q in range(1, 5)], [10, 20, 30, 40])
        self.assertEqual(self.extract()['2024Q1']['halfYear'], 30)
        self.assertNotIn('halfYear', self.extract(q1=10)['2024Q1'])

    def test_incomplete_or_conflicting_quarters_remain_gaps(self):
        self.assertEqual(self.extract(scope='OFS'), {})
        for kw in ({'q2': None}, {'nine': 65}, {'nine': None}):
            result = self.extract(**kw)
            self.assertNotIn('2024Q1', result)
            self.assertNotIn('2024Q4', result)
        self.assertNotIn('2024Q2', self.extract(q2=None))
        self.assertNotIn('2024Q4', self.extract(q1=12))
        self.assertNotIn('2024Q4', self.extract(saved=[{'period': '2024', 'revenue': 108}]))
        self.assertNotIn('2024Q1', self.extract(saved=[{'period': '2024Q1', 'revenue': 11}]))
