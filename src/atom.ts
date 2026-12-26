interface AtomFeed {
  id: string
  title: string | null
  site_url: string | null
}

interface AtomItem {
  id: string
  title: string
  link: string | null
  published_at: number | null
  summary: string | null
  fetched_at?: number
  updated_at?: number | null
}

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

export function renderAtom(feed: AtomFeed, items: AtomItem[], origin: string): string {
  const updated = new Date(Math.max(0,...items.map(i=>i.updated_at??i.fetched_at??i.published_at??0))).toISOString()
  const entries = items.map(item => {
    const published = new Date(item.published_at ?? item.fetched_at ?? 0).toISOString()
    const changed=new Date(item.updated_at??item.fetched_at??item.published_at??0).toISOString()
    return [
      '  <entry>',
      `    <id>${esc(origin)}/item/${esc(item.id)}</id>`,
      `    <title>${esc(item.title)}</title>`,
      item.link ? `    <link rel="alternate" href="${esc(item.link)}"/>` : '',
      `    <updated>${changed}</updated>`,
      `    <published>${published}</published>`,
      item.summary ? `    <summary>${esc(item.summary)}</summary>` : '',
      '  </entry>',
    ].filter(Boolean).join('\n')
  }).join('\n')

  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    `  <id>${esc(origin)}/feed/${esc(feed.id)}.xml</id>`,
    `  <title>${esc(feed.title ?? 'RSS')}</title>`,
    `  <author><name>${esc(feed.title??'RSS')}</name></author>`,
    `  <link rel="self" href="${esc(origin)}/feed/${esc(feed.id)}.xml"/>`,
    feed.site_url ? `  <link rel="alternate" href="${esc(feed.site_url)}"/>` : '',
    `  <updated>${updated}</updated>`,
    entries,
    '</feed>',
  ].filter(Boolean).join('\n')
}
