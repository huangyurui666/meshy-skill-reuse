import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { createSkillRoute, localSkillCollector } from '../lib/skill-experiment.js'
import { cardEvents, enroll, watchButton, recipeActions } from '../src/client/skill-events.ts'
import { makeCollector, recordSkillRun } from '../examples/skill-experiment/collector.mjs'

const sql = name => readFileSync(new URL('../examples/skill-experiment/' + name + '.sql', import.meta.url), 'utf8')
const request = data => new Request('http://host/api/meshy.skill', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
})
const first = { event: 'skill_eligible', taskId: 'task-1234' }
const account = { subject: 'test-user', region: 'cn' }
const day = 86400
function lab() {
  const db = new DatabaseSync(':memory:')
  db.exec(sql('schema'))
  return db
}

test('only allowlisted events, never trust client identity or return internals', async () => {
  const route = (collect, identity = () => account) => createSkillRoute({ collect, identity })
  assert.deepEqual(await (await route(null)(request(first))).json(), { variant: 'off' })
  const forbidden = () => { throw new Error('private') }
  for (const change of [{ subject:'other' }, { event:'saved' }, { taskId:'bad' }, { prompt:'no' }, { variant:'treatment' }]) {
    assert.equal((await route(forbidden)(request({ ...first, ...change }))).status,400)
  }
  assert.equal((await route(forbidden, () => null)(request(first))).status,403)
  assert.equal((await route(forbidden, () => ({ ...account, subject:'' }))(request(first))).status,403)
  const error = await route(forbidden)(request(first))
  assert.equal(error.status,503)
  assert.doesNotMatch(await error.text(),/private/)
  let user = account
  const changed = route(() => { user = { ...account, region: 'global' }; return 'treatment' }, () => user)
  assert.equal((await changed(request(first))).status,409)
  assert.equal(await enroll(async () => {throw new Error()},first.taskId),null)
})

test('local diagnostics are opt-in, deduplicated and contain no raw account or task', async () => {
  const events = []
  const handler = createSkillRoute({ identity: () => account, collect: localSkillCollector(e => events.push(e)) })
  const arm = await (await handler(request(first))).json()
  assert.deepEqual(await (await handler(request(first))).json(),arm)
  assert.equal(events.length,1)
  assert.doesNotMatch(JSON.stringify(events),/test-user|task-1234/)
})

test('exposure needs a foreground tab and at least half of the button in view', t => {
  const doc = new EventTarget()
  doc.visibilityState='hidden'
  let observe, stopped = false, views = 0
  globalThis.document = doc
  globalThis.IntersectionObserver = class {
    constructor(fn) { observe = fn }
    observe() {}
    disconnect() { stopped = true }
  }
  t.after(() => {delete globalThis.document; delete globalThis.IntersectionObserver})
  const cleanup = watchButton({}, () => { views++ })
  observe([{isIntersecting:true,intersectionRatio:1}])
  assert.equal(views,0)
  observe([{isIntersecting:true,intersectionRatio:0.49}])
  doc.visibilityState='visible'
  doc.dispatchEvent(new Event('visibilitychange'))
  assert.equal(views,0)
  observe([{isIntersecting:true,intersectionRatio:0.5}])
  assert.equal(stopped,true)
  doc.dispatchEvent(new Event('visibilitychange'))
  cleanup()
  assert.equal(views,1)
})

test('A: UI to host to mock DB, stable user assignment, replay, other-site denial and full-cohort outcome',async t => {
  const db=lab()
  t.after(()=>db.close())
  db.exec(`
    INSERT INTO identities VALUES('cn','login-a','a'),('cn','login-b','b'),('cn','login-c','c');
    INSERT INTO creations VALUES
    ('cn','task-aaa1','a',NULL,100,1),('cn','task-aaa2','a',NULL,101,1),
    ('cn','task-bbb1','b',NULL,100,1),('cn','task-ccc1','c',NULL,100,1),
    ('cn','website1','a',NULL,86400,0),('cn','website2','b',NULL,15*86400,0);
  `)
  let login = 'login-a'
  const draws = [1,0,1]
  const collect=makeCollector(db,{now:()=>120,draw:()=>draws.shift()})
  const route=createSkillRoute({identity:()=>({subject:login,region:'cn'}),collect})
  const post=async(event,taskId)=>(await (await route(request({event,taskId}))).json()).variant
  assert.equal(await enroll(post,'task-bbb1'),null)
  assert.equal(collect({subject:'login-a',region:'global',event:'skill_eligible',taskId:'task-aaa1',experiment:'test'}),null)
  assert.equal(await enroll(post,'task-aaa1'),'treatment')
  assert.equal(await enroll(post,'task-aaa2'),'treatment')
  const card=cardEvents(post,'task-aaa1')
  await Promise.all([card.clicked(),card.shown(),card.clicked()])
  await cardEvents(post,'task-aaa1').clicked()
  assert.equal(db.prepare('SELECT count(*) n FROM signals').get().n,4)
  login='login-b'
  assert.equal(await enroll(post,'task-bbb1'),'control')
  assert.equal(await post('skill_clicked','task-bbb1'),null)
  login='login-c'
  assert.equal(await enroll(post,'task-ccc1'),'treatment')
  await cardEvents(post,'task-ccc1').shown()
  db.exec(`INSERT INTO personal_orders VALUES ('p1','c',500,1500),('p2','c',501,500),
    ('p3','a',550,0),('p4','b',30*86400+120,2100)`)
  const [control,treatment]=db.prepare(sql('personal')).all({as_of:31*day})
  assert.equal(control.paid_30d,0)
  assert.equal(treatment.paid_30d,0.5) // c made two purchases without clicking
  assert.equal(treatment.mean_net_cents,1000)
  const usage=db.prepare(sql('usage'))
  assert.equal(usage.all({as_of:day*14}).length,0)
  const rows=usage.all({as_of:day*15}).map(r=>({...r}))
  assert.deepEqual(rows,[
    {variant:'control',enrolled:1,exposed:0,clicked:0,ctr:null,install_request_rate:0,install_rate:0,discovery_rate:0,download_request_rate:0,
      download_after_exposure:null,skill_reuse_rate:0,mean_successful_creations:0,repeat_14d:0},
    {variant:'treatment',enrolled:2,exposed:2,clicked:1,ctr:0.5,install_request_rate:0,install_rate:0,discovery_rate:0,download_request_rate:0,
      download_after_exposure:0,skill_reuse_rate:0,mean_successful_creations:0.5,repeat_14d:0.5},
  ])
})

