import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {cliStripe} from './lib/stripe-cli.mjs'
import {localState} from './lib/deploy.mjs'

// This script deliberately supports only an isolated sandbox and official test payment methods.
const money=async()=>{
  const stripe=cliStripe('test'), catalog=JSON.parse(readFileSync('.local/stripe-stage-catalog.json','utf8'))
  const account=await stripe.accounts.retrieve(null)
  if(catalog.mode!=='test'||catalog.account!==account.id||(await stripe.balance.retrieve()).livemode) throw new Error('Sandbox identity differs from the staging catalog.')
  const run=randomUUID(), parent='acceptance-'+run
  const id=step=>({idempotencyKey:parent+':'+step})
  const metadata={purpose:'synthetic_billing_rehearsal',rehearsal:run}
  const customer=await stripe.customers.create({name:'Synthetic subscription rehearsal',metadata},id('customer'))
  let sub
  try {
    const pm=await stripe.paymentMethods.attach('pm_card_visa',{customer:customer.id},id('attach'))
    await stripe.customers.update(customer.id,{invoice_settings:{default_payment_method:pm.id}},id('default'))
    sub=await stripe.subscriptions.create({customer:customer.id,items:[{price:catalog.prices.plus}],metadata,
      payment_behavior:'error_if_incomplete',expand:['latest_invoice']},id('subscribe'))
    const invoice=sub.latest_invoice
    if(sub.status!=='active'||!invoice||typeof invoice==='string'||invoice.status!=='paid'||invoice.amount_paid!==500||invoice.livemode) throw new Error('Sandbox initial subscription did not produce a paid USD 5 invoice.')
    const portal=await stripe.billingPortal.sessions.create({customer:customer.id,configuration:catalog.portal,return_url:'https://knowledge-doc-staging.alliecatowo.workers.dev/workspace'})
    if(!portal.url.startsWith('https://billing.stripe.com/'))throw new Error('Sandbox portal failed.')
    const upgraded=await stripe.subscriptions.update(sub.id,{items:[{id:sub.items.data[0].id,price:catalog.prices.pro}],
      proration_behavior:'always_invoice',payment_behavior:'error_if_incomplete'},id('upgrade'))
    if(upgraded.items.data[0].price.id!==catalog.prices.pro)throw new Error('Sandbox upgrade failed.')
    const downgraded=await stripe.subscriptions.update(sub.id,{items:[{id:sub.items.data[0].id,price:catalog.prices.plus}],proration_behavior:'none'},id('downgrade'))
    if(downgraded.items.data[0].price.id!==catalog.prices.plus)throw new Error('Sandbox downgrade failed.')
    const canceled=await stripe.subscriptions.update(sub.id,{cancel_at_period_end:true},id('cancel-renewal'))
    if(!canceled.cancel_at_period_end)throw new Error('Sandbox renewal cancellation failed.')
    const paid=await stripe.invoicePayments.list({invoice:invoice.id,status:'paid',limit:1})
    const intent=paid.data[0]?.payment?.payment_intent
    if(!intent || typeof intent!=='string')throw new Error('Missing sandbox payment intent.')
    const refund=await stripe.refunds.create({payment_intent:intent,metadata},id('refund'))
    if(refund.status!=='succeeded'||refund.amount!==500)throw new Error('Test refund failed.')
    const receipt={mode:'test',time:new Date().toISOString(),account:account.id,customer:customer.id,subscription:sub.id,
      invoice:invoice.id,invoice_status:invoice.status,amount_paid_cents:invoice.amount_paid,currency:invoice.currency,
      portal:true,upgraded:true,downgraded:true,cancel_at_period_end:canceled.cancel_at_period_end,refund:refund.id,
      method:'Stripe Billing API with pm_card_visa'}
    localState('sandbox-rehearsal-'+run+'.json',receipt)
    console.log(JSON.stringify(receipt,null,2))
  } finally {
    if(sub && sub.status!=='canceled')await stripe.subscriptions.cancel(sub.id,{invoice_now:false,prorate:false})
  }
}
try{await money()}catch(e){console.error(e.type?'Sandbox operation failed: '+(e.code||e.type):e.message);process.exitCode=1}
