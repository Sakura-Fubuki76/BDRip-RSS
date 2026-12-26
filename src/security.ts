export async function authorized(header: string | undefined, token: string | undefined): Promise<boolean> {
  if(!token)return false
  const given=header?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim()??''
  const encoder=new TextEncoder()
  const key=await crypto.subtle.importKey('raw',encoder.encode(token),{name:'HMAC',hash:'SHA-256'},false,['sign','verify'])
  const data=encoder.encode('rss-worker-admin')
  const signature=await crypto.subtle.sign('HMAC',key,data)
  const candidate=await crypto.subtle.importKey('raw',encoder.encode(given||'invalid'),{name:'HMAC',hash:'SHA-256'},false,['verify'])
  return crypto.subtle.verify('HMAC',candidate,signature,data)
}
export function redactedUrl(raw:string):string{
  try{const u=new URL(raw);u.username='';u.password='';u.search='';u.hash='';return u.toString()}catch{return ''}
}
