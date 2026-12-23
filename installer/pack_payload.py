import os, sys, zipfile
from pathlib import Path

def main():
    if len(sys.argv) < 3:
        raise SystemExit('usage: pack_payload.py <projectRoot> <outputZip> [buildInfoOverride]')
    root = Path(sys.argv[1]).resolve()
    out = Path(sys.argv[2]).resolve()
    override = Path(sys.argv[3]).resolve() if len(sys.argv) > 3 and sys.argv[3] else None
    override_bytes = override.read_bytes() if override and override.is_file() else None
    out.parent.mkdir(parents=True, exist_ok=True)
    if out.exists():
        out.unlink()
    # .git 與使用者資料（data/logs/圖）、開發用檔（tests/installer）及打包產物不進安裝包
    excluded = {'data', 'logs', '安裝檔', '圖', '.git', '.github', 'tests', 'installer', 'FEATURES.md', 'README.md', '.gitattributes'}
    count = 0
    replaced = 0
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for dirpath, dirnames, filenames in os.walk(root):
            # Prune excluded directories while walking so their contents are never traversed.
            dirnames[:] = [d for d in dirnames if d not in excluded]
            rel_dir = Path(dirpath).relative_to(root)
            if rel_dir == Path('.'):
                filenames = [f for f in filenames if f not in excluded]
            for fn in sorted(filenames):
                p = Path(dirpath) / fn
                rel = p.relative_to(root).as_posix()
                first = rel.split('/', 1)[0]
                if first in excluded:
                    continue
                if override_bytes is not None and rel == 'build-info.json':
                    z.writestr(rel, override_bytes)
                    replaced = 1
                else:
                    z.write(p, rel)
                count += 1
    extra = ' buildInfoOverride=1' if replaced else ''
    print('entries=' + str(count) + ' bytes=' + str(out.stat().st_size) + extra)

if __name__ == '__main__':
    main()