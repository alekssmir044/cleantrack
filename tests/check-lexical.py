"""Evaluate the extra controls independently of the ASR text and align the encoded audio."""
from array import array
from math import sqrt,log10
from pathlib import Path
import json,subprocess
root=Path('test-output')
sr=44100
stats=json.loads((root/'lexical-stats.json').read_text())
truth=json.loads(Path('.work/lexical-labels.json').read_text())
def load(path):
    data=subprocess.check_output(['ffmpeg','-v','error','-i',str(path),'-ac','1','-ar',str(sr),'-f','f32le','-'])
    return array('f',data)
x=load('.work/lexical.flac')
base=load('.work/lexical-background.flac')
y=load(root/'lexical-clean.mp3')
reviewed=load(root/'lexical-reviewed.mp3')
assert len(y)==len(reviewed)
def lag(t):
    start=round(t*sr)
    return min(range(2305),key=lambda d:sum((x[k]-y[k+d])**2 for k in range(start,start+7200,71)))
lags=[lag(t) for t in (1.3,9.2,17.4,24.3)]
print('Delay',lags)
assert max(lags)==min(lags)
d=lags[0]
values=[]
for r in truth:
    pos=range(r['start'],r['end'])
    original=sum((x[k]-base[k])**2 for k in pos)
    residual=10*log10(sum((y[k+d]-base[k])**2 for k in pos)/original)
    change=sqrt(sum((x[k]-y[k+d])**2 for k in pos)/len(pos))
    after=10*log10(sum((reviewed[k+d]-base[k])**2 for k in pos)/original)
    applied=any(m['decision']=='cut' and m['start']<=r['start'] and m['end']>=r['end'] for m in stats['marks'])
    values.append({'start':r['start'],'expected':r['decision'],'automaticCut':applied,'relativeResidualDb':round(residual,2),'reviewedResidualDb':round(after,2),'rmsChange':round(change,6)})
    print(r['start'],r['decision'] or 'neutral',round(residual,2),'dB',round(change,5),'after',round(after,2))
    if applied:
        assert r['decision']=='cut' and residual < -19
    else:
        assert change<.002 and abs(residual)<.8
    if r['decision']=='cut':
        assert after < -19
    else:
        assert abs(after)<.8
        assert sqrt(sum((x[k]-reviewed[k+d])**2 for k in pos)/len(pos))<.002
(root/'lexical-audio.json').write_text(json.dumps({'delaySamples':lags,'coverage':stats['coverage'],'regions':values},indent=2))
assert not stats['extraCuts']
print('Reference targets',len(stats['marked']),'misses',len([x for x in stats['marked'] if not x['match']]),'unlabelled cuts',len(stats['extraCuts']))
