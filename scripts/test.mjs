import { build } from 'esbuild';
import { mkdir, readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
await mkdir('tmp/tests', {recursive:true});
const tests=(await readdir('tests')).filter(f=>f.endsWith('.test.ts'));
await build({entryPoints:tests.map(f=>'tests/'+f),bundle:true,platform:'node',format:'esm',outdir:'tmp/tests',outExtension:{'.js':'.mjs'},external:['node:*']});
const result=spawnSync(process.execPath,['--test',...tests.map(f=>'tmp/tests/'+f.replace('.ts','.mjs'))],{stdio:'inherit'});
process.exitCode=result.status ?? 1;
