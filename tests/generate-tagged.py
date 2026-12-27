"""Lossy 48 kHz VBR fixture with test pattern, non-lyrical ID3 markers and speech."""
from pathlib import Path
import subprocess as sp
import json

root=Path('.work')
file=root/'tagged.mp3'
sp.run(['ffmpeg','-hide_banner','-v','error','-y','-i',str(root/'speech11.flac'),
    '-f','lavfi','-i','testsrc=size=96x96:rate=1:duration=1',
    '-map','0:a:0','-map','1:v:0','-c:a','libmp3lame','-q:a','4','-ar','48000',
    '-c:v','png','-disposition:v','attached_pic','-id3v2_version','3',
    '-metadata','title=Техническая проверка метаданных','-metadata','album=Синтетическая запись',
    '-metadata','artist=Тестовый голос','-metadata','comment=CT-QA-PRIVATE-COMMENT',
    '-metadata','lyrics=CT-QA-PRIVATE-FIELD','-metadata:s:v','title=Калибровочный сигнал',
    '-metadata:s:v','comment=Cover (front)',str(file)],check=True)
d=json.loads(sp.check_output(['ffprobe','-v','error','-of','json','-show_format','-show_streams',str(file)]))
a,v=d['streams']
assert a['codec_name']=='mp3' and a['sample_rate']=='48000' and a['channels']==2
assert v['disposition']['attached_pic']==1 and abs(float(d['format']['duration'])-11)<.1
assert set(['title','artist','album','comment','lyrics']).issubset({s.lower() for s in d['format']['tags']})
assert b'Xing' in file.read_bytes()
print(a['sample_rate'],a['bit_rate'],v['codec_name'],d['format']['tags'].keys())
