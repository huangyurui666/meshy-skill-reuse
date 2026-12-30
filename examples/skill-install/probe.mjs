import {apply as setupSkillTool} from '@deepseek-ai/dsh-tool-skill'
import {tmpdir} from 'node:os'
import {Context} from '@deepseek-ai/cordis'
import {SkillRegistry} from '@deepseek-ai/dsh-skill'
import * as filesystem from '@deepseek-ai/dsh-skill-filesystem'
import {projectRecipe} from '../../src/client/recipe.ts'
import {join,dirname} from 'node:path'
import {rm,mkdtemp, mkdir, writeFile, realpath} from 'node:fs/promises'
import {setTimeout as wait} from 'node:timers/promises'
import assert from 'node:assert/strict'
const base=await realpath(await mkdtemp(join(tmpdir(),'meshy-dsh-test-')))
const name='meshy-project-harbor-props'
const recipe=projectRecipe('harbor-props','旧橡木、深色铁件',['--target-polycount=5000','--target-formats=glb'],'zh')
const host=async()=>{
  const ctx=new Context()
  const reg=ctx.plugin(SkillRegistry)
  const fs=ctx.plugin(filesystem,{...(process.argv.includes('--poll')?{watchUsePolling:true}:{}),dshHome:join(base,'user-dsh'),agentsHome:join(base,'user-agents')})
  for(let i=0;i<100 && fs.state!==2;i++) await wait(10)
  assert.equal(fs.state,2)
  const skills=ctx.get('skills')
  return {skills,dispose(){fs.dispose();reg.dispose()}}
}

// Real DSH loader callbacks with a simulated local agent, blank session and message.
// No desktop UI, real LLM or Meshy API in this test.
const agentFor=()=>({session:{surface:{nodes:[]},seq:0}})
const invoke=async (skills,cwd,text,agent=agentFor())=>{
  const handlers=[]
  setupSkillTool({
    skills, get:()=>undefined, workingDirectory:{host:()=>undefined,ensure:async()=>cwd},
    tools:{register(){}},on:(kind,fn)=>{if(kind==='agent/pre-step')handlers.push(fn)}
  })
  const msg={source:{kind:'user'},content:[{type:'text',text}]}
  const args={agent,signal:new AbortController().signal,messages:[msg]}
  const run=i=>i===handlers.length?Promise.resolve({kind:'accept',messages:[msg]}):handlers[i](args,()=>run(i+1))
  const result=await run(0)
  return result.messages.find(m=>m.source.kind==='skill-invocation')
}
const request='/'+name+' 做一个木桶，先估算积分。'

try {
const other=join(base,'another')
await mkdir(other)
for(const mode of ['git-nested','no-git','existing-dir']) for(const format of ['folder','flat']) {
  const current=agentFor()
  const root=join(base,mode+'-'+format)
  const cwd=mode==='git-nested'?join(root,'assets'):root
  await mkdir(cwd,{recursive:true})
  if(mode==='git-nested') await mkdir(join(root,'.git'))
  if(mode==='existing-dir') await mkdir(join(root,'.dsh','skills'),{recursive:true})
  const target=format==='folder'?join(root,recipe.path):join(root,'.dsh','skills',name+'.md')
  const first=await host()
  if(mode==='git-nested') {
    const wrong=join(cwd,recipe.path)
    await mkdir(dirname(wrong),{recursive:true})
    await writeFile(wrong,recipe.content,{flag:'wx'})
    assert.equal(await first.skills.get(name,{cwd,scope:current}),undefined)
    console.log('nested cwd file below Git root is not discovered, as expected')
  }
  try {
    assert.equal(await first.skills.get(name,{cwd,scope:current}),undefined)
    assert.equal(await invoke(first.skills,cwd,request,current),undefined)
    const t=Date.now()
    await mkdir(dirname(target),{recursive:true})
    await writeFile(target,recipe.content,{flag:'wx'})
    let def
    for(let i=0;i<28;i++){
      def=await first.skills.get(name,{cwd,scope:current})
      if(def)break
      await wait(75)
    }
    console.log(mode,format,'hot read',!!def,'ms',Date.now()-t,'source',def?.source,'invocation',def?.invocation)
    if(def) {
      assert.equal(def.source,'project-dsh')
      assert.equal(await realpath(def.path),target)
      assert.ok(def.content.includes('5000')&&def.content.includes('旧橡木'))
      assert.ok(def.invocation.modelInvocable && def.invocation.userInvocable)
    }
    assert.equal(await first.skills.get(name,{cwd:other}),undefined)
    const loaded=await invoke(first.skills,cwd,request,current)
    if(def) assert.equal(loaded?.source.name,name)
    if(!loaded) assert.equal((await invoke(first.skills,cwd,request))?.source.name,name)
    if(loaded) assert.ok(loaded.content[0].text.includes('5000'))
    assert.equal(await invoke(first.skills,other,request),undefined)
    console.log(mode,format,'current agent',!!loaded,'fresh agent',!!(await invoke(first.skills,cwd,request)))
    await assert.rejects(writeFile(target,'no overwrite',{flag:'wx'}),{code:'EEXIST'})
  } finally {first.dispose()}
  const second=await host()
  try{
    const next=await second.skills.get(name,{cwd})
    assert.equal(next?.source,'project-dsh')
    assert.equal(await realpath(next.path),target)
    assert.equal((await invoke(second.skills,cwd,request))?.source.name,name)
    console.log(mode,'fresh registry read OK, other project isolated, no overwrite')
  }finally{second.dispose()}
}

} finally {
  await rm(base,{recursive:true,force:true})
}
