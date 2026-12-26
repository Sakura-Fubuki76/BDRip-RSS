import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseFeed, parseNyaaHtml, parseNyaaJinaRss, fetchFeed } from '../src/feed'
import { publicUrl, readBytes, boundedFetch } from '../src/http'

test('Atom selects alternate links and resolves xml:base', () => {
  const feed=parseFeed('<feed xml:base="https://example.com/blog/"><title>X</title><link rel="self" href="feed.xml"/><link rel="alternate" href="./"/><entry><id>urn:1</id><title>A</title><link rel="self" href="1.xml"/><link rel="alternate" href="1"/></entry></feed>')
  assert.equal(feed.items[0].link,'https://example.com/blog/1')
  assert.equal(feed.siteUrl,'https://example.com/blog/')
})
test('RDF sibling items are retained and DTDs rejected',()=>{
  assert.equal(parseFeed('<rdf:RDF><channel><title>X</title></channel><item><title>A</title><link>https://example.com/1</link></item></rdf:RDF>').items.length,1)
  assert.throws(()=>parseFeed('<!DOCTYPE rss><rss/>'),/DTD/)
})
test('entities and XHTML contents survive without treating opaque GUIDs as links',()=>{
 const feed=parseFeed('<feed><entry><id>urn:entry:1</id><title>A &amp; B</title><link href="https://example.com/?a=1&amp;b=2"/><content type="xhtml"><div><p>Hello</p><p>world</p></div></content></entry></feed>')
 assert.equal(feed.items[0].title,'A & B');assert.equal(feed.items[0].link,'https://example.com/?a=1&b=2');assert.equal(feed.items[0].summary,'Hello world')
 assert.equal(parseFeed('<rss><channel><item><guid isPermaLink="false">opaque-id</guid></item></channel></rss>','https://example.com/feed').items[0].link,'')
})
test('requests reject private targets and oversized streamed bodies',async()=>{
  for(const value of ['http://127.1/','http://10.0.0.1/','http://[::1]/','http://user:pass@example.com/','file:///tmp/x']) assert.throws(()=>publicUrl(value))
  await assert.rejects(readBytes(new Response(new Uint8Array(11)),10),/size limit/)
})
test('redirect targets are checked, feed 200 clears stale validators', async()=>{
  const original=globalThis.fetch
  try {
    globalThis.fetch=async()=>new Response(null,{status:302,headers:{location:'http://127.0.0.1/'}})
    await assert.rejects(boundedFetch('https://example.com'),/public/)
    globalThis.fetch=async()=>new Response('<rss><channel><title>X</title></channel></rss>')
    assert.equal((await fetchFeed('https://example.com','old')).etag,null)
  } finally {globalThis.fetch=original}
})
test('nyaa.si RSS derives torrent metadata from guid/infoHash and clean feed titles',()=>{
  const xml=`<rss xmlns:nyaa="https://nyaa.si/xmlns/nyaa"><channel><title>Nyaa - Home - Torrent File RSS</title><link>https://nyaa.si/</link>
    <item><title>[Beatrice-Raws] Kimi no Iro (The Colors Within) [DCPrip 1998x1080 HEVC TrueHD].mkv</title>
      <link>https://nyaa.si/download/2158405.torrent</link>
      <guid isPermaLink="true">https://nyaa.si/view/2158405</guid>
      <pubDate>Tue, 08 Sep 2026 18:37:22 -0000</pubDate>
      <nyaa:infoHash>cb8f07e25947e79f4d57b168068fa44d0355d1b2</nyaa:infoHash></item></channel></rss>`
  const feed=parseFeed(xml,'https://nyaa.si/?page=rss&u=DJATOM')
  assert.equal(feed.title,'Beatrice-Raws')
  assert.equal(feed.items[0].link,'https://nyaa.si/view/2158405')
  assert.deepEqual(feed.items[0].torrent,{
    id:2158405,
    name:'[Beatrice-Raws] Kimi no Iro (The Colors Within) [DCPrip 1998x1080 HEVC TrueHD].mkv',
    url:'https://nyaa.si/download/2158405.torrent',
    magnet:'magnet:?xt=urn:btih:cb8f07e25947e79f4d57b168068fa44d0355d1b2',
  })
  assert.equal(parseFeed(xml,'https://nyaa.si/?page=rss&u=ReinForce').title,'ReinForce')
  assert.equal(parseFeed(xml.replace('Nyaa - Home','Nyaa - &#34;ANK-Raws&#34;'),'https://nyaa.si/?page=rss&c=1_0&q=ANK-Raws').title,'ANK-Raws')
})
test('nyaa.si 429 falls back to translate.goog HTML and skips comment links',async()=>{
  const html=`<table><tbody><tr class="success"><td><a href="https://nyaa-si.translate.goog/view/2176439#comments" class="comments" title="2 comments">2</a><a href="https://nyaa-si.translate.goog/view/2176439?_x_tr_sl=auto" title="[Beatrice-Raws] Uma Musume [DCPrip]">[Beatrice-Raws] Uma Musume [DCPrip]</a></td><td><a href="magnet:?xt=urn:btih:4c3d302300000000000000000000000000000000">m</a></td><td data-timestamp="1792486721">date</td></tr></tbody></table>`
  const parsed=parseNyaaHtml(html,'https://nyaa.si/?page=rss&u=DJATOM')
  assert.equal(parsed.title,'Beatrice-Raws')
  assert.equal(parsed.items.length,1)
  assert.equal(parsed.items[0].guid,'https://nyaa.si/view/2176439')
  assert.equal(parsed.items[0].title,'[Beatrice-Raws] Uma Musume [DCPrip]')
  assert.equal(parsed.items[0].publishedAt,1792486721000)
  assert.equal(parsed.items[0].torrent?.magnet,'magnet:?xt=urn:btih:4c3d302300000000000000000000000000000000')
  const original=globalThis.fetch
  try{
    globalThis.fetch=async url=>String(url).includes('translate.goog')?new Response(html,{status:200}):new Response('rate limited',{status:429})
    const res=await fetchFeed('https://nyaa.si/?page=rss&u=DJATOM')
    assert.equal(res.feed?.items[0].title,'[Beatrice-Raws] Uma Musume [DCPrip]')
    const jinaMd=`### [[ReinForce] Kizoku Tensei (BDRip 1920x1080 x264 FLAC)](https://nyaa.si/download/2200621.torrent)\n\n[#2200621 | [ReinForce] Kizoku Tensei (BDRip 1920x1080 x264 FLAC)](https://nyaa.si/view/2200621) | 14.5 GiB | Anime - Raw | CCB253952CEFAB5C06F2C20041E0FE41A4C9BD28\n\n[https://nyaa.si/download/2200621.torrent](https://nyaa.si/download/2200621.torrent)\nThu, 24 Dec 2026 08:56:37 -0000\n`
    const parsedJina=parseNyaaJinaRss(jinaMd,'https://nyaa.si/?page=rss&u=ReinForce')
    assert.equal(parsedJina.items[0].guid,'https://nyaa.si/view/2200621')
    assert.equal(parsedJina.items[0].torrent?.magnet,'magnet:?xt=urn:btih:ccb253952cefab5c06f2c20041e0fe41a4c9bd28')
    globalThis.fetch=async url=>String(url).includes('r.jina.ai')?new Response(jinaMd,{status:200}):new Response('rate limited',{status:429})
    const resJina=await fetchFeed('https://nyaa.si/?page=rss&u=ReinForce')
    assert.equal(resJina.feed?.items[0].torrent?.id,2200621)
  }finally{globalThis.fetch=original}
})
