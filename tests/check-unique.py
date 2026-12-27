"""Cross-check every output and timeline of the 100 different controls."""
from pathlib import Path
import collections,json,zipfile,subprocess as sp,tempfile
from math import sqrt, sin, cos, pi, hypot, log10
from array import array
out=Path('test-output')
run=json.loads((out/'unique.json').read_text())
manifest=json.loads(Path('.work/unique/list.json').read_text())
network=json.loads((out/'unique-network.json').read_text())
assert len(manifest)==len(run['stages'])==run['uniqueFingerprints']==run['demucs']==100
assert all(t['timings'].get('reuse') is None for t in run['stages'])
assert not network['issues']
assert not any('?' in p or not p.startswith('/') for p in network['requests'])
speech=[]
stats=collections.Counter()
tone_stats=[]
labels=[(round(a*44100),round(b*44100)) for a,b,w in json.loads(Path('.work/labels.json').read_text()) if w=='Фонарь.' and b<11]
def decode(file,channels=1):
    raw=sp.check_output(['ffmpeg','-nostdin','-v','error','-i',str(file),'-map','0:a:0','-ar','44100',
                        '-ac',str(channels),'-f','f32le','-'])
    return array('f',raw)
def amplitude(x,f):
    # Short section well clear of MP3 padding. Complex magnitude ignores
    # phase and the unknown absolute start of the stationary test signal.
    start=round(.3*44100)
    samples=x[start:start+22050]
    w=2*pi*f/44100
    return 2*hypot(sum(v*cos(w*j) for j,v in enumerate(samples)),
                   sum(v*sin(w*j) for j,v in enumerate(samples)))/len(samples)

with zipfile.ZipFile(out/'unique-results.zip') as archive,tempfile.TemporaryDirectory() as temp:
    assert archive.testzip() is None
    names=archive.namelist()
    assert len(set(n.casefold() for n in names))==len(names)==200
    assert all(f.compress_type==zipfile.ZIP_STORED for f in archive.infolist())
    audios=[p for p in names if p.endswith('.mp3')]
    assert len(audios)==100
    output=Path(temp)/'check.mp3'
    for i,(src,t,path) in enumerate(zip(manifest,run['stages'],audios)):
        assert path==src['name'].rsplit('.',1)[0]+' — clean.mp3',path
        stats[t['format']]+=1
        stats['mono' if t['channels']==1 else 'stereo']+=1
        assert t['exported']['revision']==t['revision'] and not t['error']
        info=json.loads(archive.read('Отчёты/'+path[:-4]+'.json'))
        assert t['channels']==src['channels']==info['Каналы']
        assert not info['Использован анализ идентичного файла'] and not info['Сбои']
        assert info['Применено']==t['applied']
        pending=info['Ждёт проверки']
        assert pending+info['Применено']+info['Оставлено']==info['Найдено']==len(info['Отметки'])
        assert pending==sum(r['Решение']=='Проверить' for r in info['Отметки'])
        assert 'фонарь' not in json.dumps(info,ensure_ascii=False).lower()
        assert bool(pending or info['Замечания'])==(t['phase']=='review')
        stats['heldForReview']+=t['phase']=='review'
        stats['pendingSpeech' if src['voice'] else 'pendingSignals']+=pending
        payload=archive.read(path)
        assert len(payload)==t['exported']['bytes']
        assert not payload.startswith(b'ID3') and b'CT-QA-PRIVATE' not in payload
        assert (payload[2]>>2)&3==0 and (1 if payload[3]>>6==3 else 2)==t['channels'],path
        assert abs(len(payload)/40000-t['frames']/44100)<.12,path
        intervals=[(r['С кадра'],r['До кадра исключительно']) for r in info['Итоговые интервалы']]
        assert sum(b-a for a,b in intervals)==info['Изменено, кадров']
        assert all(0<=a<b<=t['frames'] for a,b in intervals)
        # Decode with ffmpeg only for independent measurements, never a second ASR.
        output.write_bytes(payload)
        if not src['voice']:
            assert not t['applied'] and not intervals,path
            count=t['channels']
            channels=decode(output,count)
            freqs=[132+i*7,962+i*3]
            levels=[.021+i%5*.002,.020]
            for c in range(count):
                x=channels[c::count]
                amp=amplitude(x,freqs[c])
                other=amplitude(x,freqs[1-c])
                assert amp>0 and other<.05*amp,(path,c,amp,other)
                gain=20*log10(amp/levels[c])
                assert abs(gain)<2,(path,c,gain)
                tone_stats.append(dict(index=i+1,channel=c+1,hz=freqs[c],gainDb=gain,otherRatio=other/amp))
            continue
        original=decode(Path('.work/unique')/src['name'])
        after=decode(output)
        def lag(at):
            p=round(at*44100)
            return min(range(2500),key=lambda d:sum((original[k]-after[k+d])**2 for k in range(p,p+6800,79)))
        offsets=[lag(v) for v in (1.45,2.4,5.25)]
        assert max(offsets)-min(offsets)<=1,(path,offsets)
        delay=offsets[0]
        outside=sqrt(sum((original[k]-after[k+delay])**2 for k in range(44100,3*44100))/88200)
        expected=2 if i in (10,20,30) else 1
        pad=0 if i in (10,20,30,40) else round(44100*i*.002)
        targets=[(a+pad,b+pad) for a,b in labels[:expected]]
        matches=sum(any(a<=start and b>=end for a,b in intervals) for start,end in targets)
        extra=sum(not any(a<end and b>start for start,end in targets) for a,b in intervals)
        unresolved=[]
        def position(timestamp):
            minutes,seconds=timestamp.split(':')
            return round((int(minutes)*60+float(seconds.replace(',','.')))*44100)
        for q in info['Отметки']:
            if q['Решение']!='Проверить':continue
            a,b=position(q['Начало']),min(position(q['Конец']),len(original),len(after)-delay)
            assert not any(start<b and end>a for start,end in intervals)
            power=sum(v*v for v in original[a:b])
            error=sum((original[j]-after[j+delay])**2 for j in range(a,b))
            assert power/(b-a)>1e-5
            difference=10*log10(error/power)
            assert difference<-25,(path,q,difference)
            unresolved.append({**q,'errorRelativeDb':difference})
        speech.append(dict(index=i+1,expected=expected,applied=t['applied'],fullCoverage=matches,extra=extra,
                           lags=offsets,rms=outside,intervals=intervals,targets=targets,pending=unresolved))
        print(path,expected,t['applied'],matches,'covered',extra,'extra',offsets,round(outside,6))
        assert outside<.001,(path,outside)
assert len(speech)==11 and sum(v['expected'] for v in speech)==14
print('PASS: programs',dict(stats),'11 spoken control files, 89 signals. CRC, names, order, channels, decisions, independent model runs.')
print('Signal channels',len(tone_stats),'dB range',min(v['gainDb'] for v in tone_stats),max(v['gainDb'] for v in tone_stats))
print('Targets covered',sum(v['fullCoverage'] for v in speech),'of 14, extra cuts',sum(v['extra'] for v in speech))
(out/'unique-checks.json').write_text(json.dumps({'files':dict(stats),'speech':speech,'signals':tone_stats},indent=2))
