"""Validate only files shipped in a complete ZIP, without network requests."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]


def verify(archive):
    output = ROOT / 'deliverables'
    output.mkdir(exist_ok=True)
    checkout = Path(tempfile.mkdtemp(prefix='verify-actuals-', dir=output)).resolve()
    checkout.relative_to(output.resolve())
    with ZipFile(archive) as bundle:
        assert bundle.testzip() is None
        for info in bundle.infolist():
            name, path = info.filename, Path(info.filename)
            assert not path.is_absolute() and '\\' not in name and '..' not in path.parts
            assert path.parts[0] not in {'.git', 'dist', 'deliverables', 'data'} and path.name != '.env'
            (checkout / path).resolve().relative_to(checkout)
        bundle.extractall(checkout)
    assert (checkout / 'package.json').is_file()
    assert (checkout / 'config/market-actuals.json').is_file()
    assert not (checkout / 'dist').exists()
    temp = checkout / 'deliverables/test-temp'
    temp.mkdir(parents=True)
    env = dict(os.environ, TEMP=str(temp), TMP=str(temp), PYTHONIOENCODING='utf-8')
    steps = [
        ('python_suite', [sys.executable, '-m', 'unittest', 'discover', '-s', 'test', '-p', 'test_*.py']),
        ('source_files', ['node', 'scripts/check-source.mjs']),
        ('node_suite', ['node', '--test', 'test/*.test.mjs']),
        ('static_build', ['node', 'scripts/export-preview.mjs', '--site']),
        ('static_validation', ['node', 'scripts/check-static.mjs']),
        ('annual_mix_coverage', ['node', 'scripts/report-annual-mix.mjs', '--check']),
        ('historical_mix_reconciliation', ['node', 'scripts/check-historical-mix.mjs']),
        ('coverage', ['node', 'scripts/report-actuals.mjs']),
    ]
    results = []
    for name, command in steps:
        run = subprocess.run(command, cwd=checkout, env=env, capture_output=True, timeout=300)
        (checkout / f'{name}.log').write_bytes(run.stdout + run.stderr)
        results.append({'name': name, 'exitCode': run.returncode})
        print(f'{name}: {"PASS" if run.returncode == 0 else "FAIL"}', flush=True)
        if run.returncode:
            print((run.stdout + run.stderr).decode('utf8', errors='replace')[-8000:])
            break
    report = {
        'archive': archive.name, 'bytes': archive.stat().st_size,
        'sha256': hashlib.sha256(archive.read_bytes()).hexdigest(),
        'freshCheckout': str(checkout), 'networkUsed': False,
        'copiedInputsFromOriginal': False, 'steps': results,
        'passed': len(results) == len(steps) and all(r['exitCode'] == 0 for r in results),
    }
    (output / 'actuals-release-verification.json').write_text(
        json.dumps(report, indent=2, ensure_ascii=False), encoding='utf8')
    print(json.dumps(report, ensure_ascii=True))
    return 0 if report['passed'] else 1


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    sys.exit(verify(parser.parse_args().archive.resolve()))
