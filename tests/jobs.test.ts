import {test} from 'node:test'
import assert from 'node:assert/strict'
import {database} from './db'
import {runJob} from '../src/jobs'
test('a running job excludes duplicate execution and records outcomes',async()=>{
 const {sqlite,db}=database();let release!:()=>void
 const wait=new Promise<void>(r=>release=r)
 const first=runJob({DB:db},'refresh',async()=>{await wait;return {feeds:1}})
 await new Promise(r=>setTimeout(r,5))
 assert.deepEqual(await runJob({DB:db},'refresh',async()=>({feeds:2})),{skipped:'already running'})
 release();await first
 assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM job_locks').get()!.n,0)
 assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM job_runs WHERE finished_at IS NOT NULL').get()!.n,1)
 sqlite.close()
})
