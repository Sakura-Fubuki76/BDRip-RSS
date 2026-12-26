import { test } from 'node:test'
import assert from 'node:assert/strict'
import {database} from './db'
import {addFeed,itemStatements} from '../src/ingest'
import {integer} from '../src/params'
test('duplicate subscriptions remain attached to the existing feed and history stays silent',async()=>{
 const {sqlite,db}=database(); const env={DB:db}
 const feed={title:'Test',siteUrl:'https://example.com',items:[{guid:'1',title:'Article',link:'https://example.com/1',summary:'Old',publishedAt:1}]}
 const first=await addFeed(env,'https://example.com/rss',feed,null,null)
 const second=await addFeed(env,'https://example.com/rss',feed,null,null)
 assert.equal(first.id,second.id); assert.equal(second.existing,true)
 assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM items').get()!.n,1)
 assert.ok(sqlite.prepare('SELECT pushed_at FROM items').get()!.pushed_at)
 await db.batch(await itemStatements(env,first.id,[{...feed.items[0],summary:'New'}],100))
 assert.equal(sqlite.prepare('SELECT summary FROM items').get()!.summary,'New')
 assert.throws(()=>sqlite.exec("INSERT INTO items(id,feed_id,guid,title,fetched_at) VALUES('x','missing','g','t',1)"),/Unknown feed/)
 sqlite.close()
})
test('single-volume BD releases are skipped during ingestion while batches and ranges are kept',async()=>{
 const {sqlite,db}=database(); const env={DB:db}
 const feed={title:'ReinForce',siteUrl:'https://nyaa.si/',items:[
  {guid:'v1',title:'[ReinForce] Seitokai ni mo Ana wa Aru! Vol 1 (BDRip 1920x1080 x264 FLAC)',link:'https://nyaa.si/view/1',summary:'',publishedAt:1},
  {guid:'v2',title:'[ReinForce] Mushoku Tensei S3 Vol.02 (BDRip 1920x1080 x264 FLAC)',link:'https://nyaa.si/view/2',summary:'',publishedAt:2},
  {guid:'r1',title:'[ReinForce] Example Vol 1-4 (BDRip 1920x1080 x264 FLAC)',link:'https://nyaa.si/view/3',summary:'',publishedAt:3},
  {guid:'b1',title:'[ReinForce] Otonari no Tenshi-sama (BDRip 1920x1080 x264 FLAC) batch',link:'https://nyaa.si/view/4',summary:'',publishedAt:4},
  {guid:'f1',title:'[ReinForce] Revolve Story (BDRip 1920x1080 x264 FLAC)',link:'https://nyaa.si/view/5',summary:'',publishedAt:5},
 ]}
 const added=await addFeed(env,'https://nyaa.si/?page=rss&u=ReinForce',feed,null,null)
 assert.equal(added.items,3)
 const guids=(sqlite.prepare('SELECT guid FROM items ORDER BY guid').all() as Array<{guid:string}>).map(r=>r.guid)
 assert.deepEqual(guids,['b1','f1','r1'])
 sqlite.close()
})
test('integer query limits cannot bypass the cap',()=>{for(const s of ['-1','Infinity','NaN','1.5','99999']){const n=integer(s,50,200);assert.ok(n>=1&&n<=200&&Number.isInteger(n))}})
