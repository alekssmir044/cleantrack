"""Check the direct stream and every record in the separate archives."""
from zipfile import ZipFile, ZIP_STORED
import hashlib, json
from pathlib import Path
out=Path('test-output')
def inspect(name,prefix='large'):
    archive=out/f'{prefix}-{name}.zip'
    entries={}
    with ZipFile(archive) as z:
        assert len(set(z.namelist()))==len(z.namelist())
        for f in z.infolist():
            assert f.compress_type==ZIP_STORED
            data=z.read(f) # Includes CRC check
            entries[f.filename]=hashlib.sha256(data).digest()
            if f.filename.endswith('.json'):
                report=json.loads(data)
                assert report['Применено']==21
                assert report['Длительность']=='03:00,000'
                assert report['Сбои']==[]
            else:
                assert f.filename.endswith('mp3')
                assert len(data)>7200000
    print(name,archive.stat().st_size,len(entries)//2)
    return entries
full=inspect('full')
parts=[inspect('part1'),inspect('part2')]
assert len(full)==56 and all(parts)
assert len(parts[0])+len(parts[1])==56
assert list(full.items())==list(parts[0].items())+list(parts[1].items())
assert len({v for k,v in full.items() if k.endswith('mp3')})==1
print('PASS: 28 MP3 + 28 reports. All entries, CRCs, order and content match.')
if (out/'cancel-export.json').exists():
    retry=[inspect('first','cancel-export'),inspect('last','cancel-export')]
    assert list(full.items())==list(retry[0].items())+list(retry[1].items())
    print('PASS: reissued parts match the original after cancellation.')
