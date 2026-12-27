"""Cross-check two ends of the tagged 48 kHz lossy input independently."""
from array import array
from pathlib import Path
from math import log10,sqrt
import subprocess as sp
import json

root=Path('test-output')
source=Path('.work/tagged.mp3')
result=root/'tagged-clean.mp3'
metadata=json.loads(sp.check_output(['ffprobe','-v','error','-of','json','-show_format','-show_streams',str(result)]))
stream,=metadata['streams']
assert stream['codec_name']=='mp3' and stream['sample_rate']=='44100' and stream['channels']==2
assert not metadata['format'].get('tags') and not stream.get('tags')
assert b'CT-QA-PRIVATE' not in result.read_bytes()
track=json.loads((root/'tagged-decisions.json').read_text())['recovered']
regions=[(round(a*44100),round(b*44100)) for a,b,w in json.loads(Path('.work/labels.json').read_text()) if w=='Фонарь.' and b<11]
assert len(regions)==2
def decode(path):
    v=array('f',sp.check_output(['ffmpeg','-v','error','-i',str(path),'-map','0:a:0','-ar','44100','-ac','2','-f','f32le','-']))
    return v[0::2],v[1::2]
src=decode(source)
base=decode('.work/tones35.flac')
mp3=decode(result)
def delay(t):
    start=round(t*44100)
    return min(range(3000),key=lambda d:sum((src[c][i]-mp3[c][i+d])**2 for c in range(2) for i in range(start,start+7200,117)))
lags=[delay(t) for t in (1.3,5.1,10.05)]
assert max(lags)==min(lags)
d=lags[0]
print('Delay',lags)
stats=[]
for ch in range(2):
    x,b,y=src[ch],base[ch],mp3[ch]
    # This 48 kHz Xing fixture decodes to 528000 native samples per
    # channel. Web Audio and swresample can round the final output frame
    # in opposite directions. Never align or stretch either timeline.
    assert len(x)==11*44100 and abs(len(x)-track['frames'])<=1
    assert len(y)>=track['frames']+d
    rms=sqrt(sum((x[i]-y[i+d])**2 for i in range(44100,3*44100))/(2*44100))
    assert rms<.003
    for a,z in regions:
        assert any(m['start']<=a and m['end']>=z for m in track['marks'])
        v=sum((x[i]-b[i])**2 for i in range(a,z))
        residual=10*log10(sum((y[i+d]-b[i])**2 for i in range(a,z))/v)
        assert residual < -17
        print('channel',ch+1,'start',a,'relative dB',round(residual,2),'outside RMS',round(rms,6))
        stats.append({'channel':ch+1,'at':a/44100,'relativeDb':residual,'outsideRms':rms})
(root/'tagged-audio.json').write_text(json.dumps({'delaySamples':lags,'regions':stats,
  'frames':{'independentInput':len(src[0]),'browserInput':track['frames'],'mp3WithPadding':len(mp3[0])},
  'audioStreams':1,'otherStreams':0,'tags':[]},indent=2))
