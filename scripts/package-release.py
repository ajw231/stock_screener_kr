"""Package complete public source and actual data at the ZIP root."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import argparse
import hashlib
import json
import os

ROOT = Path(__file__).resolve().parents[1]
FOLDERS = {
    'src': {'.mjs'}, 'public': {'.mjs', '.css', '.html', '.svg', '.png', '.webp'},
    'scripts': {'.py', '.mjs'}, 'test': {'.py', '.mjs', '.json', '.html', '.xml', '.tsv'},
    'docs': {'.md', '.csv', '.json'}, '.github/workflows': {'.yml', '.yaml'},
}
CONFIG = (
    'companies.json', 'company-details.json', 'market-universe.json',
    'market-financials.json', 'market-eps.json', 'market-public.json', 'market-quarterly-yoy.json',
    'market-details.json', 'market-annual-mix.json', 'market-actuals.json', 'actuals-status.json',
    'refresh-status.json', 'refresh-state.json', 'kis-mapping.example.json',
    'market-consensus.json', 'consensus-status.json', 'market-forward-per.json',
)
OPTIONAL_CONFIG = ('market-quotes.json', 'annual-mix-state.json')


def source_files():
    files = [ROOT / name for name in ('package.json', '.gitignore', '.env.example', 'README.md')]
    files += [ROOT / 'config' / name for name in CONFIG]
    files += [ROOT / 'config' / name for name in OPTIONAL_CONFIG if (ROOT / 'config' / name).is_file()]
    for directory, suffixes in FOLDERS.items():
        files += [p for p in (ROOT / directory).rglob('*')
                  if p.is_file() and p.suffix in suffixes and '__pycache__' not in p.parts]
    for file in files:
        if not file.is_file():
            raise FileNotFoundError(file.relative_to(ROOT))
    return sorted(set(files))


def write_archive(target, files):
    target.parent.mkdir(parents=True, exist_ok=True)
    temp = target.with_suffix('.tmp.zip')
    names = [p.relative_to(ROOT).as_posix() for p in files]
    assert len(names) == len(set(names)), 'Duplicate ZIP entry'
    for name in names:
        assert '\\' not in name and not name.startswith('/') and '..' not in name.split('/')
        assert Path(name).name != '.env'
    try:
        with ZipFile(temp, 'w', ZIP_DEFLATED, compresslevel=6) as archive:
            for name, file in zip(names, files):
                archive.write(file, name)
        with ZipFile(temp) as archive:
            assert archive.testzip() is None
            assert set(archive.namelist()) == set(names)
            for name, file in zip(names, files):
                assert hashlib.sha256(archive.read(name)).digest() == hashlib.sha256(file.read_bytes()).digest()
        os.replace(temp, target)
    finally:
        temp.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT / 'deliverables/stock-screener-actuals.zip')
    args = parser.parse_args()
    files = source_files()
    write_archive(args.output, files)
    result = {'archive': str(args.output.resolve()), 'files': len(files),
              'bytes': args.output.stat().st_size,
              'sha256': hashlib.sha256(args.output.read_bytes()).hexdigest()}
    print(json.dumps(result, ensure_ascii=True))


if __name__ == '__main__':
    main()
