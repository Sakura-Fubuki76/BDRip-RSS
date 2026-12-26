import {test} from 'node:test'
import assert from 'node:assert/strict'
import {renderAtom} from '../src/atom'
test('Atom uses stable timestamps and absolute entry identities',()=>{
 const feed={id:'f',title:'Feed',site_url:'https://example.com'}
 const entries=[{id:'i',title:'Title',link:null,published_at:null,summary:'Text',fetched_at:1000,updated_at:2000}]
 const xml=renderAtom(feed,entries,'https://example.workers.dev')
 assert.ok(xml.includes('<id>https://example.workers.dev/item/i</id>'));assert.ok(xml.includes('<author>'))
 assert.ok(xml.includes('1970-01-01T00:00:01.000Z'));assert.equal(xml,renderAtom(feed,entries,'https://example.workers.dev'))
})
