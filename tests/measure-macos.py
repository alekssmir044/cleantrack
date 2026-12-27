import os,subprocess as sp,sys,time,json
start=time.time()
output=os.environ.get('STATS','test-output/rss.json')
os.makedirs(os.path.dirname(os.path.abspath(output)),exist_ok=True)
cmd=sys.argv[1:]
proc=sp.Popen(cmd)
data=[]
while proc.poll() is None:
    try:
        table=sp.check_output(['ps','-ax','-o','pid=,ppid=,rss=,%cpu=,comm='],text=True,timeout=4)
        top=0
        rss=cpu=0
        children={proc.pid}
        rows=[]
        for r in table.splitlines():
            fields=r.split(None,4)
            if len(fields)!=5:continue
            pid,ppid,res,c,name=fields
            rows.append((int(pid),int(ppid),int(res),float(c),name))
        for _ in range(6):
            children|={r[0] for r in rows if r[1] in children}
        for pid,ppid,res,c,name in rows:
            if pid in children:
                rss+=res
                cpu+=c
                if 'Renderer' in name:top=max(res,top)
        data.append([round(time.time()-start,2),round(rss/1024,1),round(top/1024,1),round(cpu,1)])
        if len(data)%20==0:open(output,'w').write(json.dumps(data))
    except Exception as e: print(e)
    time.sleep(.8)
open(output,'w').write(json.dumps(data))
print('RESULT',proc.returncode,'seconds',round(time.time()-start,1),'RSS total, largest renderer, cpu max', [max((d[i] for d in data),default=0) for i in [1,2,3]])
sys.exit(proc.returncode)
