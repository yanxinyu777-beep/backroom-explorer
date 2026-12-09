import { projectNarrativeMemorySpans } from '../narrative/memory-marker.js';

// These are instructions for a new photograph, not new source facts or a
// substitute for reviewing all three originals against the final text.
const supportMaterials = new Set('砖石 石砖 石板 方砖 瓷砖 木板 木材 混凝土 水泥 金属 岩石 青石 沙砾 沙粒 砂石'.split(' '));
const materialWords=[...supportMaterials].join('|');
const floorFact=new RegExp('^(?:我的)?脚(?:底)?下(?:的(?:地面|地板|路面))?(?:是|为|铺着|铺有|由)(?<finish>(?:(?:灰白|浅灰|深灰|银灰|纯白|米白|淡蓝|深蓝|浅绿|灰|白|黑|棕|褐|青|蓝|绿|红|黄)色?的?)?(?<material>'+materialWords+'))(?:铺成|构成)?$','u');

// A view of the ground is also possible far from water. Only use a direct
// first-person foot-level material assertion; a wall, a far floor or a
// general palette doesn't make that material visible under the player.
export function definiteFootSurface(material, evidence, action, finalStateText) {
  if (!supportMaterials.has(material) || finalStateText
    || !/^(?:我)?(?:原地)?(?:观察|打量|环顾|看看|看向|看着|望向|扫视)(?:下|一下|一眼)?(?:四周|周围|近处|远处|脚下|地面|水面|海面|桥面|前方)?[。！]?$/u.test(String(action||'').trim()))return null;
  const clauses=String(evidence||'').split(/[，,；。！？]/u).map(s=>s.trim()).filter(Boolean);
  const local=clauses.filter(s=>/^(?:我的)?脚(?:底)?下/u.test(s));
  if(!local.length)return null;
  const facts=local.map(c=>floorFact.exec(c)?.groups);
  if(facts.some(c=>!c||c.material!==material) || new Set(facts.map(c=>c.finish)).size!==1)return null;
  const lights=[];
  for(const c of clauses) {
    const m=/^((?:(?:柔和|微弱|均匀|明亮|昏暗|中性|温暖|偏冷)的?)?(?:天光|日光|阳光|月光|白光|暖光|冷光|灯光))(?:(?:正|斜斜地)?(?:照|洒|落|投)(?:在|到|向)(?:我)?(?:的)?(?:脚下|地面|地板|桥面)(?:上)?)?$/u.exec(c);
    if(m)lights.push(m[1]);
    else if(/(?:光线|灯光|照明|阳光|日光|天光|月光|色光|白光|红光|蓝光|绿光|霓虹|斜阳|夕阳|昏暗|漆黑)/u.test(c))return null;
  }
  return surfaceOnlyPhotograph(material,[facts[0].finish,...new Set(lights)].join('；'),'脚下');
}

export function surfaceOnlyPhotograph(material, surface, support) {
  if (!support || !supportMaterials.has(material)) return null;
  // The caller has already projected the material/finish/light of THIS
  // support. Remove the off-camera location as a noun, not its properties.
  const facts = [...new Set(String(surface || '').split('；').map(s => {
    let value = s.trim();
    if (value.startsWith(support)) value = value.slice(support.length)
      .replace(/^的?(?:表面|路面|桥面|边缘)?/u, '').replace(/^(?:是|为)/u, '');
    else value = value.replace(/^(?:脚下|脚底下)(?:是|为)/u, '');
    return value;
  }).filter(Boolean))];
  return [`${material}表面特写。垂直俯拍，画面四边都落在同一处表面，纹理清楚。`,
    facts.length ? facts.join('；') + '。' : '', '写实摄影，画面无人、无字。'].filter(Boolean).join('');
}

const visibleParts = {
  鲸鱼: /^(?:鲸尾|鲸背|鲸鳍|鲸头)/u, 海豚: /^海豚的?(?:尾鳍|背鳍|背部)/u,
  海龟: /^海龟的?(?:龟壳|背甲|前肢)/u, 海豹: /^海豹的?(?:头部|前肢|背部)/u,
};
const notObserved = /如果|假如|假设|倘若|要是|也许|或许|或是|可能|似乎|仿佛|像是|好像|好似|据说|听说|想起|记得|以为|没有|并非|不曾|未见|看不清|看不见|模型|图案|雕像|雕塑|塑像|照片|影像|倒影|声音|鸣唱/u;

// Wide camera only: an explicit colour belongs to an individual surface,
// not to the whole palette. A brick joint is evidence about its brick, not
// licence to paint a different support, a whitecap, or the animal that colour.
const footingWords = [...new Set([...supportMaterials,'砖块','铺路砖','砖面','石板块'])].sort((a,b)=>b.length-a.length).join('|');
const footingFamily = word => /^(?:砖石|石砖|砖块|砖面|铺路砖)$/u.test(word) ? '砖石'
  : word==='石板块' ? '石板' : word;
