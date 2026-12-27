"""Measure the manual exception made between two real windows of ASR."""
from array import array
from pathlib import Path
from math import sqrt,log10
import subprocess as sp
import json

sr=44100
out=Path('test-output')
marks=json.loads((out/'partial-marks.json').read_text())
targets=[(round(a*sr),round(b*sr)) for a,b,w in json.loads(Path('.work/labels.json').read_text()) if w=='Фонарь.']
def decode(file):
    v=array('f',sp.check_output(['ffmpeg','-v','error','-i',str(file),'-ac','2','-ar',str(sr),'-f','f32le','-']))
    return v[0::2],v[1::2]
src=decode('.work/speech35.flac')
base=decode('.work/tones35.flac')
mp3=decode(out/'partial-clean.mp3')
def lag(t):
    first=round(t*sr)
    return min(range(2305),key=lambda d:sum((src[0][i]-mp3[0][i+d])**2 for i in range(first,first+8000,53)))
lags=[lag(t) for t in (1.3,15.45,30.23)]
assert max(lags)==min(lags)
d=lags[0]
cases=[]
assert len(marks)==len(targets)==4
for idx,(a,b) in enumerate(targets):
    action='cut' if idx else 'keep'
    assert marks[idx]['decision']==action
    if idx:
        assert marks[idx]['start']<=a and marks[idx]['end']>=b
    for ch in range(2):
        x,bg,y=src[ch],base[ch],mp3[ch]
        speech=sum((x[i]-bg[i])**2 for i in range(a,b))
        ratio=10*log10(sum((y[i+d]-bg[i])**2 for i in range(a,b))/speech)
        error=sqrt(sum((x[i]-y[i+d])**2 for i in range(a,b))/(b-a))
        print(idx+1,'channel',ch+1,action,'signal relative dB',round(ratio,2),'change',round(error,6))
        if idx:
            assert ratio < -19
        else:
            assert abs(ratio)<.25 and error<.002
        cases.append({'action':action,'at':a/sr,'channel':ch+1,'relativeToVoiceDb':round(ratio,3),'changeRms':error})
(out/'partial-audio.json').write_text(json.dumps({'delaySamples':lags,'regions':cases},indent=2))
