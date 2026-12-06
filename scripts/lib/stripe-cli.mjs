import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import Stripe from 'stripe'
const execute=promisify(execFile)

// Keep interactive CLI authorization inside the official Stripe CLI. The Worker uses its own key.
export function cliStripe(mode) {
  const httpClient=Stripe.createFetchHttpClient(async(raw,init={})=>{
    const u=new URL(raw)
    const method=(init.method||'GET').toLowerCase()
    if(u.origin!=='https://api.stripe.com'||!['get','post','delete'].includes(method)||!u.pathname.startsWith('/v1/')) throw new Error('Unsupported Stripe CLI request.')
    const headers=new Headers(init.headers)
    const args=[method,u.pathname,'--stripe-version',Stripe.API_VERSION]
    if(mode==='live')args.push('--live')
    if(method!=='get')args.push('--confirm')
    for(const params of [u.searchParams,new URLSearchParams(init.body?.toString()||'')])for(const [k,v] of params)args.push('-d',k+'='+v)
    if(headers.get('idempotency-key'))args.push('-i',headers.get('idempotency-key'))
    try {
      const {stdout}=await execute('stripe',args,{maxBuffer:8_000_000,timeout:30000})
      const data=JSON.parse(stdout)
      return Response.json(data,{status:data.error?400:200})
    } catch(err) {
      let data
      try {data=JSON.parse(err.stdout)} catch { /* The CLI may require fresh account authorization. */ }
      const sandboxOnly=mode==='live' && /you're in a sandbox/i.test(String(err.stdout)+' '+String(err.stderr))
      return Response.json({error:{type:'cli_error',code:sandboxOnly?'sandbox_cli_session':data?.error?.code||'cli_request_failed',message:'Stripe CLI request failed.'}},{status:400})
    }
  })
  return new Stripe(null,{authenticator:async()=>{},httpClient,maxNetworkRetries:0})
}
