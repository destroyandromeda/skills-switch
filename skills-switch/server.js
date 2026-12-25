import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import {createHash,randomUUID} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {catalog,skillFile} from './catalog.js'

const home = os.homedir()
const token = process.env.OPENCHAMBER_SERVICE_TOKEN
if (!token) throw Error('Missing service authorization')
const local = path.join(home,'.local/bin/opencode')
const hash = text => createHash('sha256').update(text).digest('hex')
const LIMIT = 4_000_000
function desktopPort() {
  const dirs = [...new Set([process.env.OPENCHAMBER_SERVICE_DATA_DIR, path.join(home,'.config/openchamber')].filter(Boolean))]
  for (const dir of dirs) {
    try {
      const settings=JSON.parse(fs.readFileSync(path.join(dir,'settings.json'),'utf8'))
      const port=settings.desktopLocalPort
      if (Number.isInteger(port)&&port>0&&port<=65535) return {
        port,
        token:typeof settings.desktopLocalClientToken==='string'?settings.desktopLocalClientToken:'',
        password:typeof settings.desktopUiPassword==='string'?settings.desktopUiPassword:''
      }
    } catch {}
  }
  return null
}
async function openInApp(file,directory) {
  const found=desktopPort()
  if (!found) throw Error()
  const base=`http://127.0.0.1:${found.port}`
  const request=async(headers)=>{
    const res=await fetch(base+'/api/openchamber/control',{
      method:'POST',
      headers:{'Content-Type':'application/json',...headers},
      body:JSON.stringify({action:'file.open',input:directory?{path:file,directory}:{path:file}}),
      signal:AbortSignal.timeout(4000)
    })
    const data=await res.json().catch(()=>({}))
    return res.ok&&data.opened===true
  }
  // desktopLocalClientToken is only present when the app issued a client token; otherwise sign in with the local UI password
  if (await request(found.token ? {Authorization:'Bearer '+found.token} : {})) return
  if (!found.password) throw Error()
  const login=await fetch(base+'/auth/session',{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({password:found.password}),
    signal:AbortSignal.timeout(4000)
  })
  const cookie=(login.headers.getSetCookie?.()??[]).map(c=>c.split(';')[0]).join('; ')
  if (!login.ok||!cookie) throw Error()
  if (!await request({Cookie:cookie})) throw Error()
}
async function list(directory,retry=true) {
  const query = directory ? '?location%5Bdirectory%5D='+encodeURIComponent(directory) : ''
  const {stdout} = await promisify(execFile)(fs.existsSync(local)?local:'opencode',['api','get','/api/skill'+query],{
    cwd:home, timeout:8000, maxBuffer:16*1024*1024,
    env:Object.fromEntries(['HOME','PATH','USER','TMPDIR','USERPROFILE','SystemRoot','APPDATA','LOCALAPPDATA'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]))
  })
  const items=JSON.parse(stdout).data
  if (!items.length && retry) {
    await new Promise(resolve=>setTimeout(resolve,500))
    return list(directory,false)
  }
  return items.map(({id,path})=>({id,path}))
}
const pages = new Map()
const pageSize = 10
const keyOf = skill => hash(JSON.stringify([skill.id,skill.project])).slice(0,24)