test('B: other payer, multiple tasks, nonbuyers, cross-subscription displacement, costs and 90-day cutoff',t=>{
  const db=lab()
  t.after(()=>db.close())
  db.exec(`
    INSERT INTO org_trial VALUES('studio','rain','treatment',0),('empty','li','treatment',0),('other','wu','control',0);
    INSERT INTO creations VALUES('cn','model-001','mia','studio',40,0),('cn','model-002','mia','studio',50,0),
    ('cn','model-003','mia','other',28*86400,0);
    INSERT INTO ledger VALUES
    ('l1','studio','admin',20,'first',8000),('l2','studio','admin',25,'seats',1000),
    ('l3','studio','rain',26,'displaced',-2000),('l4','studio',NULL,30,'cost',-600),
    ('l5','studio','admin',50,'refund',-400),('l6','other','wu',30,'credits',1000),
    ('l7','studio','admin',90*86400,'seats',1000);
  `)
  const report=db.prepare(sql('revenue'))
  assert.equal(report.all({as_of:89*day}).length,0)
  const [c,b]=report.all({as_of:90*day})
  assert.equal(c.second_28d,0)
  assert.equal(b.second_28d,0.5)
  assert.equal(b.orgs,2)
  assert.equal(b.seats_cents,1000)
  assert.equal(b.first_cents,8000)
  assert.equal(b.mean_90d_cents,3000)
  assert.equal(b.mean_90d_cents-c.mean_90d_cents,2000)
})

test('same manual access, extra recommendation only in treatment, no analytics when off', async () => {
  const calls = []
  const post = async (name,id) => { calls.push([name,id]); throw new Error('offline') }
  for (const group of ['off','control','treatment']) {
    const card = recipeActions(group,post,first.taskId)
    assert.equal(card.manual,true)
    assert.equal(!!card.events,group === 'treatment')
    if (group !== 'off') assert.equal(card.recommend,group === 'treatment')
    assert.equal(card.requestDownload(),undefined) // native link must proceed even offline
  }
  assert.deepEqual(calls,Array(2).fill(['skill_download_requested',first.taskId]))
})

test('both groups can request downloads; only exposed users enter post-view conversion', async t => {
  const db=lab()
  t.after(()=>db.close())
  db.exec(`
    INSERT INTO identities VALUES('cn','login-a','a'),('cn','login-b','b'),('cn','login-c','c');
    INSERT INTO creations VALUES ('cn','task-aaa1','a',NULL,100,1),
      ('cn','task-bbb1','b',NULL,101,1), ('cn','task-ccc1','c',NULL,102,1);
  `)
  let login, at=120
  const arms=[0,1,1]
  const collect=makeCollector(db,{now:()=>at,draw:()=>arms.shift()})
  const handler=createSkillRoute({identity:()=>({region:'cn',subject:login}),collect})
  const post=async(event,taskId)=>(await (await handler(request({event,taskId}))).json()).variant
  for (const id of ['a','b','c']) {
    login='login-'+id
    const task='task-'+id.repeat(3)+'1'
    assert.equal(await post('skill_download_requested',task),null)
    const group=await enroll(post,task)
    const pending=[]
    const card=recipeActions(group,(name,key)=>{
      const p=post(name,key)
      pending.push(p)
      return p
    },task)
    if (id==='a') assert.equal(await post('skill_shown',task),null)
    if (id==='b') await card.events.clicked()
    card.requestDownload()
    card.requestDownload()
    await Promise.all(pending)
    // Opening the card after a manual download is not a post-view conversion.
    if (id==='c') { at++; await card.events.shown() }
  }
  assert.equal(db.prepare("SELECT count(*) n FROM signals WHERE event='skill_download_requested'").get().n,3)
  const [c,b]=db.prepare(sql('usage')).all({as_of:15*day})
  assert.equal(c.exposed,0)
  assert.equal(c.download_request_rate,1)
  assert.equal(c.download_after_exposure,null)
  assert.equal(b.exposed,2)
  assert.equal(b.clicked,1)
  assert.equal(b.download_request_rate,1)
  assert.equal(b.download_after_exposure,0.5)
  assert.equal(b.skill_reuse_rate,0)
  assert.equal(await post('skill_download_requested','task-aaa1'),null)
})

