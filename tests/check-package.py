"""Audit the relocatable local release. Does not require a web server."""
from pathlib import Path, PurePosixPath
from zipfile import ZipFile
from hashlib import sha256
from posixpath import normpath
from urllib.parse import unquote, urlsplit
import re, stat
archive=Path('release/CleanTrack.zip')
with ZipFile(archive) as z:
    names=z.namelist()
    assert len(set(n.casefold() for n in names))==len(names)
    assert z.testzip() is None
    private={'.models','.work','.git','test-output','node_modules','samples','release','.vite','__pycache__'}
    for info in z.infolist():
        n=info.filename
        path=PurePosixPath(n)
        assert not path.is_absolute() and path.parts[0]=='CleanTrack' and '..' not in path.parts
        assert private.isdisjoint(path.parts),n
        assert path.suffix.casefold() not in {'.zip','.aiff','.flac','.m4a','.mp3','.onnx','.raw','.log','.wav','.map','.pyc'},n
        mode=info.external_attr>>16
        assert stat.S_ISREG(mode),n
        assert stat.S_IMODE(mode)==(0o755 if n.endswith('.command') else 0o644),n
        limit=27_000_000 if n=='CleanTrack/dist/runtime/ort-wasm-simd-threaded.asyncify.wasm' else 16_000_000
        assert info.file_size <= limit,n
        source=Path(*path.parts[1:])
        assert source.is_file() and z.read(n)==source.read_bytes(),n
    assert [n for n in names if n.endswith('.command')]==['CleanTrack/Чистый трек.command']
    assert [n for n in names if n.startswith('CleanTrack/dist/') and n.endswith('.html')]==['CleanTrack/dist/index.html']
    for required in ['package.json','package-lock.json','dist/sw.js','dist/runtime/ort-wasm-simd-threaded.asyncify.wasm','dist/index.html','Чистый трек.command','scripts/serve.mjs',
                     'MODELS.md','README.md','QA.md','src/main.ts','src/engine/assets.json','tests/README.md']:
        assert 'CleanTrack/'+required in names,required
    for folder in ('src','dist','scripts','public','licenses','tests','docs'):
        for f in Path(folder).rglob('*'):
            if not f.is_file() or f.name.startswith('.') or '__pycache__' in f.parts:continue
            assert 'CleanTrack/'+str(f) in names,f
    links=0
    for name in ['README.md','QA.md','MODELS.md','docs/validation.md','tests/README.md']:
        doc=PurePosixPath('CleanTrack',name)
        source=z.read(str(doc)).decode()
        for link in re.findall(r'\]\(([^)]+)\)',source):
            dest=urlsplit(link)
            if dest.scheme in ('http','https') or not dest.path:continue
            assert not dest.scheme and not dest.netloc and not dest.path.startswith('/'),(name,link)
            target=normpath(str(doc.parent/unquote(dest.path)))
            assert target in names,(name,link,target)
            links+=1
    print('Local documentation links',links)
    data=z.read('CleanTrack/dist/sw.js').decode()
    print('Cache version',re.search(r"PREFIX \+ '([0-9a-f]{20})'",data)[1])
    print('PASS package',len(names),'files',archive.stat().st_size,'bytes',sha256(archive.read_bytes()).hexdigest())
