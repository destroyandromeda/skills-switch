import { connectHost } from '@openchamber/sdk'
import { applyHostReady } from '@openchamber/sdk/ui'

type Skill = { id:string, project:boolean, enabled:boolean, manual:boolean, locked:boolean, editable:boolean }
type Editor = { id:string, path:string, original:string, version:string, loading:boolean, saving:boolean, message:string, error:boolean }

const host = connectHost()
const search = document.querySelector('input')!
const rows = document.querySelector('#rows')!
const notice = document.querySelector('#notice')!
const output = document.querySelector('output')!
const nav = document.querySelector('nav')!
const prev = document.querySelector<HTMLButtonElement>('#prev')!
const nextPage = document.querySelector<HTMLButtonElement>('#next')!
const pageSize = 10
let page = 0
let statusView = false
let directory: string | null | undefined
let generation = 0
let busy = false
let skills: Skill[] = []
let editor: Editor | null = null

const editorEl = document.createElement('form')
editorEl.className = 'editor'
editorEl.hidden = true
const pathEl = document.createElement('div')
pathEl.className = 'path'
const area = document.createElement('textarea')
area.spellcheck = false
area.setAttribute('aria-label', 'Содержимое SKILL.md')
const actions = document.createElement('div')
actions.className = 'actions'
const saveBtn = document.createElement('button')
saveBtn.type = 'submit'
saveBtn.textContent = 'Сохранить'
const closeBtn = document.createElement('button')
closeBtn.type = 'button'
closeBtn.textContent = 'Закрыть'
const statusEl = document.createElement('span')
statusEl.className = 'status'
actions.append(saveBtn, closeBtn, statusEl)
editorEl.append(pathEl, area, actions)

const dirty = () => Boolean(editor) && !editor!.loading && area.value !== editor!.original

function syncEditor() {
  if (!editor) { editorEl.hidden = true; return }
  editorEl.hidden = false
  pathEl.textContent = editor.path
  pathEl.title = editor.path
  saveBtn.disabled = editor.loading || editor.saving || !dirty()
  closeBtn.disabled = editor.saving
  statusEl.textContent = editor.message
  statusEl.classList.toggle('error', editor.error)
}

function render() {
  const query = search.value.trim().toLowerCase()
  const total = Math.max(1,Math.ceil(skills.length/pageSize))
  page = Math.min(page,total-1)
  output.textContent = `${statusView?'Включено ':''}${skills.filter(s => s.enabled).length}/${skills.length}`
  nav.hidden = !statusView || total===1
  document.querySelector('#page')!.textContent = `${page+1}/${total}`
  prev.disabled = page===0
  nextPage.disabled = page===total-1
  rows.replaceChildren()
  let shown = 0
  for (const skill of statusView ? skills.slice(page*pageSize,(page+1)*pageSize) : skills) {
    if (!skill.id.toLowerCase().includes(query)) continue
    shown++
    const row = document.createElement('div')
    row.className = 'row'
    const toggle = document.createElement('input')
    toggle.type = 'checkbox'
    toggle.role = 'switch'
    toggle.checked = skill.enabled
    toggle.disabled = busy || skill.locked
    toggle.setAttribute('aria-label', `${skill.id}: ${skill.enabled ? 'включён' : 'выключен'}`)
    toggle.onchange = () => void load({ id:skill.id, enabled:toggle.checked, project:skill.project })
    const name = document.createElement(skill.editable ? 'button' : 'span')
    name.className = 'name'
    name.textContent = skill.id
    let hint = `${skill.id} · ${skill.project ? 'Только в проекте' : 'Во всех проектах'}`
    if (skill.manual) hint += ' · Автор отключил автоматический вызов'
    if (skill.locked) hint += ' · Ограничено другим правилом доступа'
    if (skill.editable) {
      (name as HTMLButtonElement).type = 'button'
      hint += ' · Нажмите, чтобы открыть SKILL.md в редакторе'
      name.addEventListener('click', () => void openSkill(skill.id))
    }
    row.title = hint
    const tag = document.createElement('small')
    tag.textContent = skill.project ? 'Проект' : skill.manual ? 'Вручную' : 'Все'
    tag.className = skill.project ? 'project' : skill.manual ? 'manual' : 'global'
    row.append(toggle, tag, name)
    rows.append(row)
    if (editor?.id === skill.id) rows.append(editorEl)
  }
  if (editor && editorEl.parentElement !== rows) rows.append(editorEl)
  if (!shown && !busy) {
    const empty = document.createElement('div')
    empty.className = 'empty'
    empty.textContent = 'Скиллы не найдены'
    if (editorEl.parentElement === rows) rows.insertBefore(empty, editorEl)
    else rows.append(empty)
  }
  syncEditor()
}

