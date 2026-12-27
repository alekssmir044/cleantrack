import {readFile,mkdir,copyFile,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'

const destination=resolve('dist','licenses')
await mkdir(destination,{recursive:true})
const libraryNames=['@huggingface/transformers','@huggingface/tokenizers','@huggingface/jinja',
  '@zip.js/zip.js','wasm-media-encoders','@swc/helpers']
let index='Чистый трек · Сторонние компоненты\n\n'
for (const name of libraryNames) {
  const pkg=JSON.parse(await readFile('node_modules/'+name+'/package.json','utf8'))
  const filename=name.replace(/^@/,'').replace('/','-')+'.txt'
  await copyFile(resolve('node_modules',name,'LICENSE'),resolve(destination,filename))
  index+=name+' '+pkg.version+' · '+pkg.license+' · '+filename+'\n'
}
for (const name of ['ORT-LICENSE.txt','ORT-NOTICES.txt','LAME-COPYING.txt','ALAC-NOTICE.txt'])
  await copyFile(resolve('licenses',name),resolve(destination,name))
index+=`
ONNX Runtime Web 1.31.0-dev.20260914-8d85527a0 · MIT · ORT-LICENSE.txt, ORT-NOTICES.txt
https://github.com/microsoft/onnxruntime/tree/8d85527a010e294a26b274749f74294b2a32cec5
LAME 3.100 · LGPL · LAME-COPYING.txt
https://lame.sourceforge.io/ · https://github.com/arseneyr/wasm-media-encoders
Apple Lossless · описание формата и эталонная реализация Apple · ALAC-NOTICE.txt
Golos Text · SIL OFL 1.1 · /fonts/OFL.txt
https://github.com/googlefonts/golos-text

Веса хранятся отдельно. Сведения о происхождении и контрольные суммы в MODELS.md в папке проекта.
`
await writeFile(resolve(destination,'index.txt'),index)
