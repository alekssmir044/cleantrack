"""Additional original test speech for built-in categories and homonyms.
Generate timestamps from the unmodified speech clips before running ASR.
"""
from pathlib import Path
from array import array
from math import pi,exp,sin
import subprocess as sp
import tempfile,json

root=Path('.work')
root.mkdir(exist_ok=True)
sr=44100
items=[
  ('Идиот.', 'cut'),
  ('Так называется известный роман.', ''),
  ('Чурбан.', 'pending'),
  ('Это просто кусок дерева.', ''),
  ('Подстрахуй меня у борта корабля.', ''),
  ('Команда купила сукно за три рубля.', ''),
  ('Идиот.', 'cut'),
  ('Вечером все вернулись домой.', ''),
  ('Порно.', 'cut'),
  ('Речь о названии категории.', ''),
  ('Пристрелю.', 'cut'),
  ('Сегодня в зале собрались слушатели.', ''),
  ('Сучка.', 'pending'),
  ('В соседней комнате живёт собака.', 'contains-ambiguous'),
  ('Вино и табак.', ''),
  ('На этом закончим проверку.', '')
]
entries=[]
v=array('f',[0])*round(sr*.21)
for n,(text,mode) in enumerate(items):
    with tempfile.TemporaryDirectory() as td:
        dest=Path(td)/'word.aiff'
        sp.run(['say','-v','Milena','-r',str(168+n%3*13),'-o',str(dest),text],check=True)
        segment=array('f',sp.check_output(['ffmpeg','-v','error','-i',str(dest),'-ar',str(sr),'-ac','1','-f','f32le','-']))
    active=[k for k,x in enumerate(segment) if abs(x)>.004]
    assert active
    a=len(v)
    v.extend(x*(.58+n%4*.06) for x in segment[max(active[0]-200,0):active[-1]+220])
    b=len(v)
    entries.append({'text':text,'decision':mode,'start':a,'end':b})
    v.extend(array('f',[0])*round(sr*(.32+n%3*.045)))
(root/'lexical-labels.json').write_text(json.dumps(entries,ensure_ascii=False,indent=2))
# Stationary two-channel measurement tones and weak early reflections.
background=array('f',(sin(2*pi*hz*n/sr)*.035 for n in range(len(v)) for hz in (317,647)))
mix=array('f',(background[2*i+c]+x*(1-c*.09)+(.1*v[i-(680+c*521)] if i>=1201 else 0)
     for i,x in enumerate(v) for c in (0,1)))
assert max(map(abs,mix))<1
for path,stream in [('lexical',mix),('lexical-background',background)]:
    sp.run(['ffmpeg','-v','error','-y','-f','f32le','-ar',str(sr),'-ac','2','-i','-','-map_metadata','-1',
        '-sample_fmt','s16',str(root/(path+'.flac'))],input=stream.tobytes(),check=True)
print('Test speech length',len(v)/sr,'s.',len(entries),'reference segments')
