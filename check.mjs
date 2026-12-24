import {randomUUID} from 'node:crypto'
import {spawn,execFileSync} from 'node:child_process'
import {once} from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import net from 'node:net'
import {setTimeout as delay} from 'node:timers/promises'
const host=[127,0,0,1].join('.')
const server=net.createServer().listen(0,host)
await once(server,'listening')
const port=server.address().port
server.close()
const token=randomUUID()
const temp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'skills-check-')))
const appData=path.join(temp,'app-data')
fs.mkdirSync(appData,{recursive:true})
fs.writeFileSync(path.join(appData,'settings.json'),JSON.stringify({desktopLocalPort:1}))
const proc=spawn(process.execPath,['dist/service.js'],{env:{...process.env,OPENCHAMBER_SERVICE_PORT:String(port),OPENCHAMBER_SERVICE_TOKEN:token,OPENCHAMBER_SERVICE_DATA_DIR:appData},stdio:'ignore'})
async function query(directory,change) {
  const res=await fetch(`http://${host}:${port}/skills`,{method:'POST',headers:{authorization:'Bearer '+token},body:JSON.stringify({directory,change})})
  assert.equal(res.status,200)
  const data=await res.json()
  assert.ok(!data.warning,data.warning)
  return data.skills
}
const id='oc-test-local'
const item=skills=>skills.find(s=>s.id===id)
const runtime=()=>JSON.parse(execFileSync('opencode',['api','get','/api/skill?location%5Bdirectory%5D='+encodeURIComponent(temp)],{cwd:temp,maxBuffer:16e6})).data.some(s=>s.id===id)
try {
  const folder=path.join(temp,'.agents/skills',id)
  fs.mkdirSync(folder,{recursive:true})
  fs.writeFileSync(path.join(folder,'SKILL.md'),`---\nname: ${id}\ndescription: temporary local skill\n---\nTest`)
  const file=path.join(temp,'opencode.jsonc')
  fs.writeFileSync(file,'{\n  // keep comment\n  "instructions": [],\n}\n')
  await once(proc,'spawn').catch(()=>{})
  await delay(180)
  const global=await query(null)
  console.log('Global skills:',global.length,'project:',global.filter(s=>s.project).length)
  assert.equal(item(global),undefined)
  assert.ok(item(await query(temp))?.project)
  console.log('Initial runtime:',runtime())
  assert.equal(item(await query(temp,{id,project:true,enabled:false})).enabled,false)
  await delay(1100)
  console.log('Disabled runtime:',runtime())
  assert.equal(runtime(),false)
  assert.equal(item(await query(temp)).enabled,false)
  assert.equal(item(await query(process.cwd())),undefined)
  assert.equal(item(await query(temp,{id,project:true,enabled:true})).enabled,true)
  await delay(1100)
  console.log('Restored runtime:',runtime())
  assert.ok(runtime())
  assert.ok(fs.readFileSync(file,'utf8').includes('// keep comment'))

  const post=async body=>{
    const res=await fetch(`http://${host}:${port}/skills`,{method:'POST',headers:{authorization:'Bearer '+token},body:JSON.stringify(body)})
    return {status:res.status,data:await res.json()}
  }
  const skillPath=path.join(folder,'SKILL.md')
  const opened=await post({directory:temp,open:id})
  assert.equal(opened.status,200)
  assert.equal(opened.data.content,fs.readFileSync(skillPath,'utf8'))
  assert.equal(opened.data.path,skillPath)
  const edited='---\nname: '+id+'\ndescription: edited skill\n---\nEdited body\n'
  const saved=await post({directory:temp,save:{id,content:edited,version:opened.data.version}})
  assert.equal(saved.status,200)
  assert.equal(fs.readFileSync(skillPath,'utf8'),edited)
  assert.equal((await post({directory:temp,open:id})).data.version,saved.data.version)
  const conflict=await post({directory:temp,save:{id,content:'stale',version:opened.data.version}})
  assert.equal(conflict.status,409)
  assert.equal((await post({directory:temp,open:'definitely-missing'})).status,404)
  assert.equal((await post({directory:temp,open:'browse:browse'})).status,404)
  assert.equal(item(await query(temp))?.editable,true)
  assert.equal((await post({directory:temp,control:id})).status,502)
  assert.equal((await post({directory:temp,control:'browse:browse'})).status,404)
  console.log('Edit: open → save → stale version rejected; non-local skill read-only')
  console.log('OpenCode: on → off → on; isolated directory and JSONC preserved')
} finally {proc.kill();fs.rmSync(temp,{recursive:true,force:true})}
