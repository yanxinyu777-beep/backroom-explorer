// Shot selection only, from clauses already projected into the current
// visible world. The independent reviewer still receives the full passage.
const WILDLIFE=[
  ['鲸鱼','鲸鱼|鲸类|蓝鲸|座头鲸|抹香鲸|露脊鲸|虎鲸|巨鲸'],['海豚','海豚'],['海龟','海龟'],['海豹','海豹'],
];
export function swimmingLandmark(text) {
  for(const clause of String(text??'').split(/[，,；。！？]/u)) {
    if(/没有|未见|不曾|好像|仿佛|疑似|也许|可能|如果|假如|想起|记得|以为|据说|提到|声音|模型|雕像|壁画|照片|影像/u.test(clause))continue;
    for(const [name,aliases] of WILDLIFE) {
      if(new RegExp('(?:'+aliases+')(?:正|在|缓缓|正缓缓|慢慢|慢慢地|已经|刚刚|忽然|突然|轻轻|逐渐|从水中|从海中){0,3}(?:浮出水面|浮出海面|露出水面|跃出水面|跃出海面|游过|游动)','u').test(clause))return name;
    }
  }
  return '';
}
export function seesSwimmingLandmark(observed,name) {
  const entry=WILDLIFE.find(([n])=>n===name); if(!entry)return false;
  return String(observed??'').split(/[，,；。！？、]|而是/u).some(part=>{
    const m=part.match(new RegExp(entry[1],'u'));if(!m)return false;
    return !/(?:没有|未见|不见|无法确认|不是|并非|疑似|类似|像是|可能是|形似|像)[^，；。]{0,8}$/u.test(part.slice(0,m.index))
      && !/^(?:状|形(?:状)?的?|造型|雕塑|雕像|模型|图案|标志|剪影图|未出现|不可见|并未出现)/u.test(part.slice(m.index+m[0].length));
  });
}
export function establishingWaterFrame(currentEvidence, support) {
  const groups=String(currentEvidence || '').split('；').map(s=>s.split(/[，,]/u).map(x=>x.trim()).filter(Boolean));
  const out=[];
  const admit=s=>{ if(s && s.length<=94 && !out.includes(s) && out.join('；').length+s.length<215) out.push(s); };
  const reject=/鞋底|脚边|衣袖|手掌|指缝|脚背|指尖|掌心|一手|咸味|还是没|哪里有什么|我(?:试|想|把)|声音|鸣唱/u;
  const overview=/^(?:面前|眼前|脚下|通向|远处|对岸|岸上|桥外|两侧|四周|周围|天边|天色|云层|天空)|(?:道路|水面|海面|湖面|河面).{0,12}(?:延伸|环绕|平静|平展)/u;
  const landmark=/(?:一(?:[头座栋棵株艘]|条巨)|巨[\p{Script=Han}]{1,3}(?:浮|游|停)|砖塔|棕榈)/u;
  const attributes=/^(?:(?:通体|浑身|全身|呈现|泛着|反射)|(?:[浅深暗淡灰]?[蓝绿红黄青紫白灰黑]色?的)?(?:身躯|躯体|表面|外壁|轮廓)(?:在|呈|泛|透|映|是))/u;
  for(const clauses of groups) for(const s of clauses)
    if(s.includes(support) && overview.test(s) && !reject.test(s)) admit(s);
  for(const clauses of groups) for(let i=0;i<clauses.length;i++) {
    const s=clauses[i]; if(reject.test(s)) continue;
    if(landmark.test(s)) {
      // Keep an unusual appearance with its owner instead of applying a
      // global palette or converting the subject into its ordinary version.
      const next=clauses[i+1]; admit(next && attributes.test(next) ? s+'，'+next : s);
    }
  }
  for(const clauses of groups) for(const s of clauses) if(overview.test(s) && !reject.test(s)) admit(s);
  return out.join('；');
}
