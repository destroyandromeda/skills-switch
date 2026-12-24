import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { parse, modify, applyEdits } from 'jsonc-parser'

const valid = id => typeof id === 'string' && /^[\w][\w.:-]{0,255}$/.test(id)
const inside = (file, dir) => file.startsWith(dir + path.sep)
function read(file) {
  if (!fs.existsSync(file)) return { file, raw:'{}', config:{} }
  const raw = fs.readFileSync(file,'utf8')
  const errors = []
  const config = parse(raw, errors, {allowTrailingComma:true})
  if (errors.length || !config || Array.isArray(config) || typeof config !== 'object') throw Error()
  return {file, raw, config}
}

function write(layer, keys, value) {
  const {file, raw} = layer
  const result = applyEdits(raw, modify(raw, keys, value, {
    formattingOptions:{insertSpaces:true,tabSize:2,eol:raw.includes('\r\n')?'\r\n':'\n'}
  }))
  const dir = path.dirname(file)
  fs.mkdirSync(dir,{recursive:true})
  if (fs.realpathSync(dir) !== dir) throw Error()
  const temp = file+'.'+randomUUID()+'.tmp'
  try {
    fs.writeFileSync(temp,result,{flag:'wx',mode:0o600})
    if (fs.existsSync(file)) {
      const stat = fs.lstatSync(file)
      if (!stat.isFile() || fs.readFileSync(file,'utf8') !== raw) throw Error()
      fs.chmodSync(temp,stat.mode & 0o777)
    } else if (raw !== '{}') throw Error()
    fs.renameSync(temp,file)
  } finally { fs.rmSync(temp,{force:true}) }
}

