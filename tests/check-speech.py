"""Measure nonmusical, labelled speech, tones and short pulses. Local QA only."""
from array import array
from pathlib import Path
from math import sqrt,sin,cos,pi,log10
import subprocess as sp
import sys
import json

rate=44100
work=Path('.work')
out=Path('test-output')
label=sys.argv[1] if len(sys.argv)>1 else 'control35'
result=Path(sys.argv[2]) if len(sys.argv)>2 else out/(label+'-result.mp3')
def stereo(path):
    raw=sp.check_output(['ffmpeg','-v','error','-i',str(path),'-ar',str(rate),'-ac','2','-f','f32le','-'])
    v=array('f',raw)
    return (v[0::2],v[1::2])
def db(ratio):
    return round(20*log10(max(1e-12,ratio)),2)
def rms_error(x,ref,a,b,offset=0):
    return sqrt(sum((x[i+offset]-ref[i])**2 for i in range(a,b))/(b-a))
def level(x,a,b,hz,offset=0):
    real=imag=0.
    k=2*pi*hz/rate
    for i in range(a,b):
        real+=x[i+offset]*cos(k*i)
        imag+=x[i+offset]*sin(k*i)
    return 2*sqrt(real*real+imag*imag)/(b-a)
def lag(original,output,at):
    # Match the untouched broadband speech to avoid ambiguous cycles of a tone.
    a=round(rate*at)
    candidates=range(2305)
    return min(candidates,key=lambda k:sum((original[i]-output[i+k])**2 for i in range(a,a+7200,71)))
original=stereo(work/'speech35.flac')
background=stereo(work/'tones35.flac')
encoded=stereo(result)
truth=json.loads((work/'labels.json').read_text())
intervals=[(round(a*rate),round(b*rate)) for a,b,w in truth if w=='Фонарь.']
assert len(intervals)==4
assert 0<len(encoded[0])-len(original[0])<rate*.12
delays=[lag(original[0],encoded[0],t) for t in (1.3,15.45,30.23)]
offset=delays[0]
print('Encoder delay in samples at 1.30, 15.45, 30.23 s',delays)
assert max(delays)-min(delays)<=1
data={'delaySamples':delays,'regions':[]}
decisions=out/(label+'-decisions.json')
if decisions.exists():
    state=json.loads(decisions.read_text())
    cuts=[(m['start'],m['end']) for m in state['marks'] if m['decision']=='cut']
    def match(a,b,c,d):
        return min(b,d)-max(a,c) >= (b-a)*.75
    missed=sum(not any(match(a,b,c,d) for c,d in cuts) for a,b in intervals)
    false=sum(not any(match(a,b,c,d) for a,b in intervals) for c,d in cuts)
    print('Labelled',len(intervals),'cuts',len(cuts),'missed',missed,'extra',false)
    data.update(missed=missed,falsePositive=false,cutCount=len(cuts))
    assert len(cuts)==4 and missed==false==0
for (a,b),pulse in zip(intervals,[.45,8.94,24.9,33.8]):
    residual=[]
    tones=[]
    pulses=[]
    for ch,hz in enumerate((253,461)):
        x,bg,y=original[ch],background[ch],encoded[ch]
        inp=rms_error(x,bg,a,b)
        assert inp>.001
        residual.append(db(rms_error(y,bg,a,b,offset)/inp))
        tones.append(db(level(y,a,b,hz,offset)/level(bg,a,b,hz)))
        p=round(pulse*rate)
        q=p+round(.09*rate)
        pulses.append(db(level(y,p,q,90,offset)/level(bg,p,q,90)))
    record={'at':round(a/rate,3),'residualDb':residual,'backgroundToneDb':tones,'pulse90HzDb':pulses}
    print(record)
    data['regions'].append(record)
    assert max(residual)<-19
    assert max(abs(v) for v in tones)<3
    assert max(abs(v) for v in pulses)<5
unaffected=rms_error(encoded[0],original[0],round(1.05*rate),round(3.55*rate),offset)
data['rmsErrorOutsideCut']=round(unaffected,6)
print('Unaffected speech, RMS error after encoding',data['rmsErrorOutsideCut'])
assert unaffected<.02
(out/(label+'-audio.json')).write_text(json.dumps(data,indent=2))
