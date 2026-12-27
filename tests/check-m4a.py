"""Decode exported M4A jobs independently and compare timestamps and controls."""
from pathlib import Path
from array import array
from math import log10,sqrt
import json,tempfile,subprocess as sp,zipfile

out=Path('test-output')
report=json.loads((out/'m4a-decisions.json').read_text())
valid=[t for t in report['tracks'] if t['key']!='truncated']
regions=[(round(a*44100),round(b*44100)) for a,b,w in json.loads(Path('.work/labels.json').read_text()) if w=='Фонарь.' and b<11]
def decode(p,n):
    raw=sp.check_output(['ffmpeg','-nostdin','-v','error','-i',str(p),'-map','0:a:0','-ar','44100','-ac',str(n),'-f','f32le','-'])
    samples=array('f',raw)
    return [samples[c::n] for c in range(n)]
def delay(x,y,at):
    start=round(44100*at)
    test=range(start,start+7400,73)
    return min(range(2305),key=lambda d:sum((x[k]-y[k+d])**2 for k in test))
stats=[]
with zipfile.ZipFile(out/'m4a-all.zip') as archive,tempfile.TemporaryDirectory() as temp:
    assert archive.testzip() is None
    tracks=[s for s in archive.namelist() if s.endswith('.mp3')]
    assert len(tracks)==len(valid)==6
    assert all('.m4a' not in s.lower() for s in archive.namelist())
    assert len(archive.namelist())==13
    assert tracks[:2]==['Запись с обложкой — clean.mp3','Запись с обложкой (2) — clean.mp3']
    assert json.loads(archive.read('Сбои/Трек 2.json'))['Экспорт']=='MP3 не создан'
    assert archive.read(tracks[0])==(out/'m4a-aac.mp3').read_bytes()
    assert archive.read(tracks[3])==(out/'m4a-alac.mp3').read_bytes()
    for path,t in zip(tracks,valid):
        file=Path(temp)/'check.mp3'
        data=archive.read(path)
        assert b'CT-QA-PRIVATE' not in data
        file.write_bytes(data)
        meta=json.loads(sp.check_output(['ffprobe','-v','error','-of','json','-show_format','-show_streams',str(file)]))
        stream,=meta['streams']
        channels=t['channels']
        assert stream['codec_name']=='mp3' and stream['sample_rate']=='44100' and stream['channels']==channels
        assert stream['bit_rate']=='320000' and not stream.get('tags') and not meta['format'].get('tags')
        assert abs(float(meta['format']['duration'])-t['frames']/44100)<.12
        summary=json.loads(archive.read('Отчёты/'+path[:-4]+'.json'))
        expected=[(a,b) for a,b in regions if a<t['frames']]
        assert summary['Применено']==summary['Найдено']==len(expected)
        assert summary['Изменено, кадров']==sum(m['end']-m['start'] for m in t['marks'])
        assert not summary['Сбои']
        # Compare the export with the actual M4A, not the pre-encoding
        # stereo fixture. The ALAC s16 encoder uses a half-sum for mono,
        # whereas ffmpeg's floating-point AAC path uses a constant-power sum.
        source=decode('.work/m4a/'+t['key']+'.m4a',channels)
        assert abs(len(source[0])-t['frames'])<=1
        if t['key']=='alac-1':
            left,right=decode('.work/tones35.flac',2)
            tone=[array('f',((a+b)*.5 for a,b in zip(left,right)))]
        else:
            tone=decode('.work/tones35.flac',channels)
        audio=decode(file,channels)
        timestamps=[1.29,2.4,5.2]+([10.15] if t['frames']>44100*10 else [])
        lags=[delay(source[0],audio[0],a) for a in timestamps]
        print(t['key'],channels,'delay',lags)
        assert max(lags)-min(lags)<=1
        d=lags[0]
        errors=[]
        for c in range(channels):
            x,bg,y=source[c],tone[c],audio[c]
            outside=sqrt(sum((x[i]-y[i+d])**2 for i in range(44100*1,44100*3))/(44100*2))
            assert outside<.001
            for a,b in expected:
                assert any(m['start']<=a and m['end']>=b for m in t['marks'])
                ref=sum((x[i]-bg[i])**2 for i in range(a,b))
                residual=10*log10(sum((y[i+d]-bg[i])**2 for i in range(a,b))/ref)
                print('channel',c+1,'start',a,'relative dB',round(residual,2),'outside RMS',round(outside,6))
                assert residual < -16
                errors.append({'channel':c+1,'at':a/44100,'relativeDb':residual,'outsideRms':outside})
        stats.append({'input':t['key'],'inputFrames':t['frames'],'outputBytes':len(data),
                      'delaySamples':lags,'regions':errors,'channels':channels,'otherStreams':0,'tags':[]})
(out/'m4a-audio.json').write_text(json.dumps(stats,indent=2))