async function statusView(url,event,send) {
  const directory = url.searchParams.get('directory') || null
  if (directory && !path.isAbsolute(directory)) return send(400,{})
  const key = JSON.stringify([directory,url.searchParams.get('sessionId')])
  const remote = await list(directory).catch(()=>null)
  const skills = catalog(home,directory,remote??[])
  const count = Math.max(1,Math.ceil(skills.length/pageSize))
  let page = Math.min(pages.get(key)??0,count-1)
  if (event) {
    if (event.id==='prev' || event.id==='next') {
      page = Math.max(0,Math.min(count-1,page+(event.id==='next'?1:-1)))
      if (pages.size>=200) pages.delete(pages.keys().next().value)
      pages.set(key,page)
      return send(200,{})
    }
    const skill = skills.find(s=>event.id==='switch-'+keyOf(s) || event.id==='open-'+keyOf(s))
    if (!skill) return send(409,{message:'Обновите список скиллов'})
    if (event.id.startsWith('open-')) {
      const file = skillFile(home,directory,remote??[],skill.id)
      if (!file) return send(404,{message:'Файл недоступен'})
      try { await openInApp(file,directory) }
      catch { return send(502,{message:'OpenChamber не смог открыть SKILL.md в Files'}) }
    } else {
      if (skill.locked || !['on','off'].includes(event.value)) return send(400,{})
      const enabled = event.value==='on'
      if (enabled!==skill.enabled) catalog(home,directory,remote??[],{id:skill.id,project:skill.project,enabled})
    }
    return send(200,{})
  }
  const summary = `${skills.filter(s=>s.enabled).length}/${skills.length}`
  const rows = skills.slice(page*pageSize,(page+1)*pageSize).map(skill=>{
    const id = keyOf(skill)
    const label = skill.id.slice(0,60)
    const actions = [
      {kind:'switch',id:'switch-'+id,label,checked:skill.enabled,disabled:skill.locked},
      {kind:'button',id:'open-'+id,label,disabled:!skill.editable}
    ]
    const tooltip = [skill.id,skill.project?'Проект':'Все проекты',skill.manual&&'Вручную',
      skill.locked&&'Правило доступа',skill.editable&&'Открыть SKILL.md в Files'].filter(Boolean).join(' · ').slice(0,200)
    const scope = skill.project ? 'Проект' : skill.manual ? 'Вручную' : 'Все'
    return {kind:'line',id:'row-'+id,label:scope,tooltip,actions}
  })
  rows.unshift({kind:'line',id:'pages',label:`Включено ${summary}`,value:`${page+1}/${count}`,actions:count===1?[]:[
    {kind:'button',id:'prev',label:'←',disabled:page===0},
    {kind:'button',id:'next',label:'→',disabled:page===count-1}
  ]})
  if (!remote) rows.push({kind:'note',id:'offline',text:'Показаны только локальные скиллы',tone:'warning'})
  return send(200,{summary,rows})
}
http.createServer(async(req,res)=>{
  const send = (code,data)=>res.writeHead(code,{'Content-Type':'application/json'}).end(JSON.stringify(data))
  if (req.headers.authorization!=='Bearer '+token) return send(401,{})
  if (req.url==='/health') return send(200,{})
  try {
    const url = new URL(req.url,'http://localhost')
    if (url.pathname==='/status' && req.method==='GET') return await statusView(url,null,send)
    if (req.method!=='POST'||!['/skills','/status'].includes(url.pathname)) return send(404,{})
    let body=''
    req.setEncoding('utf8')
    for await (const chunk of req) {
      body+=chunk
      if (body.length>LIMIT) throw Error()
    }
    if (url.pathname==='/status') return await statusView(url,JSON.parse(body),send)
    const {directory,change,open,save,control}=JSON.parse(body)
    if (directory!==null && (typeof directory!=='string'||!path.isAbsolute(directory))) throw Error()
    const remote=await list(directory).catch(()=>null)
    const items=remote??[]
    if (control!==undefined) {
      if (typeof control!=='string') throw Error()
      const file=skillFile(home,directory,items,control)
      if (!file) return send(404,{error:'SKILL.md недоступен для редактирования'})
      try {
        await openInApp(file,directory)
        return send(200,{opened:true})
      } catch {
        return send(502,{error:'Стандартный редактор недоступен'})
      }
    }
    if (open!==undefined) {
      if (typeof open!=='string') throw Error()
      const file=skillFile(home,directory,items,open)
      if (!file) return send(404,{error:'SKILL.md недоступен для редактирования'})
      const content=fs.readFileSync(file,'utf8')
      return send(200,{path:file,content,version:hash(content)})
    }
    if (save) {
      const {id,content,version}=save
      if (typeof id!=='string'||typeof content!=='string'||typeof version!=='string'||content.length>2_000_000) throw Error()
      const file=skillFile(home,directory,items,id)
      if (!file) return send(404,{error:'SKILL.md недоступен для редактирования'})
      const current=fs.readFileSync(file,'utf8')
      if (hash(current)!==version) return send(409,{error:'Файл изменён в другом месте — откройте скилл заново'})
      const stat=fs.statSync(file)
      const temp=file+'.'+randomUUID()+'.tmp'
      try {
        fs.writeFileSync(temp,content,{flag:'wx',mode:stat.mode & 0o777})
        fs.chmodSync(temp,stat.mode & 0o777)
        fs.renameSync(temp,file)
      } finally { fs.rmSync(temp,{force:true}) }
      return send(200,{version:hash(content)})
    }
    const skills=catalog(home,directory,items,change)
    send(200,{skills,warning:remote?undefined:'OpenCode API недоступен. Показаны локальные скиллы.'})
  } catch { send(400,{}) }
}).listen(Number(process.env.OPENCHAMBER_SERVICE_PORT),[127,0,0,1].join('.'))
