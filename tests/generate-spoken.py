"""Generate only original nonmusical control speech, tones and bursts on macOS.
Needs the local Milena voice, Python 3 and ffmpeg. Never reads the user library.
"""
from pathlib import Path
from array import array
from math import pi,exp,sin
import subprocess as sp
import tempfile
import json

rate=44100
out=Path('.work')
out.mkdir(exist_ok=True)
def synth(text,trim=True):
    with tempfile.TemporaryDirectory() as temp:
        name=Path(temp)/'speech.aiff'
        sp.run(['say','-v','Milena','-r','170','-o',str(name),text],check=True)
        data=sp.check_output(['ffmpeg','-v','error','-i',str(name),'-ar',str(rate),'-ac','1','-f','f32le','-'])
    samples=array('f',data)
    if not trim:
        return samples
    active=[i for i,v in enumerate(samples) if abs(v)>.004]
    if not active:
        raise ValueError('The local voice produced no sound')
    return samples[max(0,active[0]-200):active[-1]+220]

def flac(name,samples,channels=2):
    # All generated files reside under the ignored QA scratch directory.
    dest=out/(name+'.flac')
    sp.run(['ffmpeg','-v','error','-y','-f','f32le','-ar',str(rate),'-ac',str(channels),'-i','-',
            '-map_metadata','-1','-sample_fmt','s16',str(dest)],input=samples.tobytes(),check=True)

phrases=[
(0.23,'Фонарь.'),
(1.05,'Сегодня мы идём по улице и смотрим на дома.'),
(4.5,'У магазина на углу стало совсем темно.'),
(8.7,'Фонарь.'),
(9.8,'Рядом шумит река. На берегу стоят два человека.'),
(14.1,'Они говорят о погоде. На улице тепло.'),
(17.7,'Скоро приедет последний автобус.'),
(20.3,'Вдруг в небе загорается яркая звезда.'),
(24.72,'Фонарь.'),
(25.8,'Я возвращаюсь домой и закрываю за собой дверь.'),
(29.85,'Корабля не видно, но я слышу шум воды.'),
(33.55,'Фонарь.')]

pcm=array('f',[0])*(rate*35)
notes=[]
for a,text in phrases:
    segment=synth(text)
    b=a+len(segment)/rate
    if notes and notes[-1][1]>a or b>35:
        raise ValueError('Check that the Milena voice is available and the speech rate matches')
    notes.append([a,b,text])
    start=round(rate*a)
    for i,x in enumerate(segment):
        pcm[start+i]=x*.72
(out/'labels.json').write_text(json.dumps(notes,ensure_ascii=False,indent=2))
# Stationary two-channel measurements with isolated, aperiodic low-frequency bursts.
test=array('f',(sin(2*pi*f*i/rate)*.045 for i in range(len(pcm)) for f in (253,461)))
for pos in [.45,2.4,8.94,15.2,24.9,27.7,33.8]:
    start=round(pos*rate)
    for i in range(round(.09*rate)):
        t=i/rate
        for c in (0,1):
            test[(start+i)*2+c]+=.14*sin(2*pi*90*t)*exp(-t*32)
mix=array('f',(v+pcm[i//2] for i,v in enumerate(test)))
flac('speech35',mix)
flac('tones35',test)
flac('speech6',mix[:rate*2*6])
flac('speech11',mix[:rate*2*11])
flac('silence',array('f',[0])*rate,1)
phrase=synth('Фонарь светит ярко. На улице уже вечер. Зажги фонарь, пожалуйста.',False)
padded=array('f',[0])*round(.3*rate)+phrase+array('f',[0])*round(.6*rate)
flac('phrase',array('f',(v for x in padded for v in (x,x))))
print('Wrote controls and timing labels to',out)