test('14-day ITT: count confirmed same-Skill runs, distinguish web tasks, retain zero users', t => {
  const db=lab()
  t.after(()=>db.close())
  const start=100, end=start+14*day
  const collect=makeCollector(db,{now:()=>start,draw:()=>1})
  const create=db.prepare("INSERT INTO creations VALUES('cn',?,?,NULL,?,?)")
  const run=(id,taskId,skillId)=>recordSkillRun(db,{region:'cn',subject:id,taskId,skillId})
  for (const id of ['a','b','c','d']) {
    db.prepare("INSERT INTO identities VALUES('cn',?,?)").run(id,id)
    create.run('origin-'+id,id,start,1)
    collect({experiment:'dsh_skill_card_v3',region:'cn',subject:id,taskId:'origin-'+id,event:'skill_eligible'})
  }
  create.run('make-one','a',start+1,1)
  create.run('make-two','a',end-1,1)
  create.run('make-three','b',start+2,1)
  create.run('make-four','b',start+3,1)
  create.run('web-one','c',start+100,0)
  create.run('web-two','c',start+200,0)
  create.run('too-late','d',end,1)
  create.run('too-early','d',start-1,1)
  assert.equal(run('b','make-one','harbor'),false)
  assert.equal(run('a','unknown','harbor'),false)
  assert.equal(run('a','make-one','harbor'),true)
  assert.equal(run('a','make-one','harbor'),false)
  assert.equal(run('a','make-one','other'),false)
  assert.equal(run('a','make-two','harbor'),true)
  assert.equal(run('b','make-three','harbor'),true)
  assert.equal(run('b','make-four','other'),true)
  const q=db.prepare(sql('usage'))
  assert.equal(q.all({as_of:end-1}).length,0)
  const [r]=q.all({as_of:end})
  assert.equal(r.enrolled,4)
  assert.equal(r.skill_reuse_rate,0.25)
  assert.equal(r.mean_successful_creations,1.5)
  assert.equal(r.repeat_14d,0.75)
})

test('v3 installation includes manual control requests, ignores duplicate callbacks and rejects forged success from UI', async t => {
  const db=lab()
  t.after(()=>db.close())
  db.exec(`INSERT INTO identities VALUES ('cn','one','a'),('cn','two','b');
    INSERT INTO creations VALUES('cn','task-1111','a',NULL,10,1),('cn','task-2222','b',NULL,10,1);`)
  const collect=makeCollector(db,{now:()=>15,draw:()=>0})
  const submit=(subject,taskId,event)=>collect({experiment:'dsh_skill_card_v3',subject,region:'cn',taskId,event})
  const send=(event)=>submit('one','task-1111',event)
  assert.equal(send('skill_installed'),null)
  assert.equal(send('skill_eligible'),'control')
  submit('two','task-2222','skill_eligible')
  const handler=createSkillRoute({identity:()=>({subject:'one',region:'cn'}),collect})
  for(const event of ['skill_install_requested','skill_installed','skill_discovered']) {
    assert.equal((await handler(request({taskId:'task-1111',event}))).status,400)
    assert.equal(send(event),'control')
    assert.equal(send(event),'control')
  }
  submit('two','task-2222','skill_install_requested')
  const [r]=db.prepare(sql('usage')).all({as_of:15*day})
  assert.equal(r.install_request_rate,1)
  assert.equal(r.install_rate,.5)
  assert.equal(r.discovery_rate,.5)
  assert.equal(r.skill_reuse_rate,0)
  assert.equal(r.download_request_rate,0)
})

test('unassigned cards retain manual access without recommendations or client event posts', async () => {
  for (const response of [null, 'unexpected', new DOMException('Timed out', 'TimeoutError')]) {
    const calls = []
    const post = async event => {
      calls.push(event)
      if (response instanceof Error) throw response
      return response
    }
    const group = await enroll(post, first.taskId)
    assert.equal(group, null)
    const card = recipeActions(group, post, first.taskId)
    assert.equal(card.manual, true)
    assert.equal(card.recommend, false)
    assert.equal(card.events, undefined)
    card.requestDownload()
    assert.deepEqual(calls, ['skill_eligible'])
  }
})