// A lone 青 in 青石 is a material name, not an observed green finish.
const hue = '(?:灰白|银灰|雪白|米白|纯白|乳白|棕褐|[浅深淡暗][灰红橙黄绿蓝青紫棕褐]|[红橙黄绿蓝青紫棕褐黑白灰](?=色))色?';
const finishNoun = new RegExp('^(?:('+hue+')的?)?('+footingWords+')(?:铺成|构成)?$','u');
const nounFinish = new RegExp('^的?('+footingWords+')(?:表面)?(?:呈现?|是|为)('+hue+')$','u');
const surfaceTone = new RegExp('^(?:呈现?|是|为)('+hue+')$','u');
const jointFinish = new RegExp('^('+hue+')的?('+footingWords+')(?:间|之间|的接缝)(?:还|仍)?(?:嵌着|留着|有)(?:些|细细的|一道|几道|一条|窄窄的)*(?:水泥缝|接缝|板缝|木纹)$','u');
const stillLook = /^(?:我)?(?:原地)?(?:观察|打量|环顾|看看|看向|看着|望向|扫视)(?:下|一下|一眼)?(?:四周|周围|近处|远处|脚下|地面|桥面|前方)?[。！]?$/u;
const mentionsFinish = new RegExp(footingWords+'|颜色|'+hue,'u');
const startsMaterial = new RegExp('^的?(?:'+footingWords+')','u');

export function wideFootingColour({camera, narrative, evidence, action, finalStateText}={}) {
  if(!narrative || !evidence || finalStateText || (!camera && !stillLook.test(String(action||'').trim())))return '';
  const support=camera?.support||'', known=footingFamily(camera?.material||'');
  if(support && !/^[\p{Script=Han}]{1,10}$/u.test(support))return '';
  const name=/^(?:砖石路|石砖路)$/u.test(support)?'(?:砖石路|石砖路)':support;
  const footing='(?:我的)?脚(?:底)?下';
  const head=new RegExp('^(?:'+footing+(name?'|'+name:'')+')(?:的?(?:地面|地板|桥面|路面|表面))?','u');
  const named=name && new RegExp('^(?:面前|眼前)(?:是|有)(?:一[条座段]|这[条座段])?(?:窄窄的|狭窄的|宽阔的)?'+name+'$','u');
  const another=name && new RegExp('(?:另(?:外)?一[条座段]|第二[条座段]|两[条座段])[^，。；]{0,8}'+name,'u');
  const visible=new Set(String(evidence).split(/[，,。；！？\n]/u).map(s=>s.trim()));
  const families=new Set(), colours=new Set();
  const note=(word,tone)=>{families.add(footingFamily(word));if(tone)colours.add(tone.replace(/色$/u,''));};
  for(const span of projectNarrativeMemorySpans(narrative).current){
    for(const sentence of span.text.split(/[。；！？\n]/u)){
      let linked=false, local=false;
      for(const c of sentence.split(/[，,]/u).map(x=>x.trim()).filter(Boolean)){
        if(another && another.test(c))return '';
        if(local && /^(?:还|也|又|却|但|其中|有的|一半|另一半|其余|夹|混|掺|交替|渐渐变)/u.test(c)
          && mentionsFinish.test(c))return '';
        local=false;
        const h=head.exec(c);
        if(notObserved.test(c)||/不确定|不清楚|打算|盼望|并不|不是|原本|先前|一旦|若是/u.test(c)){
          if(h && mentionsFinish.test(c))return '';
          break; // An attributed or hypothetical frame cannot lend its colour.
        }
        if(named && named.test(c) && visible.has(c)){linked=true;continue;}
        if(linked && /^(?:铺得|排得)(?:整整齐齐|平平整整|十分平整)$/u.test(c))continue;
        const joint=linked && jointFinish.exec(c);
        linked=false; // never carry a bare finish across an intervening subject
        if(joint && known && visible.has(c)){note(joint[2],joint[1]);local=true;continue;}
        if(!h)continue;
        const tail=c.slice(h[0].length);
        const declaration=/^(?:是|为|铺着|铺有|由)/u.exec(tail);
        const direct=declaration && finishNoun.exec(tail.slice(declaration[0].length));
        const attributed=nounFinish.exec(tail);
        // An unnamed bridge/deck can have an explicit floor material; a
        // colour alone never implies what the surface is made of.
        const supportTone=known && surfaceTone.exec(tail);
        if(direct || attributed || supportTone){
          if(!visible.has(c))return '';
          local=true;
          if(direct)note(direct[2],direct[1]);
          else if(attributed)note(attributed[1],attributed[2]);
          else note(known,supportTone[1]);
        }else if((declaration || startsMaterial.test(tail)) && mentionsFinish.test(tail))return ''; // mixed/transitioning/uncertain support
      }
    }
  }
  if(families.size!==1 || colours.size!==1 || known && !families.has(known))return '';
  const [material]=families, [tone]=colours;
  return '脚下'+(support?support+'的':'的')+(material==='砖石'?'砖块':material)+'是'+tone+'色。';
}
// Only an explicitly visible part of the same positively observed animal
// in the same evidence sentence. Don't invent anatomy to help the model.
export function observedSwimmingOutline(evidence, recognize, subject) {
  const part = Object.hasOwn(visibleParts,subject) && visibleParts[subject];
  if (!part || typeof recognize !== 'function') return '';
  for (const group of String(evidence || '').split(/[；。！？]/u)) {
    const clauses = group.split(/[，,]/u).map(c => c.trim());
    const at = clauses.findIndex(c => recognize(c) === subject);
    if (at < 0 || clauses.slice(0,at).some(c=>notObserved.test(c))) continue;
    for (const c of clauses.slice(at + 1, at + 4)) {
      if (notObserved.test(c) || recognize(c)) break;
      if (c.length <= 28 && part.test(c)
        && /拍|浮|摆|露|泛|透|跃|抬|探出/u.test(c) && !/没入|消失|沉回|潜入|沉入|缩回/u.test(c)) return c;
    }
  }
  return '';
}
