import {spawn,spawnSync} from 'node:child_process'
const env={...process.env}
function setup(args) {
  const result=spawnSync('pnpm',args,{stdio:'inherit',env})
  if(result.status!==0) process.exit(result.status||1)
}
setup(['--filter','@docmaint/web','build'])
setup(['exec','wrangler','d1','migrations','apply','DB','--local','-c','wrangler.stage.json'])
const children=[
  spawn('pnpm',['exec','wrangler','dev','--local','--ip','127.0.0.1','--port','8787','-c','wrangler.stage.json','--var','APP_ORIGIN:http://127.0.0.1:5173'],{stdio:'inherit',env}),
  spawn('pnpm',['--filter','@docmaint/web','dev','--port','5173','--strictPort'],{stdio:'inherit',env})
]
let stopping=false
function stop(status=0) {if(stopping)return;stopping=true;for(const p of children)p.kill('SIGTERM');process.exitCode=status}
for(const p of children)p.on('exit',status=>stop(status||0))
process.on('SIGINT',()=>stop());process.on('SIGTERM',()=>stop())
