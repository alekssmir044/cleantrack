"""Measure the manual browser edits using an independent FFmpeg decoder."""
from array import array
from math import sqrt,sin,cos,pi
from pathlib import Path
import subprocess as sp
import zipfile,json

out=Path('test-output')
edits=json.loads((out/'editor-decisions.json').read_text())
def stereo(path):
    v=array('f',sp.check_output(['ffmpeg','-v','error','-i',str(path),'-ar','44100','-ac','2','-f','f32le','-']))
    return v[0::2],v[1::2]
def match(x,y):
    return sum(a*b for a,b in zip(x,y))/sqrt(sum(a*a for a in x)*sum(b*b for b in y))
def component(x,hz,start,end):
    k=2*pi*hz/44100
    r=s=0
    for i in range(round(44100*start),round(44100*end)):
        r+=x[i]*cos(k*i)
        s+=x[i]*sin(k*i)
    return 2*sqrt(r*r+s*s)/(round(44100*end)-round(44100*start))
def delay(original,encoded,at):
    i0=round(44100*at)
    return min(range(2305),key=lambda d:sum((original[i]-encoded[i+d])**2 for i in range(i0,i0+7000,47)))

x=stereo('.work/phrase.flac')[0]
pending=stereo(out/'editor-pending.mp3')[0]
reverse=stereo(out/'editor-reverse.mp3')[0]
lag=delay(x,pending,1.3)
assert 0<=lag<2304
assert lag==delay(x,reverse,1.3)
a,b=edits[0]['marks'][0]['start'],edits[0]['marks'][0]['end']
assert (a,b)==(round(.195*44100),round(.77*44100))
original=match(x[a:b],pending[a+lag:b+lag])
reversed_voice=match(x[a+385:b-385][::-1],reverse[a+385+lag:b-385+lag])
c,d=edits[0]['marks'][1]['start'],edits[0]['marks'][1]['end']
kept=match(x[c:d],reverse[c+lag:d+lag])
print('Delay',lag,'samples. Correlation with original pending, reversed voice, kept',original,reversed_voice,kept)
assert original>.99 and reversed_voice>.9 and kept>.99
tone=stereo('qa/stereo-44100.flac')
beep=stereo(out/'editor-beep.mp3')
for i,hz in enumerate((253,461)):
    y=beep[i][lag:]
    inside=component(y,920,5.75,6.25)
    outside=max(component(y,920,a,a+.5) for a in [1.1,5,6.5,9])
    channel=component(y,hz,5.75,6.25)
    opposite=component(y,714-hz,5.75,6.25)
    control=component(tone[i],hz,5.75,6.25)
    print('Channel',i+1,'frequency',hz,'input',control,'output',channel,'other',opposite,'beep inside/outside',inside,outside)
    assert abs(channel-control)<.005 and opposite<.003
    assert .096<inside<.114 and outside<.002
for kind,count in [('checked',2),('all',3)]:
    with zipfile.ZipFile(out/('editor-'+kind+'.zip')) as z:
        names=[n for n in z.namelist() if n.endswith('.mp3')]
        assert z.testzip() is None and len(names)==count
        assert z.read(names[0])==(out/'editor-reverse.mp3').read_bytes()
        assert z.read(names[1])==(out/'editor-beep.mp3').read_bytes()
        assert len(names[0].encode())<255
        first,second=[json.loads(z.read('Отчёты/'+name[:-4]+'.json')) for name in names[:2]]
        assert first['Состояние']==second['Состояние']=='Проверено вручную'
        assert (first['Найдено'],first['Применено'],first['Оставлено'],first['Ждёт проверки'])==(2,1,1,0)
        assert first['Изменено, кадров']==b-a and first['Итоговые интервалы'][0]['Способ']=='Реверс'
        assert second['Изменено, кадров']==26460 and second['Итоговые интервалы'][0]['Способ']=='Писк'
        assert not any('фонарь' in json.dumps(r,ensure_ascii=False).lower() for r in (first,second))
        print(kind,len(names),'MP3s. Byte identity, safe Unicode filenames, counts and intervals OK')
