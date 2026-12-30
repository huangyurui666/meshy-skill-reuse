import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { createSkillRoute, localSkillCollector } from '../lib/skill-experiment.js'
import { cardEvents, enroll, watchButton } from '../src/client/skill-events.ts'
import { makeCollector } from '../examples/skill-experiment/collector.mjs'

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

test('only eligible, exposed and opened events, never trust client identity or return internals', async () => {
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
    {variant:'control',enrolled:1,exposed:0,clicked:0,ctr:null,repeat_14d:0},
    {variant:'treatment',enrolled:2,exposed:2,clicked:1,ctr:0.5,repeat_14d:0.5},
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
