import {test} from 'node:test'
import assert from 'node:assert/strict'
import {database} from './db'
import {pushPending,captionFor,renderPreview} from '../src/push'
import {publishPage} from '../src/telegraph'
import {DETAIL_VERSION} from '../src/bangumi'
const detail={v:DETAIL_VERSION,fetchedAt:Date.now(),complete:true,id:1,tags:[],meta:{platform:'TV',date:'2024',score:8,studio:'',source:'',episodes:12}}
function setup(){
 const {db,sqlite}=database()
 sqlite.exec("INSERT INTO feeds(id,url,created_at) VALUES('f','https://example.com',1)")
 sqlite.prepare('INSERT INTO items(id,feed_id,guid,title,summary,fetched_at,subject_id,bgm_json) VALUES(?,?,?,?,?,?,?,?)').run('i','f','g','Anime 1080p HEVC','&'.repeat(420),1,1,JSON.stringify(detail))
 return {db,sqlite,env:{DB:db,PUSH_ENABLED:'true',TG_TOKEN:'test',PUSH_CHAT_ID:'test'}}
}
test('only a confirmed Telegram response marks delivery as sent',async()=>{
 const {env,sqlite}=setup();const old=globalThis.fetch
 try{globalThis.fetch=async()=>Response.json({ok:false,description:'Bad request',error_code:400});assert.equal((await pushPending(env,1)).sent,0)
 const row=sqlite.prepare('SELECT pushed_at,push_status FROM items').get()!;assert.equal(row.pushed_at,null);assert.equal(row.push_status,'failed')
 }finally{globalThis.fetch=old;sqlite.close()}
})
test('ambiguous transport failure is not resent automatically',async()=>{
 const {env,sqlite}=setup();const old=globalThis.fetch;let calls=0
 try{globalThis.fetch=async()=>{calls++;throw new Error('timeout')};await pushPending(env,1);await pushPending(env,1)
 assert.equal(calls,1);assert.equal(sqlite.prepare('SELECT push_status FROM items').get()!.push_status,'unknown')
 }finally{globalThis.fetch=old;sqlite.close()}
})
test('expired processing leases recover and successful message id is stored',async()=>{
 const {env,sqlite}=setup();const old=globalThis.fetch;let sentBody:any=null
 sqlite.exec("UPDATE items SET push_status='processing',push_claim='old',push_lease_until=1,telegraph_url='https://telegra.ph/Anime-01'")
 try{globalThis.fetch=async(_url,init)=>{sentBody=JSON.parse(String(init?.body??'{}'));return Response.json({ok:true,result:{message_id:42}})};assert.equal((await pushPending(env,1)).sent,1)
 const row=sqlite.prepare('SELECT * FROM items').get()!;assert.equal(row.message_id,42);assert.ok(row.pushed_at)
 assert.deepEqual(sentBody.reply_markup.inline_keyboard,[[{text:'详情',url:'https://telegra.ph/Anime-01'}]])
 }finally{globalThis.fetch=old;sqlite.close()}
})
test('captions keep Bangumi synopsis, strip [简介原文], ignore RSS summary, and preserve entities',async()=>{
 const blurb='中文简介内容。\n\n[简介原文]\nここは日本語の原文です。'
 const row:any={title:'Anime 1080p HEVC',feed_title:'Feed',published_at:1,summary:'RSS原始摘要不应出现',blurb,subject_name:'赛马娘 Pretty Derby：新时代之门！'}
 const caption=captionFor(row,{title:'赛马娘 Pretty Derby：新时代之门！',body:blurb,cover:null,rating:0},null,['剧场版'])
 assert.ok(caption.length<=1024);assert.ok(caption.includes('中文简介内容。'));assert.ok(!caption.includes('简介原文'));assert.ok(!caption.includes('日本語の原文'))
 assert.ok(!renderPreview({...row,blurb:null}).includes('RSS原始摘要'))
 assert.ok(caption.includes('#赛马娘_Pretty_Derby_新时代之门 #剧场版'))
 const longCaption=captionFor(row,{title:'Anime',body:'&'.repeat(420),cover:null,rating:0},null,[])
 assert.ok(longCaption.length<=1024);assert.ok(!/&(?:a|am|amp)?…/.test(longCaption));assert.ok(!renderPreview(row).includes('##'))
 const {env,sqlite}=setup();const old=globalThis.fetch;let sentBody:any=null
 sqlite.exec("UPDATE items SET torrent_id=2176439,torrent_name='[Beatrice-Raws] Uma Musume: Pretty Derby - Shinjidai no Tobira (Beginning of a New Era)',torrent_url='https://nyaa.si/download/2176439.torrent',torrent_magnet='magnet:?xt=urn:btih:4c3d302353653c994c7fde7a12778bc61290edbb'")
 try{globalThis.fetch=async(_url,init)=>{sentBody=JSON.parse(String(init?.body??'{}'));return Response.json({ok:true,result:{message_id:43}})};await pushPending(env,1)
 assert.equal(sentBody.reply_markup,undefined)
 }finally{globalThis.fetch=old;sqlite.close()}
})

