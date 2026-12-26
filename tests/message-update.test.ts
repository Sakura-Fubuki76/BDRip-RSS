import {test} from 'node:test'
import assert from 'node:assert/strict'
import {database} from './db'
import {backfillTorrents} from '../src/push'
test('late resources update the existing Telegraph page and do not send another message',async()=>{
 const {db,sqlite}=database();const old=globalThis.fetch
 sqlite.exec("INSERT INTO feeds(id,url,title,created_at) VALUES('f','https://example.com','VCB-Studio',1); INSERT INTO items(id,feed_id,guid,title,link,fetched_at,subject_id,subject_name,telegraph_url,message_id,pushed_at,torrent_id,torrent_name,torrent_url) VALUES('i','f','g','Anime','https://example.com/post',1,99,'示例动画','https://telegra.ph/Anime-01',42,1,2,'Anime','https://nyaa.si/download/2.torrent')")
 const calls:string[]=[];let sentBody=''
 try{globalThis.fetch=async(url,init)=>{
  const u=String(url);calls.push(u)
  if(u.includes('telegra.ph/editPage')){sentBody=String(init?.body??'');return Response.json({ok:true,result:{path:'Anime-01',url:'https://telegra.ph/Anime-01'}})}
  return Response.json({id:99,name:'Anime'})
 };await backfillTorrents({DB:db,PUSH_ENABLED:'true',TG_TOKEN:'test',PUSH_CHAT_ID:'test',TELEGRAPH_TOKEN:'tgph'},1)
 assert.ok(calls.some(u=>u.includes('telegra.ph/editPage')));assert.ok(!calls.some(u=>u.includes('telegram.org')))
 assert.ok(sqlite.prepare('SELECT markup_at FROM items').get()!.markup_at)
 assert.ok(new URLSearchParams(sentBody).get('content')?.includes('https://nyaa.si/download/2.torrent'))
 }finally{globalThis.fetch=old;sqlite.close()}
})

test('a failed Telegraph update waits before retrying without resending',async()=>{
 const {db,sqlite}=database();const old=globalThis.fetch;let editCalls=0
 sqlite.exec("INSERT INTO feeds(id,url,title,created_at) VALUES('f','https://example.com','VCB-Studio',1); INSERT INTO items(id,feed_id,guid,title,fetched_at,subject_id,subject_name,telegraph_url,message_id,pushed_at,torrent_id,torrent_name,torrent_url) VALUES('i','f','g','Anime',1,99,'示例动画','https://telegra.ph/Anime-01',42,1,2,'Anime','https://nyaa.si/download/2.torrent')")
 const env={DB:db,PUSH_ENABLED:'true',TG_TOKEN:'test',PUSH_CHAT_ID:'test',TELEGRAPH_TOKEN:'tgph'}
 try{globalThis.fetch=async(url)=>{if(String(url).includes('telegra.ph/editPage')){editCalls++;throw new Error('timeout')}return Response.json({id:99,name:'Anime'})};await backfillTorrents(env,1);await backfillTorrents(env,1)
 assert.equal(editCalls,1);const row=sqlite.prepare('SELECT markup_at,markup_next_at,markup_attempts,pushed_at FROM items').get()!
 assert.equal(row.markup_at,null);assert.equal(row.markup_attempts,1);assert.ok(Number(row.markup_next_at)>Date.now());assert.equal(row.pushed_at,1)
 }finally{globalThis.fetch=old;sqlite.close()}
})
