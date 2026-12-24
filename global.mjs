import {catalog} from './.test/catalog.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
const home=fs.mkdtempSync(path.join(os.tmpdir(),'skills-home-'))
try {
  const dir=path.join(home,'example')
  fs.mkdirSync(dir)
  const remote=[{id:'example',path:'skill://example/SKILL.md'}]
  const change={id:'example',project:false,enabled:false}
  assert.equal(catalog(home,dir,remote,change)[0].enabled,false)
  assert.equal(catalog(home,null,[])[0].enabled,false)
  assert.equal(catalog(home,null,[],{...change,enabled:true})[0].enabled,true)
  assert.equal(catalog(home,dir,remote)[0].enabled,true)
  assert.equal(fs.existsSync(path.join(dir,'opencode.json')),false)
  console.log('Global virtual skill: off → restored; project untouched')
} finally {fs.rmSync(home,{recursive:true,force:true})}
