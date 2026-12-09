// A diagnostic may use the existing production providers, never broaden the
// user's per-case authority. This guard sees the actual wire request (also
// on a manual redirect), downstream of the issued-original URL allowlist.
import { createHash } from 'node:crypto';
const sha=value=>createHash('sha256').update(value).digest('hex');
const imageURL='https://open.bigmodel.cn/api/paas/v4/images/generations';
const reviewURL='https://open.bigmodel.cn/api/paas/v4/chat/completions';
const hold=()=>Object.assign(new Error('Single authorized image pair exhausted or unbound.'),{code:'CAMPAIGN_PAIR_HOLD',retryable:false});
export function limitShotPairTransport(specs,send,{deadline,now=Date.now}={}) {
  if(specs?.length!==3||specs.some((s,i)=>s.slot!==i||typeof s.prompt!=='string'||!s.prompt.trim())||
    new Set(specs.map(s=>s.prompt)).size!==3||typeof send!=='function'||typeof deadline!=='function')throw hold();
  const byPrompt=new Map(specs.slice(0,2).map(s=>[sha(s.prompt),s.slot]));
  const sent=new Set();let reviews=0,gets=0;
  const snapshot=()=>({newSlots:[...sent].sort(),reviewPosts:reviews,originalTransfers:gets});
  return {snapshot,async fetch(input,options={}) {
    const url=typeof input==='string'?input:input instanceof URL?input.href:input?.url;
    const ms=deadline()-now();if(!Number.isSafeInteger(ms)||ms<=0||ms>420000)throw hold();
    const method=String(options.method||'GET').toUpperCase();
    if(method==='GET'){
      if(!String(url).startsWith('https://')||gets>=4)throw hold();gets++;
    }else{
      if(method!=='POST')throw hold();
      let b;try{b=JSON.parse(options.body);}catch{throw hold();}
      if(url===imageURL && b?.model==='cogview-3-flash' && b.size==='1024x1024' && b.quality==='standard'
        && typeof b.prompt==='string' && (b.n===undefined||b.n===1)){
        const slot=byPrompt.get(sha(b.prompt));if(slot===undefined||sent.has(slot))throw hold();
        sent.add(slot); // Reserve before I/O: a timeout is NOT permission to resend.
      }else if(url===reviewURL && b?.model==='glm-4.1v-thinking-flash' && reviews<4)reviews++;
      else throw hold();
    }
    const timeout=AbortSignal.timeout(ms);
    return send(input,{...options,signal:options.signal?AbortSignal.any([timeout,options.signal]):timeout});
  }};
}
