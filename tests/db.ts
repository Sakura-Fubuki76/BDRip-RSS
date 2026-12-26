import { DatabaseSync } from 'node:sqlite'
import { readdirSync, readFileSync } from 'node:fs'
export function database() {
  const sqlite=new DatabaseSync(':memory:')
  for(const f of readdirSync('migrations').filter(f=>f.endsWith('.sql')).sort()) sqlite.exec(readFileSync('migrations/'+f,'utf8'))
  const db={prepare(sql:string) {
    let args:any[]=[]
    return {bind(...values:any[]){args=values;return this},async first(){return sqlite.prepare(sql).get(...args)??null},async all(){return {results:sqlite.prepare(sql).all(...args)}},async run(){const r=sqlite.prepare(sql).run(...args);return {meta:{changes:Number(r.changes)}}}}
  },async batch(statements:any[]) {sqlite.exec('BEGIN');try{const r=[];for(const s of statements)r.push(await s.run());sqlite.exec('COMMIT');return r}catch(e){sqlite.exec('ROLLBACK');throw e}}}
  return {sqlite,db:db as unknown as D1Database}
}
