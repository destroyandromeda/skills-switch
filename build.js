import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
const src=path.join(os.homedir(),'Documents/openchamber-src')
const outdir=path.resolve('dist')
fs.mkdirSync(outdir,{recursive:true})
for (const name of ['package.json','index.html']) fs.copyFileSync('skills-switch/'+name,outdir+'/'+name)
// root manifest for install-by-git-url: the installer reads package.json at the repo root
const manifest = JSON.parse(fs.readFileSync('skills-switch/package.json','utf8'))
for (const part of Object.values(manifest.openchamber.contributes)) if (part.entry) part.entry = 'dist/'+part.entry
fs.writeFileSync('package.json', JSON.stringify(manifest,null,2)+'\n')
for (const [input,output,target] of [['panel.ts','panel.js','browser'],['server.js','service.js','node']]) {
  await Bun.build({entrypoints:['skills-switch/'+input],target,format:target==='browser'?'iife':'esm',outdir,naming:output,minify:true,
    plugins:[{name:'local',setup(build){
      build.onResolve({filter:/^@openchamber\/sdk(\/ui)?$/},({path:p})=>({path:src+'/packages/sdk/dist/'+(p.endsWith('/ui')?'ui/':'')+'index.js'}))
      build.onResolve({filter:/^jsonc-parser$/},()=>({path:src+'/node_modules/.bun/jsonc-parser@3.3.1/node_modules/jsonc-parser/lib/esm/main.js'}))
    }}]})
}
await Bun.build({entrypoints:['skills-switch/catalog.js'],target:'node',outdir:'.test',plugins:[
  {name:'parser',setup(build){
    build.onResolve({filter:/^jsonc-parser$/},()=>({path:src+'/node_modules/.bun/jsonc-parser@3.3.1/node_modules/jsonc-parser/lib/esm/main.js'}))
  }}
]})