test('expired sending leases become unknown without another API call',async()=>{
 const {env,sqlite}=setup();const old=globalThis.fetch;let calls=0
 sqlite.exec("UPDATE items SET push_status='sending',push_claim='old',push_lease_until=1")
 try{globalThis.fetch=async()=>{calls++;return Response.json({ok:true,result:{message_id:42}})};await pushPending(env,1)
 assert.equal(calls,0);assert.equal(sqlite.prepare('SELECT push_status FROM items').get()!.push_status,'unknown')
 }finally{globalThis.fetch=old;sqlite.close()}
})

test('a second worker cannot send an item already claimed by another worker',async()=>{
 const {env,sqlite}=setup();const old=globalThis.fetch;let calls=0;let release!:()=>void;let entered!:()=>void
 const gate=new Promise<void>(r=>release=r),started=new Promise<void>(r=>entered=r)
 try{globalThis.fetch=async()=>{calls++;entered();await gate;return Response.json({ok:true,result:{message_id:42}})}
 const first=pushPending(env,1);await started
 assert.equal((await pushPending(env,1)).sent,0);release();assert.equal((await first).sent,1);assert.equal(calls,1)
 }finally{release();globalThis.fetch=old;sqlite.close()}
})

test('a stale selection respects a retry delay set by another worker',async()=>{
 const {env,sqlite}=setup();const old=globalThis.fetch;let calls=0
 const prepare=env.DB.prepare.bind(env.DB)
 env.DB.prepare=((sql:string)=>{
   const statement=prepare(sql)
   if(sql.includes('ORDER BY i.published_at ASC')){
     const all=statement.all.bind(statement)
     statement.all=(async()=>{const rows=await all();sqlite.exec("UPDATE items SET push_status='retry',push_next_at=9999999999999");return rows}) as typeof statement.all
   }
   return statement
 }) as typeof env.DB.prepare
 try{globalThis.fetch=async()=>{calls++;return Response.json({ok:true,result:{message_id:42}})};await pushPending(env,1);assert.equal(calls,0)
 }finally{globalThis.fetch=old;sqlite.close()}
})

test('publishPage appends release group, embeds torrent link, and omits cast/staff',async()=>{
 const old=globalThis.fetch;let body=''
 try{
  globalThis.fetch=async(_url,init)=>{body=String(init?.body??'');return Response.json({ok:true,result:{path:'test',url:'https://telegra.ph/test'}})}
  await publishPage({DB:{} as any,TELEGRAPH_TOKEN:'t'},{
   title:'赛马娘 新时代之门',author:'VCB-Studio',feedTitle:'Beatrice-Raws',publishedAt:1,rating:7.5,summary:'中文简介\n\n[简介原文]\n日本語の原文',cover:null,tags:['剧场版'],originalLink:'https://nyaa.si/view/2176439',detail:null,
   torrent:{name:'[Beatrice-Raws] Uma Musume.mkv',url:'https://nyaa.si/download/2176439.torrent',page:'https://nyaa.si/view/2176439'},
  })
  const params=new URLSearchParams(body)
  assert.equal(params.get('title'),'赛马娘 新时代之门 - Beatrice-Raws')
  assert.equal(params.get('author_name'),'Beatrice-Raws')
  const content=params.get('content')??''
  assert.ok(content.includes('中文简介') && !content.includes('简介原文') && !content.includes('日本語の原文'))
  assert.ok(content.includes('https://nyaa.si/download/2176439.torrent'))
  assert.ok(!content.includes('角色与声优') && !content.includes('制作人员'))
 }finally{globalThis.fetch=old}
})

