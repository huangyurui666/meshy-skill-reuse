import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {openTrigger} from './share-trigger.mjs'
const use = (n, changes={}) => ({account:'global:rain', skill:'harbor-1', creation:'request'+n,
  task:'task'+n, verified:true, status:'SUCCEEDED', kind:'create_model', live:true, ...changes})
function setup(t) {
  const folder = mkdtempSync(join(tmpdir(), 'skill-check-'))
  const open = () => openTrigger(join(folder,'sample.db'))
  const db = open()
  t.after(()=>{db.close();rmSync(folder,{recursive:true,force:true})})
  return {db,open}
}
test('第 2 次才触发，跨独立连接保留计数', t=>{
  const {db,open}=setup(t)
  assert.equal(db.record(use(1)),false)
  const other=open()
  try { assert.equal(other.record(use(2)),true) } finally { other.close() }
  assert.equal(db.record(use(3)),false)
})
test('失败、取消、预览、来源不明和缺少规范 ID 均不计数',t=>{
  const {db}=setup(t)
  for (const change of [{status:'FAILED'},{status:'CANCELED'},{kind:'preview'},{verified:false},{skill:''}])
    assert.equal(db.record(use(0,change)),false)
  assert.equal(db.record(use(1)),false)
  assert.equal(db.record(use(2)),true)
})
test('重复回调、重试和同一请求的子任务只算一次',t=>{
  const {db}=setup(t)
  for (const e of [use(1),use(1),use(1,{task:'subtask'}),use(2,{task:'task1'})])
    assert.equal(db.record(e),false)
  assert.equal(db.record(use(2)),true)
})
test('区分账号和项目规范',t=>{
  const {db}=setup(t)
  assert.equal(db.record(use(1)),false)
  assert.equal(db.record(use(1,{account:'global:mia'})),false)
  assert.equal(db.record(use(2,{skill:'other'})),false)
  assert.equal(db.record(use(3)),true)
})
test('不在历史记录、其他账号或别的任务展示，刷新不重复领取',t=>{
  const {db}=setup(t)
  db.record(use(1));db.record(use(2))
  for(const e of [use(1),use(2,{live:false}),use(2,{account:'global:mia'}),use(2,{skill:'other'})])
    assert.equal(db.claim(e),false)
  assert.equal(db.claim(use(2)),true)
  assert.equal(db.claim(use(2)),false)
})
