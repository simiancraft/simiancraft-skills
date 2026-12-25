import sys,re
def load(p):
    d={}
    for row in open(p):
        m=re.match(r'^(\d\d)   (before the catch-up|after the catch-up): +(.*)$',row.rstrip('\n'))
        if m: d.setdefault(m.group(1),{})[m.group(2)[:6].strip()]=m.group(3)
    return d
a,b=load(sys.argv[1]),load(sys.argv[2])
diff=[k for k in sorted(a) if a[k]!=b.get(k)]
lo=[k for k in diff if int(k)<=51]; hi=[k for k in diff if int(k)>51]
print(f'{sys.argv[1]} against {sys.argv[2]}: {len(a)} scenes, {len(diff)} differ; among 01 to 51: {len(lo)} ({" ".join(lo)}); among 52 on: {len(hi)} ({" ".join(hi)})')
if len(sys.argv)>3:
    for k in diff: print(' ',k,'|',a[k].get('before'),'/',a[k].get('after'),'=>',b[k].get('before'),'/',b[k].get('after'))
