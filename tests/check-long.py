"""Correlate the full length control at both ends and compare to the known backing."""
import json,sys,subprocess
from pathlib import Path
from array import array
from math import log10,sqrt
root=Path('test-output')
name=sys.argv[1] if len(sys.argv)>1 else 'long2'
stats=json.loads((root/(name+'-analysis.json')).read_text())
raw=json.loads((root/(name+'-raw.json')).read_text())
sr=44100
def audio(path):
    return array('f',subprocess.check_output(['ffmpeg','-v','error','-i',str(path),'-ar',str(sr),'-ac','1','-f','f32le','-']))
tone=audio('.work/tones35.flac')
original=audio(root/('control-180-aac.m4a' if stats.get('inputFile')=='control-180-aac.m4a' else 'control-180.flac'))
clean=audio(root/(name+'-clean.mp3'))
assert len(original)==sr*180
assert 0<len(clean)-len(original)<sr*.12
def lag(at):
    a=round(at*sr)
    return min(range(2305),key=lambda d:sum((original[i]-clean[i+d])**2 for i in range(a,a+7200,117)))
delays=[lag(1.3+35*k) for k in range(6)]
outside=[]
for k,delay in enumerate(delays):
    region=range(round((1.1+k*35)*sr),round((3.3+k*35)*sr))
    outside.append(sqrt(sum((original[i]-clean[i+delay])**2 for i in region)/len(region)))
print('Delay every 35 s',delays,'outside RMS',outside)
assert max(delays)-min(delays)<=1
labels=json.loads(Path('.work/labels.json').read_text())
levels=[]
for k in range(6):
    shift=k*sr*35
    for a,b,word in labels:
        if word!='Фонарь.' or b+k*35>180:
            continue
        x=range(round(a*sr),round(b*sr))
        r=sum((clean[shift+i+delays[k]]-tone[i])**2 for i in x)
        p=sum((original[shift+i]-tone[i])**2 for i in x)
        levels.append(round(10*log10(r/p),2))
print('Combined residual against the known backing, relative to the voice (dB)',levels)
print('Words in the windows', [len(p['words']) for p in raw['parts']])
print('Words in the merged timeline',len(raw['words']))
(root/(name+'-audio.json')).write_text(json.dumps({'delaySamples':delays,'residualDb':levels,'outsideRms':outside},indent=2))
assert max(outside)<.001
assert len(levels)==21 and max(levels)<-19
assert not stats['partial']
assert not stats['extra'] and not stats['misses']
assert len(stats['cuts'])==21
assert not any(w['text'].lower().startswith('субтит') for w in raw['words'])
