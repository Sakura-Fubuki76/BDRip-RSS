import {test} from 'node:test'
import assert from 'node:assert/strict'
import worker from '../src/index'
import {database} from './db'
test('root serves JSON status, removed web pages return 404, Atom is cached, and admin APIs require auth',async()=>{
 const {db,sqlite}=database();sqlite.exec("INSERT INTO feeds(id,url,title,created_at) VALUES('f','https://example.com/?token=secret','Feed',1)")
 sqlite.prepare('INSERT INTO items(id,feed_id,guid,title,fetched_at,subject_id) VALUES(?,?,?,?,?,?)').run('i','f','g','<script>alert(1)</script>',1,1)
 const base='https://example.workers.dev'
 const env={DB:db,ADMIN_TOKEN:'test',PAGE_BASE:base},ctx={waitUntil(){}} as any
 const root=await worker.fetch(new Request(`${base}/`),env,ctx)
 assert.equal(root.status,200)
 assert.deepEqual(await root.json(),{ok:true,service:'rss-worker',feeds:1,items:1})
 assert.equal(root.headers.get('x-content-type-options'),'nosniff');assert.equal(root.headers.get('x-frame-options'),'DENY')
 const atom=await worker.fetch(new Request(`${base}/feed/f.xml`),env,ctx)
 assert.equal(atom.status,200);assert.ok(atom.headers.get('etag'))
 assert.equal((await worker.fetch(new Request(`${base}/feed/f.xml`,{headers:{'if-none-match':atom.headers.get('etag')!}}),env,ctx)).status,304)
 const feeds=await (await worker.fetch(new Request(`${base}/api/feeds`),env,ctx)).text();assert.ok(!feeds.includes('secret'))
 assert.equal((await worker.fetch(new Request(`${base}/api/admin/status`),env,ctx)).status,401)
 assert.equal((await worker.fetch(new Request(`${base}/api/items/i/retry`,{method:'POST'}),env,ctx)).status,401)
 for(const removed of ['/manage','/item/i','/p/1','/img?u='+encodeURIComponent('https://lain.bgm.tv/pic/cover/l/test.jpg')]){
  assert.equal((await worker.fetch(new Request(`${base}${removed}`),env,ctx)).status,404)
 }
 const magnet=await worker.fetch(new Request(`${base}/magnet?xt=${'a'.repeat(40)}&n=Test`),env,ctx)
 assert.equal(magnet.status,302);assert.equal(magnet.headers.get('location'),`magnet:?xt=urn:btih:${'a'.repeat(40)}&dn=Test`)
 sqlite.close()
})
