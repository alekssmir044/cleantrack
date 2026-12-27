"""Verify the ZIP created by tests/browser/batch.mjs. Never extract files."""
from pathlib import Path, PurePosixPath
import json
import sys
import zipfile

root = Path("test-output")
label = sys.argv[1] if len(sys.argv)>1 else 'stress'
stats = json.loads((root/(label+'-timings.json')).read_text())
network = json.loads((root/(label+'-network.json')).read_text())
timings = [t for t in stats['tracks'] if t.get('exported')]
assert len(network['issues']) == 0
assert all(path == '/' or path.startswith(('/assets/', '/licenses/', '/model-files/', '/runtime/', '/fonts/', '/icon.', '/tape.', '/index.', '/sw.')) for path in network['requests'])
assert all(t['exported']['revision'] == t['revision'] for t in timings)
def from_clock(value):
    m,s = value.replace(',','.').split(':')
    return int(m)*60+float(s)

with zipfile.ZipFile(root/(label+'-results.zip')) as z:
    assert z.testzip() is None
    names = z.namelist()
    assert len(set(n.casefold() for n in names)) == len(names)
    assert all(not PurePosixPath(n).is_absolute() and '..' not in PurePosixPath(n).parts for n in names)
    assert all(i.compress_type == zipfile.ZIP_STORED for i in z.infolist())
    audios = [n for n in names if n.endswith('.mp3')]
    assert len(audios) == len(timings)
    assert audios[:3] == ['Голос — clean.mp3','Контрольный сигнал — clean.mp3','Контрольный сигнал (2) — clean.mp3']
    assert audios[-1] == 'Голос (3) — clean.mp3'
    failures=[n for n in names if n.startswith('Сбои/')]
    assert len(failures) == 2
    assert all(json.loads(z.read(n))['Сбои'] for n in failures)
    assert len(names)==2*len(audios)+len(failures)
    for t,name in zip(timings,audios):
        assert z.getinfo(name).file_size == t['exported']['bytes']
        assert abs(len(z.read(name))/40000 - t['frames']/44100) < .12
        raw=z.read('Отчёты/'+name[:-4]+'.json').decode()
        assert 'фонарь' not in raw.casefold()
        report=json.loads(raw)
        assert abs(from_clock(report['Длительность']) - t['frames']/44100) <= .00051
        assert report['Замечания'] == t['issues']
        assert report['Каналы'] == t['channels']
        assert report['Частота, Гц'] == 44100
        assert report['Использован анализ идентичного файла'] == ('reuse' in t['timings'])
        assert report['Найдено'] == len(report['Отметки'])
        assert report['Найдено'] == sum(report[k] for k in ['Применено','Оставлено','Ждёт проверки'])
        assert report['Применено'] == (1 if name == 'Голос (2) — clean.mp3' else 2 if name.startswith('Голос') else 0)
        intervals=report['Итоговые интервалы']
        frames=0
        previous=0
        for it in intervals:
            a,b=it['С кадра'],it['До кадра исключительно']
            assert previous<=a<b<=t['frames']
            frames += b-a
            previous=b
        assert report['Изменено, кадров'] == frames
        assert abs(report['Изменено, с'] - frames/44100)<.000001
    print('OK',len(audios),'MP3 + reports,',len(failures),'errors. CRC, store, names, order, rates, frame unions, decisions')
print('Elapsed',stats['elapsed'],'ms')
for k in ['copy','decode','demucsInit','demucs','asrInit','asr','reuse','encode']:
    data=[t['timings'][k] for t in timings if k in t['timings']]
    print(k,len(data),'sum',sum(data),'ms, max',max(data))
