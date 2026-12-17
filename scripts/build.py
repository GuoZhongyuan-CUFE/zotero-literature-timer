"""Build a deterministic Zotero XPI using only Python's standard library."""
from pathlib import Path
import hashlib
import io
import json
import zipfile

ROOT = Path(__file__).resolve().parents[1]
FILES = ('manifest.json', 'bootstrap.js', 'core.js', 'timer.js', 'preferences.xhtml')


def build_bytes():
    buffer = io.BytesIO()
    entries = [(name, ROOT / 'extension' / name) for name in FILES]
    entries.append(('LICENSE', ROOT / 'LICENSE'))
    with zipfile.ZipFile(buffer, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
        for name, file in sorted(entries):
            info = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            content = file.read_text(encoding='utf-8').replace('\r\n', '\n')
            archive.writestr(info, content.encode('utf-8'))
    return buffer.getvalue()


def main():
    manifest = json.loads((ROOT / 'extension/manifest.json').read_text(encoding='utf-8'))
    package = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))
    assert manifest['version'] == package['version'], 'Version mismatch'
    assert manifest['applications']['zotero']['id'] == 'literature-timer@guozhongyuan-cufe.github.io'
    output = ROOT / 'dist'
    output.mkdir(exist_ok=True)
    xpi = output / f"zotero-literature-timer-{manifest['version']}.xpi"
    content = build_bytes()
    assert content == build_bytes(), 'Build is not reproducible'
    xpi.write_bytes(content)
    with zipfile.ZipFile(xpi) as archive:
        assert archive.testzip() is None, 'Invalid ZIP archive'
        assert sorted(archive.namelist()) == sorted((*FILES, 'LICENSE'))
        assert json.loads(archive.read('manifest.json')) == manifest
    digest = hashlib.sha256(content).hexdigest()
    (output / 'SHA256SUMS.txt').write_text(f'{digest}  {xpi.name}\n', encoding='utf-8', newline='\n')
    zot = manifest['applications']['zotero']
    update_manifest = {
        'addons': {
            zot['id']: {
                'updates': [
                    {
                        'version': manifest['version'],
                        'update_link': f"https://github.com/GuoZhongyuan-CUFE/zotero-literature-timer/releases/download/v{manifest['version']}/{xpi.name}",
                        'update_hash': f'sha256:{digest}',
                        'applications': {
                            'zotero': {
                                'strict_min_version': zot['strict_min_version'],
                                'strict_max_version': zot['strict_max_version'],
                            }
                        },
                    }
                ]
            }
        }
    }
    (output / 'update.json').write_text(json.dumps(update_manifest, indent=2) + '\n', encoding='utf-8', newline='\n')
    print(json.dumps({'file': xpi.name, 'bytes': len(content), 'sha256': digest}, indent=2))


if __name__ == '__main__':
    main()
