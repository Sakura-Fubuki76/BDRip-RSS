import type {Env} from './types'
export async function runJob<T>(env:Env,kind:string,work:()=>Promise<T>):Promise<T|{skipped:string}>{
 const token=crypto.randomUUID(),started=Date.now()
 const lock=await env.DB.prepare('INSERT INTO job_locks(name,token,expires_at) VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET token=excluded.token,expires_at=excluded.expires_at WHERE job_locks.expires_at<? RETURNING token')
   .bind(kind,token,started+15*60000,started).first()
 if(!lock)return {skipped:'already running'}
 await env.DB.prepare('INSERT INTO job_runs(id,kind,started_at) VALUES(?,?,?)').bind(token,kind,started).run()
 try{
   const result=await work()
   const json=JSON.stringify(result)
   await env.DB.prepare('UPDATE job_runs SET finished_at=?,result=? WHERE id=?').bind(Date.now(),json.slice(0,6000),token).run()
   console.log(JSON.stringify({event:'job_completed',kind,durationMs:Date.now()-started,result}))
   return result
 }catch(error){
   const name=error instanceof Error?error.name:'Error'
   await env.DB.prepare('UPDATE job_runs SET finished_at=?,error=? WHERE id=?').bind(Date.now(),name,token).run()
   console.error(JSON.stringify({event:'job_failed',kind,type:name,durationMs:Date.now()-started}))
   throw error
 }finally{
   await env.DB.batch([
    env.DB.prepare('DELETE FROM job_locks WHERE name=? AND token=?').bind(kind,token),
    env.DB.prepare('DELETE FROM job_runs WHERE started_at<?').bind(Date.now()-30*86400000),
   ])
 }
}
