"""Non-musical local M4A controls. Run generate-spoken.py first."""
from pathlib import Path
import subprocess as sp
import shutil,json,random
root=Path('.work')
out=root/'m4a'
out.mkdir(exist_ok=True,parents=True)
def encode(source,filename,*opts):
    sp.run(['ffmpeg','-nostdin','-v','error','-y','-i',str(source),*opts,str(out/filename)],check=True)
for codec in ('aac','alac'):
    for rate in ('44100','48000'):
        encode(root/'speech11.flac',f'{codec}-{rate}.m4a','-c:a',codec,'-ar',rate,'-b:a','224k','-movflags','+faststart')
    encode(root/'speech6.flac',f'{codec}-1.m4a','-c:a',codec,'-ac','1')
encode(root/'speech11.flac','source.wav','-c:a','pcm_s24le')
if shutil.which('afconvert'):
    for codec in ('aac','alac'):
        output=out/f'coreaudio-{codec}.m4a'
        output.unlink(missing_ok=True)
        args=['-b','224000'] if codec=='aac' else []
        sp.run(['afconvert','-f','m4af','-d',codec,*args,str(out/'source.wav'),str(output)],check=True)
    encode(root/'speech11.flac','native32.wav','-c:a','pcm_s32le')
    for kind,filename,source,opts in [('alac','coreaudio-alac32.m4a','native32.wav',[]),
                                      ('aach','coreaudio-heaac.m4a','source.wav',['-b','64000'])]:
        target=out/filename
        target.unlink(missing_ok=True)
        sp.run(['afconvert','-f','m4af','-d',kind,*opts,str(out/source),str(target)],check=True)
encode(root/'speech11.flac','cover-aac.m4a','-f','lavfi','-i','testsrc=size=96x96:rate=1:duration=1',
    '-map','0:a:0','-map','1:v:0','-c:a','aac','-b:a','256k','-ar','48000','-c:v','png',
    '-disposition:v','attached_pic','-metadata','title=Закрытая метка проверки','-metadata','artist=CT-QA-PRIVATE',
    '-metadata','comment=CT-QA-PRIVATE-COMMENT','-metadata','lyrics=CT-QA-PRIVATE-FIELD')
encode(root/'silence.flac','silence-alac.m4a','-c:a','alac')
encode(root/'speech6.flac','high-alac.m4a','-ar','96000','-c:a','alac','-sample_fmt','s32p')
encode(root/'speech6.flac','low-alac.m4a','-ar','32000','-c:a','alac','-ac','1')
encode(root/'speech6.flac','short-alac.m4a','-af','atrim=end_sample=47','-c:a','alac')
encode(root/'speech6.flac','tail-alac.m4a','-af','atrim=end_sample=8193','-c:a','alac')
# Random PCM exercises the escape (uncompressed packet) path.
raw=random.Random(246819).randbytes(17533*2*3)
sp.run(['ffmpeg','-v','error','-y','-f','s24le','-ac','2','-ar','44100','-i','-',
        '-c:a','alac',str(out/'noise-alac.m4a')],input=raw,check=True)
for file in sorted(out.glob('*.m4a')):
    info=json.loads(sp.check_output(['ffprobe','-v','error','-of','json','-show_format','-show_streams',str(file)]))
    a=info['streams'][0]
    assert a['codec_name'] in ['aac','alac']
    if file.name=='cover-aac.m4a':
        assert info['streams'][1]['disposition']['attached_pic']==1 and b'CT-QA-PRIVATE' in file.read_bytes()
    print(file.name,a['codec_name'],a['sample_rate'],a['channels'],a.get('bits_per_raw_sample'),a['duration'])
