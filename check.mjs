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
  const {guestStatusViewSchema}=await import(path.join(os.homedir(),'Documents/openchamber-src/packages/sdk/dist/schemas.js'))
  async function status(event,sessionId='one') {
    const url=new URL(`http://${host}:${port}/status`)
    url.searchParams.set('directory',temp)
    url.searchParams.set('sessionId',sessionId)
    const res=await fetch(url,{method:event?'POST':'GET',headers:{authorization:'Bearer '+token},body:JSON.stringify(event)})
    assert.equal(res.status,200)
    if (!event) return guestStatusViewSchema.parse(await res.json())
  }
  const first=await status()
  const skillRow=view=>view.rows.find(row=>row.actions?.some(a=>a.kind==='button'&&a.label===id))
  for (const row of first.rows.filter(row=>row.id.startsWith('row-'))) {
    assert.deepEqual(row.actions.map(a=>a.kind),['switch','button'])
  }
  const toggle=skillRow(first).actions[0]
  assert.equal(toggle.checked,true)
  if (first.rows[0].actions.length) {
    await status({id:'next'})
    assert.notEqual((await status()).rows[0].value,first.rows[0].value)
    assert.equal((await status(undefined,'two')).rows[0].value,first.rows[0].value)
    await status({id:'prev'})
  }
  await status({id:toggle.id,value:'off'})
  assert.equal(skillRow(await status()).actions[0].checked,false)
  await status({id:toggle.id,value:'on'})
  console.log('Native status: SDK schema, paging, session isolation and switch OK')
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