test('pushPending summarizes Bangumi blurb with Tavily context + Qwen 3.8 27B and caches 2-line aiSummary',async()=>{
 const {db,sqlite}=database();const old=globalThis.fetch;let sentBody:any=null;let aiCalls=0;let aiModel='';let aiInput:any=null;let tavilyCalls=0
 sqlite.exec("INSERT INTO feeds(id,url,title,created_at) VALUES('f','https://example.com','Beatrice-Raws',1)")
 sqlite.prepare('INSERT INTO items(id,feed_id,guid,title,blurb,fetched_at,subject_id,bgm_json) VALUES(?,?,?,?,?,?,?,?)').run('i','f','g','Anime','很长的Bangumi简介\n\n[简介原文]\n日本語の原文',1,7,JSON.stringify({...detail,id:7,tags:['日常','校园'],meta:{...detail.meta,studio:'京都动画'}}))
 const ai={run:async(model:string,input:any)=>{aiCalls++;aiModel=model;aiInput=input;return {choices:[{message:{content:'<think>内部思考</think>这是一句精炼的中文动画看点总结。\n💬 京阿尼出手就是稳，萌系日常直接拉满。'}}]}}} as unknown as Ai
 const env={DB:db,AI:ai,TAVILY_API_KEY:'tvly-test',PUSH_ENABLED:'true',TG_TOKEN:'test',PUSH_CHAT_ID:'test'}
 try{
  globalThis.fetch=async(url,init)=>{
   if(String(url).includes('api.tavily.com')){tavilyCalls++;return Response.json({results:[{title:'评价',content:'作画精致、角色非常可爱的日常佳作。'}]})}
   sentBody=JSON.parse(String(init?.body??'{}'));return Response.json({ok:true,result:{message_id:99}})
  }
  assert.equal((await pushPending(env,1)).sent,1)
  assert.equal(tavilyCalls,1);assert.equal(aiCalls,1)
  assert.equal(aiModel,'@cf/qwen/qwen3.8-27b')
  assert.equal(aiInput.reasoning_effort,'medium')
  assert.ok(!aiInput.messages[1].content.includes('简介原文'))
  assert.ok(aiInput.messages[1].content.includes('京都动画'))
  assert.ok(aiInput.messages[1].content.includes('作画精致'))
  assert.ok(sentBody.text.includes('这是一句精炼的中文动画看点总结。\n💬 京阿尼出手就是稳，萌系日常直接拉满。'))
  assert.ok(!sentBody.text.includes('内部思考'))
  const cached=JSON.parse(String(sqlite.prepare('SELECT detail_json FROM subjects WHERE id=7').get()!.detail_json))
  assert.equal(cached.aiSummary,'这是一句精炼的中文动画看点总结。\n💬 京阿尼出手就是稳，萌系日常直接拉满。')
 }finally{globalThis.fetch=old;sqlite.close()}
})

test('an enrichment failure before sending remains safe to retry',async()=>{
 const {env,sqlite}=setup();const old=globalThis.fetch;let calls=0
 sqlite.exec('UPDATE items SET subject_id=NULL')
 const prepare=env.DB.prepare.bind(env.DB)
 env.DB.prepare=((sql:string)=>{if(sql.includes('SELECT result_json FROM subject_matches'))throw new Error('temporary metadata storage failure');return prepare(sql)}) as typeof env.DB.prepare
 try{globalThis.fetch=async()=>{calls++;throw new Error('unexpected send')};await pushPending(env,1)
 assert.equal(calls,0);const row=sqlite.prepare('SELECT push_status,push_next_at,pushed_at FROM items').get()!
 assert.equal(row.push_status,'retry');assert.ok(Number(row.push_next_at)>Date.now());assert.equal(row.pushed_at,null)
 }finally{globalThis.fetch=old;sqlite.close()}
})
