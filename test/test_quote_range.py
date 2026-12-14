"""Offline regression cases for the optional NAVER cTB11 quote fields."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from collect_actuals import parse_quote_page


RANGE = '<tr><th scope="row">52Weeks 최고/최저</th><td>374,500원 / 102,700원</td></tr>'
CHANGE = '<span>-11,000원</span> / <span>-5.89%</span>'


def quote(pair=RANGE, change=CHANGE):
    body = (
        '<table>' + RANGE + '</table>[기준:2026.12.11]'
        '<table id="cTB11"><tr><th>주가/전일대비/수익률</th>'
        '<td><strong>175,900</strong>원 / ' + change + '</td></tr>'
        + pair + '<tr><th>시가총액</th><td>10,283,604억원</td></tr></table>'
    )
    return parse_quote_page(body, '005930', '2026-12-14', '2026-12-13T19:51:30Z')


class QuoteRangeTests(unittest.TestCase):
    def test_original_labels_and_day(self):
        data = quote()
        self.assertEqual(data['asOf'], '2026-12-11')
        self.assertEqual(data['marketCapAsOf'], data['asOf'])
        self.assertEqual((data['high52'], data['low52']), (374500, 102700))
        self.assertEqual(data['changePct'], -5.89)
        self.assertIn('52주', data['source']['label'])
        self.assertIn('005930', data['source']['url'])

    def test_krw_equals_high_and_positive_or_zero_days(self):
        pair = RANGE.replace('52Weeks', '52주').replace('374,500원 / 102,700원', '175900 원 / 175,900 원')
        data = quote(pair, '+1,900원 / +1.09%')
        self.assertEqual(data['high52'], data['price'])
        self.assertEqual(data['low52'], data['price'])
        self.assertEqual(data['changePct'], 1.09)
        self.assertEqual(quote(change='0원 / 0%')['changePct'], 0)

    def test_missing_or_inconsistent_ranges_preserve_the_other_metrics(self):
        for pair in ('', RANGE + RANGE, RANGE.replace('52Weeks', '52Days'),
                     RANGE.replace('최고/최저', '최저/최고'), RANGE.replace('원', '억원'),
                     RANGE.replace('374,500', '174,500'), RANGE.replace('102,700', '192,700'),
                     RANGE.replace('374,500', '37,4500'), RANGE.replace('102,700', '0'),
                     RANGE.replace('374,500', '-'), RANGE.replace('374,500', '999999999999999999999')):
            with self.subTest(pair=pair):
                data = quote(pair)
                self.assertNotIn('high52', data)
                self.assertNotIn('low52', data)
                self.assertEqual(data['price'], 175900)
                self.assertEqual(data['changePct'], -5.89)

    def test_change_requires_signed_amount_reconciliation(self):
        for change in ('-', '0원 / +5.89%', '11,000원 / -5.89%', '175,900원 / 100%',
                       '-11,000원 / -5.89', '-11,000원 / -5.87%', '1,,900원 / 1.09%'):
            with self.subTest(change=change):
                data = quote(change=change)
                self.assertNotIn('changePct', data)
                self.assertEqual(data['high52'], 374500)
                self.assertEqual(data['marketCap'], 1028360400000000)


if __name__ == '__main__':
    unittest.main()