function scan(dir, add, depth=0) {
  if (depth>5 || !fs.existsSync(dir)) return
  for (const item of fs.readdirSync(dir,{withFileTypes:true})) {
    if (item.name.startsWith('.') || (!item.isDirectory() && !item.isSymbolicLink())) continue
    const child = path.join(dir,item.name)
    const file = path.join(child,'SKILL.md')
    if (!fs.existsSync(file)) {
      if (!item.isSymbolicLink()) scan(child,add,depth+1)
      continue
    }
    const stat = fs.statSync(file)
    if (!stat.isFile() || stat.size > 2_000_000) continue
    const meta = fs.readFileSync(file,'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---/u)?.[1]
    const id = meta?.match(/^name:\s*["']?([\w.:-]+)/m)?.[1]
    if (valid(id)) add(id,file,/^disable-model-invocation:\s*true\s*$/m.test(meta))
  }
}

function rules(layer) {
  const lists = [['experimental','policies'],['policies'],['permissions']]
  return lists.flatMap(keys => {
    const list = keys.reduce((item,key)=>item?.[key],layer.config) ?? []
    if (!Array.isArray(list)) throw Error()
    return list.flatMap((r,index)=>{
      if (!['skill.use','integration.use','skill'].includes(r?.action)) return []
      const pattern = r.resource ?? '*'
      if (r.action==='integration.use' && pattern!=='*' && !pattern.startsWith('skill:')) return []
      const id = r.action==='integration.use' ? pattern.replace(/^skill:/,'') : pattern
      const rx = new RegExp('^'+id.replace(/[.+^${}()|[\]\\]/g,'\\$&').replaceAll('*','.*').replaceAll('?','.')+'$')
      return [{layer,keys,index,id,rx,effect:r.effect,plain:Object.keys(r).length===3}]
    })
  })
}

function editable(file, home, dirs) {
  if (!file) return false
  try {
    const real = fs.realpathSync(file)
    const roots = ['.config/opencode/skills','.config/opencode/skill','.agents/skills','.claude/skills']
      .map(dir=>path.join(home,dir))
      .concat(dirs.flatMap(dir=>['.opencode/skills','.opencode/skill','.agents/skills','.claude/skills'].map(sub=>path.join(dir,sub))))
    return roots.some(root => {
      try { return inside(real, fs.realpathSync(root)) } catch { return false }
    })
  } catch { return false }
}

function collect(home, directory, remote) {
  home = fs.realpathSync(home)
  const global = path.join(home,'.config/opencode')
  const dirs = []
  if (directory && path.isAbsolute(directory)) {
    let dir = fs.realpathSync(directory)
    while (dir !== home && dir !== path.dirname(dir)) {
      dirs.unshift(dir)
      dir = path.dirname(dir)
    }
  }
  const pair = dir => ['opencode.json','opencode.jsonc'].map(name=>read(path.join(dir,name)))
  const globals = pair(global)
  const layers = [...globals,...dirs.flatMap(pair),...dirs.flatMap(dir=>pair(path.join(dir,'.opencode')))]
  const policies = layers.flatMap(rules)
  const entries = new Map()
  function add(id,file,manual=false,projectRoot=null) {
    if (!valid(id)) return
    entries.set(id,{id,file,manual,projectRoot})
  }
  for (const dir of ['.claude/skills','.agents/skills','.config/opencode/skill','.config/opencode/skills'])
    scan(path.join(home,dir),add)
  for (const root of dirs) {
    for (const dir of ['.claude/skills','.agents/skills','.opencode/skill','.opencode/skills'])
      scan(path.join(root,dir),(id,file,manual)=>add(id,file,manual,root))
  }
  for (const {id,path:file} of remote) {
    if (entries.has(id) || typeof file !== 'string') continue
    const root = dirs.findLast(dir=>inside(file,dir) && !inside(file,path.join(home,'.config')))
    add(id,file,false,root)
  }
  // The API omits denied skills, including virtual skills with no file on disk.
  for (const rule of policies) {
    if (rule.effect==='deny' && valid(rule.id) && !entries.has(rule.id))
      add(rule.id,'',false,dirs.findLast(dir=>inside(rule.layer.file,dir)))
  }
  return {home,dirs,globals,policies,entries}
}

export function skillFile(home, directory, remote, id) {
  const {home: h, dirs, entries} = collect(home, directory, remote)
  const entry = entries.get(id)
  if (!entry || !editable(entry.file, h, dirs)) return null
  return fs.realpathSync(entry.file)
}

export function catalog(home, directory, remote, change) {
  const {dirs, globals, policies, entries} = collect(home, directory, remote)
  const h = fs.realpathSync(home)
  const skills = []
  let applied = false
  for (const {id,file,manual,projectRoot} of entries.values()) {
    const project = Boolean(projectRoot)
    const matches = policies.filter(r=>r.rx.test(id))
    const denied = matches.filter(r=>r.effect==='deny')
    const blocker = denied.at(-1)
    const locked = !!blocker && (blocker.id!==id || !blocker.plain || denied.length>1 ||
      project !== !globals.includes(blocker.layer))
    const enabled = !blocker
    skills.push({id,manual,project,enabled,locked,editable:editable(file,h,dirs)})
    if (change?.id!==id || project!==change.project || change.enabled!==!enabled || locked) continue
    if (blocker) {
      const {layer,keys,index} = blocker
      const list = keys.reduce((obj,key)=>obj[key],layer.config)
      write(layer,list.length===1 ? keys : [...keys,index],undefined)
    } else {
      const targets = project ? ['opencode.json','opencode.jsonc'].map(name=>read(path.join(projectRoot,name))) : globals
      const target = targets.findLast(t=>fs.existsSync(t.file)) ?? targets[0]
      write(target,['policies',-1],{action:'skill.use',resource:id,effect:'deny'})
    }
    applied = true
  }
  if (change) {
    if (!applied) throw Error()
    const refreshed = catalog(home,directory,remote)
    if (change.enabled && !refreshed.some(s=>s.id===change.id)) {
      refreshed.push({...skills.find(s=>s.id===change.id),enabled:true})
    }
    return refreshed
  }
  return skills.sort((a,b)=>Number(b.project)-Number(a.project)||a.id.localeCompare(b.id))
}
