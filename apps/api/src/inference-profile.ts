import { invalid, unavailable } from './types'
export interface InferenceBindings {
  BYOK_ENABLED?: string
  BYOK_PROFILE?: string
  BYOK_RATE_CARD?: string
  BYOK_DISCLOSURE_DIGEST?: string
  BYOK_KEYRING?: string
  NATIVE_BYOK_ENABLED?: string
}
import { profile, rateCard, disclosureHash } from '@doc-maintain/engine/advisory'
export { model, profile, rateCard, disclosure, categories, maxInput, maxOutput, costFor, maxCost, disclosureHash } from '@doc-maintain/engine/advisory'
type Ring={active:string;keys:Record<string,string>}
function ring(env:InferenceBindings):Ring {
  try {
    const value=JSON.parse(env.BYOK_KEYRING || '')
    if(typeof value.active!=='string'||!/^[a-zA-Z0-9_-]{1,32}$/.test(value.active)||typeof value.keys?.[value.active]!=='string'||atob(value.keys[value.active]).length!==32)throw Error()
    return value
  } catch {throw unavailable('The provider encryption keyring is unavailable.')}
}
export function nativeConfigured(env:InferenceBindings) {
  if (env.NATIVE_BYOK_ENABLED!=='true') return false
  try { ring(env); return true } catch { return false }
}
export async function configured(env:InferenceBindings) {
  if(env.BYOK_ENABLED!=='true'||env.BYOK_PROFILE!==profile||env.BYOK_RATE_CARD!==rateCard||env.BYOK_DISCLOSURE_DIGEST!==await disclosureHash())return false
  try{ring(env);return true}catch{return false}
}
export async function requireEnabled(env:InferenceBindings){if(!await configured(env))throw unavailable('OpenAI advisory review has not been enabled with a reviewed profile, disclosure and rate card.')}
const enc = new TextEncoder()
const pack=(bytes:ArrayBuffer|Uint8Array)=>btoa(String.fromCharCode(...new Uint8Array(bytes as ArrayBuffer)))
const unpack=(str:string)=>Uint8Array.from(atob(str),ch=>ch.charCodeAt(0))
const importKey=(bytes:Uint8Array<ArrayBuffer>,operations:('encrypt'|'decrypt')[])=>crypto.subtle.importKey('raw',bytes,{name:'AES-GCM'},false,operations)
export async function seal(env:InferenceBindings,workspace:string,id:string,secret:string,provider='openai') {
  if(typeof secret!=='string' || (provider==='openai' ? !/^sk-[A-Za-z0-9_-]{16,508}$/.test(secret) : !/^[A-Za-z0-9._-]{20,512}$/.test(secret))) throw invalid('Supply a valid project API key.')
  const r=ring(env),kid=r.active,aad=enc.encode(JSON.stringify([workspace,provider,id,kid]))
  const iv=crypto.getRandomValues(new Uint8Array(12)),wrapIv=crypto.getRandomValues(new Uint8Array(12)),raw=crypto.getRandomValues(new Uint8Array(32))
  const [kek,dek]=await Promise.all([importKey(unpack(r.keys[kid]),['encrypt']),importKey(raw,['encrypt'])])
  const [wrapped,ciphertext]=await Promise.all([crypto.subtle.encrypt({name:'AES-GCM',iv:wrapIv,additionalData:aad},kek,raw),crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},dek,enc.encode(secret))])
  raw.fill(0)
  return JSON.stringify({kid,iv:pack(iv),wrapIv:pack(wrapIv),wrapped:pack(wrapped),ciphertext:pack(ciphertext)})
}
export async function unseal(env:InferenceBindings,workspace:string,id:string,envelope:string,provider='openai') {
  try{
    const v=JSON.parse(envelope),r=ring(env),aad=enc.encode(JSON.stringify([workspace,provider,id,v.kid]))
    const kek=await importKey(unpack(r.keys[v.kid]),['decrypt'])
    const raw=await crypto.subtle.decrypt({name:'AES-GCM',iv:unpack(v.wrapIv),additionalData:aad},kek,unpack(v.wrapped))
    const dek=await importKey(new Uint8Array(raw),['decrypt']);new Uint8Array(raw).fill(0)
    const text=await crypto.subtle.decrypt({name:'AES-GCM',iv:unpack(v.iv),additionalData:aad},dek,unpack(v.ciphertext))
    return new TextDecoder().decode(text)
  }catch{throw unavailable('The selected credential cannot be decrypted. Rotate it or restore the matching wrapping key.')}
}
