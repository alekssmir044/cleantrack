"""100 non-identical audio controls. No library media or project state."""
import subprocess as sp
from pathlib import Path
import hashlib, json
root=Path('.work')
out=root/'unique'
out.mkdir(parents=True,exist_ok=True)
items=[]
for i in range(100):
    # Isolated metrology signals with different frequencies, levels and
    # durations. These are unrelated files, never played as a sequence.
    variant=i%4
    ext=['flac','mp3','m4a','m4a'][variant]
    codec=['flac','libmp3lame','aac','alac'][variant]
    opts=['-b:a','192k'] if codec in ['aac','libmp3lame'] else []
    rate=[44100,48000,44100,48000][(i+i//8)%4]
    channels=1 if i%3==0 else 2
    voice=(i%10==0 or i==99)
    direct={10:'coreaudio-heaac.m4a',20:'coreaudio-alac32.m4a',30:'coreaudio-aac.m4a',40:'high-alac.m4a'}
    if i in direct:
        ext='m4a'
        channels=2
    name=f'{i+1:03d} · '+('Проверка речи' if voice else 'Измерение каналов')+'.'+ext
    dest=out/name
    if i in direct:
        dest.write_bytes((root/'m4a'/direct[i]).read_bytes())
    else:
        if voice:
            # Distinct start padding and durations. Ground truth stays
            # tied to the marked speech and is never visible to the app.
            args=['-i',str(root/'speech6.flac'),'-af',f'adelay={i*2}:all=1']
        else:
            length=1.1+(i%11)*.065
            f1=132+i*7
            f2=962+i*3
            wave=f'{.021+i%5*.002}*sin({f1}*2*PI*t)'
            if channels==2: wave+=f'|0.020*sin({f2}*2*PI*t)'
            args=['-f','lavfi','-i',f'aevalsrc={wave}:s={rate}:d={length}']
        sp.run(['ffmpeg','-nostdin','-v','error','-y',*args,'-c:a',codec,'-ar',str(rate),'-ac',str(channels),*opts,str(dest)],check=True)
    checksum=hashlib.sha256(dest.read_bytes()).hexdigest()
    items.append(dict(name=name,voice=voice,channels=channels,checksum=checksum))
assert len(set(t['checksum'] for t in items))==100
(out/'list.json').write_text(json.dumps(items,ensure_ascii=False,indent=2))
print('Unique files',len(items),'speech',sum(t['voice'] for t in items))
