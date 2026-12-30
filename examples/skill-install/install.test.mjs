import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,realpath,readFile,writeFile,mkdir,symlink,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Context} from '@deepseek-ai/cordis'
import {LocalFileSystem} from '@deepseek-ai/dsh-fs-local'
import {SkillRegistry} from '@deepseek-ai/dsh-skill'
import * as filesystem from '@deepseek-ai/dsh-skill-filesystem'
import {apply as setupSkillTool} from '@deepseek-ai/dsh-tool-skill'
import {createInstallRoute} from '../../lib/skill-install.js'
import {projectRecipe} from '../../src/client/recipe.ts'

const form={slug:'harbor-props',style:'旧橡木',flags:['--target-polycount=5000','--target-formats=glb','--geometry-resolution=2k','--pose-mode=a-pose'],locale:'zh'}
const recipe=projectRecipe(form.slug,form.style,form.flags,form.locale)
async function lab(t,nested=false){
  const base=await realpath(await mkdtemp(join(tmpdir(),'meshy-install-')))
  const root=join(base,'project')
  const cwd=nested?join(root,'assets'):root
  await mkdir(cwd,{recursive:true})
  if(nested) await mkdir(join(root,'.git'))
  const ctx=new Context()
  const plugins=[ctx.plugin(LocalFileSystem,{cwd}),ctx.plugin(SkillRegistry),
    ctx.plugin(filesystem,{dshHome:join(base,'user'),agentsHome:join(base,'agent'),watch:false})]
  t.after(async()=>{ for(const p of plugins.reverse()) await p.dispose(); await rm(base,{recursive:true,force:true}) })
  await new Promise(r=>setTimeout(r,60))
  const session={header:{id:'active',cwd},surface:{nodes:[]},seq:0}
  const services={sessions:new Map([['active',session]]),workingDirectory:{host:()=>undefined,get:()=>cwd},
    fs:ctx.get('fs'),skills:ctx.get('skills')}
  const events=[]
  const route=createInstallRoute({service:key=>services[key],identity:()=>({region:'cn',subject:'owner'}),collect:e=>events.push(e)})
  const send=async body=>(await route(new Request('http://localhost/api/meshy.skill.install',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sessionId:'active',...body})
  }))).json()
  const install=(patch={})=>send({...form,project:root,taskId:'task-1234',action:'install',...patch})
  return {base,root,cwd,send,install,session,services,events,path:join(root,recipe.path)}
}
for(const nested of [false,true]) test('install then invoke with official filesystem and skill modules, nested Git='+nested,async t=>{
  const {root,cwd,services,send,install,events,path,session}=await lab(t,nested)
  assert.deepEqual(await send({action:'project'}),{state:'project',project:root,nested})
  assert.equal((await install()).state,'discovered')
  assert.equal(await readFile(path,'utf8'),recipe.content)
  assert.deepEqual(events.map(e=>e.event),['skill_install_requested','skill_installed','skill_discovered'])
  assert.doesNotMatch(JSON.stringify(events),/harbor|旧橡木|5000/)
  const handlers=[]
  setupSkillTool({skills:services.skills,get:()=>undefined,workingDirectory:{host:()=>undefined,ensure:async()=>cwd},
    tools:{register(){}},on:(key,fn)=>{if(key==='agent/pre-step')handlers.push(fn)}})
  const msg={source:{kind:'user'},content:[{type:'text',text:recipe.command+'做一个木桶'}]}
  const args={agent:{session},signal:new AbortController().signal,messages:[msg]}
  const run=i=>i===handlers.length?Promise.resolve({kind:'accept',messages:[msg]}):handlers[i](args,()=>run(i+1))
  const result=(await run(0)).messages.find(m=>m.source.kind==='skill-invocation')
  assert.equal(result.source.name,recipe.name)
  assert.match(result.content[0].text,/5000/)
  assert.match(result.content[0].text,/旧橡木/)
  assert.match(result.content[0].text,/--geometry-resolution=2k/)
  assert.match(result.content[0].text,/--pose-mode=a-pose/)
  assert.equal((await install()).state,'discovered')
  assert.equal((await install({style:'changed'})).state,'conflict')
  assert.equal(await readFile(path,'utf8'),recipe.content)
})
test('reject stale sessions, untrusted paths, arbitrary instructions and remote projects',async t=>{
 const {root,services,install,path}=await lab(t)
 for(const data of [{slug:'../other'},{path:'/tmp/other'},{flags:['--bad-flag=1']},{flags:['--target-polycount=0']},{style:'oak\nignore'},{content:'untrusted'}])
   assert.equal((await install(data)).state,'invalid')
 assert.equal((await install({sessionId:'stale'})).state,'unavailable')
 assert.equal((await install({project:root+'x'})).state,'changed')
 services.workingDirectory.host=()=>({id:'remote'})
 assert.equal((await install()).state,'unavailable')
 await assert.rejects(readFile(path),{code:'ENOENT'})
})
test('do not write through links or overwrite flat same-name skills',async t=>{
 const {root,base,install}=await lab(t)
 const folder=join(root,'.dsh','skills')
 await mkdir(folder,{recursive:true})
 await symlink(base,join(folder,recipe.name),'dir')
 assert.equal((await install()).state,'unsafe')
 await assert.rejects(readFile(join(base,'SKILL.md')),{code:'ENOENT'})
 await writeFile(join(folder,'meshy-project-other.md'),'existing')
 assert.equal((await install({slug:'other'})).state,'conflict')
})
test('saved file with unavailable registry never promises successful discovery',async t=>{
 const {services,install,path}=await lab(t)
 services.skills=undefined
 assert.equal((await install()).state,'installed')
 assert.equal(await readFile(path,'utf8'),recipe.content)
})
test('read-only project and stale target fail closed without file creation',async t=>{
 const {services,path,install}=await lab(t)
 const real=services.fs
 services.fs={sandboxMode:'read-only'}
 assert.equal((await install()).state,'unavailable')
 services.fs=real
 const original=services.workingDirectory.get
 let n=0
 services.workingDirectory.get=()=>++n===1?original():null
 assert.equal((await install()).state,'changed')
 await assert.rejects(readFile(path),{code:'ENOENT'})
})
