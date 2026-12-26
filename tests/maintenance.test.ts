import {test} from 'node:test'
import assert from 'node:assert/strict'
import {database} from './db'
import {refreshMetadata} from '../src/maintenance'

test('scheduled maintenance refreshes historical subjects and skips fresh data',async()=>{
 const {db,sqlite}=database();const old=globalThis.fetch;let requests=0
 sqlite.exec("INSERT INTO feeds(id,url,created_at) VALUES('f','https://example.com',1); INSERT INTO items(id,feed_id,guid,title,fetched_at,subject_id,pushed_at) VALUES('a','f','a','Anime',1,42,1),('b','f','b','Anime',1,42,1); INSERT INTO subject_matches(key,result_json,expires_at) VALUES('expired',NULL,1)")
 try{
  globalThis.fetch=async url=>{requests++;return Response.json(String(url).endsWith('/42')?{id:42,name:'Anime'}:[])}
  assert.deepEqual(await refreshMetadata({DB:db}),{checked:1,available:true})
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM items WHERE metadata_checked_at>0').get()!.n,2)
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM subject_matches').get()!.n,0)
  assert.deepEqual(await refreshMetadata({DB:db}),{checked:0,available:false});assert.equal(requests,1)
 }finally{globalThis.fetch=old;sqlite.close()}
})

test('failed metadata attempts leave other historical subjects eligible',async()=>{
 const {db,sqlite}=database();const old=globalThis.fetch;const ids:string[]=[]
 sqlite.exec("INSERT INTO feeds(id,url,created_at) VALUES('f','https://example.com',1); INSERT INTO items(id,feed_id,guid,title,fetched_at,subject_id) VALUES('a','f','a','Anime',1,42),('b','f','b','Other',1,43)")
 try{
  globalThis.fetch=async url=>{ids.push(String(url).split('/').pop()!);return new Response(null,{status:404})}
  assert.deepEqual(await refreshMetadata({DB:db}),{checked:1,available:false})
  assert.deepEqual(await refreshMetadata({DB:db}),{checked:1,available:false});assert.deepEqual(ids,['42','43'])
 }finally{globalThis.fetch=old;sqlite.close()}
})
