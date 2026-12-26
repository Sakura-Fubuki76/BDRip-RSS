import {test} from 'node:test'
import assert from 'node:assert/strict'
import {matchSubject} from '../src/subject'
import {pickTorrent} from '../src/nyaa'
import {ensureDetail} from '../src/bangumi'
import {queryTerms} from '../src/title'
import {database} from './db'
test('queryTerms cleans ReinForce, Beatrice-Raws, ANK-Raws, Snow-Raws, and VCB-Studio titles',()=>{
 assert.deepEqual(queryTerms('[ReinForce] Seitokai ni mo Ana wa Aru! Vol 1 (BDRip 1920x1080 x264 FLAC)'),['Seitokai ni mo Ana wa Aru!'])
 assert.deepEqual(queryTerms('[ReinForce] Otonari no Tenshi-sama (BDRip 1920x1080 x264 FLAC) batch'),['Otonari no Tenshi-sama'])
 assert.deepEqual(queryTerms('[Beatrice-Raws] Kimi no Iro (The Colors Within) [DCPrip 1998x1080 HEVC TrueHD].mkv'),['Kimi no Iro','The Colors Within'])
 assert.deepEqual(queryTerms('[Beatrice-Raws] Tensei Shitara Slime Datta Ken - Soukai no Namida Hen [BDRip 1920x1080 HEVC TrueHD FLAC] | That Time I Got Reincarnated as a Slime'),['Tensei Shitara Slime Datta Ken - Soukai no Namida Hen','That Time I Got Reincarnated as a Slime'])
 assert.deepEqual(queryTerms('[AI-Raws&ANK-Raws] Girls Band Cry Movie Compilation 劇場版総集編 ガールズバンドクライ BDRip 1080p MKV'),['劇場版総集編 ガールズバンドクライ','Girls Band Cry Movie Compilation'])
 assert.deepEqual(queryTerms('[Snow-Raws] 潮与虎/Ushio to Tora/うしおととら (BD 1920x1080 HEVC-YUV420P10 FLACx2)'),['潮与虎','Ushio to Tora','うしおととら'])
 assert.deepEqual(queryTerms('[VCB-Studio] Fate/stay night [Unlimited Blade Works] 10-bit 1080p HEVC BDRip [Fin]'),['Fate/stay night Unlimited Blade Works'])
})
test('explicit seasons never silently fall back to the first season',async()=>{
 const old=globalThis.fetch
 try{globalThis.fetch=async()=>Response.json({data:[{id:1,name_cn:'示例动画'}]});assert.equal(await matchSubject('示例动画 [S2 Fin]'),null)}finally{globalThis.fetch=old}
 assert.equal(pickTorrent([{id:1,name:'Anime Season 1 BDRip [Fin]',url:'https://example.com',page:'https://example.com'}],['Anime Season 2']),null)
})
test('shared subject metadata is fetched with a single subject request and cached across items',async()=>{
 const {db,sqlite}=database();const old=globalThis.fetch;let calls=0
 try{globalThis.fetch=async url=>{calls++;assert.ok(String(url).endsWith('/v0/subjects/1'));return Response.json({id:1,name:'Anime',tags:[{name:'科幻',count:10}]})}
 const first=await ensureDetail({DB:db},{id:'first',subject_id:1,bgm_json:null});assert.equal(first?.complete,true);assert.deepEqual(first?.tags,['科幻'])
 await ensureDetail({DB:db},{id:'another',subject_id:1,bgm_json:null});assert.equal(calls,1)
 sqlite.exec('UPDATE subjects SET expires_at=0');await ensureDetail({DB:db},{id:'another',subject_id:1,bgm_json:null});assert.equal(calls,2)
 }finally{globalThis.fetch=old;sqlite.close()}
})
