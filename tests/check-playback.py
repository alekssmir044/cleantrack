"""Compare the actual 44.1 kHz browser output against the known fixture."""
from array import array
from pathlib import Path
from math import sqrt,log10
import subprocess as sp
import json
rate=44100
out=Path('test-output')
def read(path):
    raw=sp.check_output(['ffmpeg','-v','error','-i',str(path),'-f','f32le','-'])
    v=array('f',raw)
    return (v[0::2],v[1::2])
independent=read('.work/speech35.flac')
v=array('f',(out/'playback-source.raw').read_bytes())
orig=(v[0::2],v[1::2])
assert len(orig[0])==rate*12
tone=read('.work/tones35.flac')
v=array('f',(out/'playback-output.raw').read_bytes())
y=(v[0::2],v[1::2])
def error(a,b,c,start,end):
    sample=range(round(start*rate),round(end*rate))
    return sqrt(sum((a[i]-b[i+c])**2 for i in sample)/len(sample))
def delay(t):
    start=round(t*rate)
    # Bound the independent latency search using the first nonzero
    # sample. Two silence regions contain stationary, periodic tones.
    base=next(i for i,v in enumerate(y[0]) if abs(v)>.001)
    candidates=range(max(0,base-1000),min(base+1000,len(y[0])-start-7200))
    return min(candidates,key=lambda d:sum((orig[ch][i]-y[ch][i+d])**2 for ch in range(2) for i in range(start,start+7200,113)))
lags=[delay(t) for t in (1.3,3.8,5.9,7.85,10.02)]
print('Playback sample delay',lags)
assert len(set(lags))==1
lag=lags[0]
data=[]
for ch in range(2):
    decoder=max(abs(a-b) for a,b in zip(orig[ch],independent[ch]))
    # Chrome and FFmpeg can use 32767 or 32768 as the positive
    # denominator. At most one sample quantization step may differ.
    assert decoder<=1/32768
    original=error(orig[ch],y[ch],lag,.24,.64)
    idle=max(error(orig[ch],y[ch],lag,t,t+.27) for t in (1.02,2.1,3.8,4.7,5.12,6.6,7.12,8.05,9.3,10.1))
    # Inspect every sample across all three switches and block edges.
    peak=max(abs(orig[ch][i]-y[ch][i+lag]) for a,b in [(0,8.6),(9.25,11.4)] for i in range(round(a*rate),round(b*rate)))
    voice=error(tone[ch],orig[ch],0,8.7,9.13)
    residual=20*log10(error(tone[ch],y[ch],lag,8.7,9.13)/voice)
    entry={'channel':ch+1,'decoderPeakDifference':decoder,'firstWordOriginalRmsError':original,'outsideRmsErrorMax':idle,'outsidePeak':peak,'secondWordResidualDb':residual}
    print(entry)
    assert original<1e-6 and idle<1e-6 and peak<1e-6 and residual<-19
    data.append(entry)
(out/'playback-audio.json').write_text(json.dumps({'delaySamples':lags,'result':data},indent=2))