async function load(change?:object) {
  const current = ++generation
  busy = true
  if (change) render()
  try {
    const result = await host.serviceRequest({method:'POST', path:'/skills', body:JSON.stringify({directory, change})})
    if (generation !== current) return
    const data = JSON.parse(result.body)
    if (!Array.isArray(data.skills)) throw Error()
    skills = data.skills
    notice.textContent = data.warning || ''
  } catch {
    if (generation === current) notice.textContent = 'Не удалось обновить Skills. Проверьте доступ к конфигу OpenCode.'
  } finally {
    if (generation === current) { busy = false; render() }
  }
}

function closeEditor() {
  editor = null
  area.value = ''
  area.disabled = false
  render()
}

async function openInApp(id: string): Promise<boolean> {
  try {
    const result = await host.serviceRequest({method:'POST', path:'/skills', body:JSON.stringify({directory, control:id})})
    const data = JSON.parse(result.body)
    return result.status === 200 && data.opened === true
  } catch {
    return false
  }
}

async function openSkill(id: string) {
  if (editor?.id === id && !editor.saving) { closeEditor(); return }
  if (editor?.saving) return
  if (!skills.find(s => s.id === id)?.editable) return
  if (await openInApp(id)) return
  const current: Editor = { id, path:'', original:'', version:'', loading:true, saving:false, message:'Загрузка…', error:false }
  editor = current
  area.value = ''
  area.disabled = true
  render()
  try {
    const result = await host.serviceRequest({method:'POST', path:'/skills', body:JSON.stringify({directory, open:id})})
    const data = JSON.parse(result.body)
    if (editor !== current) return
    if (result.status !== 200 || typeof data.content !== 'string') throw Error(data.error)
    current.path = data.path
    current.original = data.content
    current.version = data.version
    current.loading = false
    current.message = ''
    area.value = data.content
    area.disabled = false
    render()
    area.focus()
  } catch (error) {
    if (editor !== current) return
    current.loading = false
    current.message = error instanceof Error && error.message ? error.message : 'Не удалось открыть файл'
    current.error = true
    syncEditor()
  }
}

async function saveSkill() {
  if (!editor || editor.loading || editor.saving || !dirty()) return
  const current = editor
  const content = area.value
  current.saving = true
  current.message = 'Сохранение…'
  current.error = false
  syncEditor()
  try {
    const result = await host.serviceRequest({method:'POST', path:'/skills', body:JSON.stringify({directory, save:{id:current.id, content, version:current.version}})})
    const data = JSON.parse(result.body)
    if (editor !== current) return
    if (result.status !== 200 || typeof data.version !== 'string') throw Error(data.error)
    current.original = content
    current.version = data.version
    current.message = 'Сохранено'
    void load()
  } catch (error) {
    if (editor !== current) return
    current.message = error instanceof Error && error.message ? error.message : 'Не удалось сохранить'
    current.error = true
  } finally {
    current.saving = false
    if (editor === current) syncEditor()
  }
}

function select(next:string|null) {
  if (directory === next) return
  directory = next
  page = 0
  skills = []
  editor = null
  area.value = ''
  area.disabled = false
  search.value = ''
  rows.replaceChildren()
  notice.textContent = ''
  output.textContent = '…'
  void load()
}

editorEl.onsubmit = event => { event.preventDefault(); void saveSkill() }
closeBtn.onclick = () => closeEditor()
area.oninput = () => syncEditor()
area.onkeydown = event => {
  if (event.key === 'Escape') { event.preventDefault(); closeEditor(); return }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void saveSkill() }
}
search.oninput = render
prev.onclick = () => { page--; render(); rows.scrollTop=0 }
nextPage.onclick = () => { page++; render(); rows.scrollTop=0 }
host.onReady(ctx => {
  applyHostReady(ctx, document.documentElement)
  statusView = ctx.surface==='status'
  search.hidden = statusView
  select(ctx.directory)
})
host.onDirectory(select)
document.addEventListener('visibilitychange', () => { if (!document.hidden && !busy && directory !== undefined) void load() })
