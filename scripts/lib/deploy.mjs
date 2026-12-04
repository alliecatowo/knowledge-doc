import {spawnSync} from 'node:child_process'
import {readFileSync, mkdirSync, writeFileSync, renameSync} from 'node:fs'
import {resolve} from 'node:path'

export function deployment(env) {
  if (!['stage','prod'].includes(env)) throw new Error('Select --env stage or --env prod.')
  const file = resolve('wrangler.'+env+'.json')
  return {env, file, config:JSON.parse(readFileSync(file,'utf8'))}
}
export function cf(args, {input,quiet=false}={}) {
  const proc = spawnSync('pnpm',['exec','wrangler',...args],{encoding:'utf8',input,stdio:['pipe','pipe','pipe']})
  if (proc.status !== 0) throw new Error('Wrangler failed for '+args.slice(0,2).join(' ')+'. Check account access and resource configuration.')
  if (!quiet) process.stdout.write(proc.stdout)
  return proc.stdout
}
export function bindSecrets(file, secrets) {
  cf(['secret','bulk','--config',file],{input:JSON.stringify(secrets),quiet:true})
}
export function localState(name, content) {
  const dir = resolve('.local')
  mkdirSync(dir,{recursive:true,mode:0o700})
  const file = resolve(dir,name)
  if (!file.startsWith(dir+'/')) throw new Error('Invalid state file.')
  const tmp = file+'.'+crypto.randomUUID()+'.tmp'
  writeFileSync(tmp,JSON.stringify(content,null,2)+'\n',{mode:0o600,flag:'wx'})
  renameSync(tmp,file)
  return file
}
