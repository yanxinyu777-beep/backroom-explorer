// A negative-only, shot-local test. A colourful level can contain a grey
// paving detail. Do not apply that detail's palette to an establishing shot,
// water reflections, mixed materials, or to a surface with no stated colour.
const MATERIALS={砖石:'砖块|砖面|砖石|石砖|铺路砖',水泥:'水泥(?:面|地面|墙面)?|混凝土',混凝土:'混凝土|水泥面',
  瓷砖:'瓷砖|釉面砖',方砖:'方砖',石板:'石板(?:路面)?',石砖:'石砖|砖块|砖面'};
export function neutralSurfaceDetail(focus,surfaceEvidence,sceneEvidence='') {
  if(!Object.hasOwn(MATERIALS,focus))return null;
  const nouns=MATERIALS[focus];
  if(/(?:红|橙|金黄|彩|蓝|绿|紫|暖黄)(?:色的?)?(?:灯|光照|光线|照明|光映)|霓虹|夕照|夕阳|彩灯|斑斓|马赛克/u.test(sceneEvidence))return null;
  const material=new RegExp('(?:'+nouns+')','u');
  const grey='(?:灰白|浅灰|深灰|银灰|灰色|纯白|雪白|黑色)';
  const direct=new RegExp('('+grey+')色?的?('+nouns+')|('+nouns+')(?:表面)?(?:呈现?|是|为)('+grey+')色?','u');
  const rows=String(surfaceEvidence).split(/[。！？；，,]/u).filter(s=>material.test(s));
  if(rows.some(s=>/沾满|彩色|反射|倒映|镶嵌|涂鸦|红色|绿色|蓝色|黄色|油膜|油彩|漆成|锈迹|斑驳|可能|假如|并非|没有|并不/u.test(s)))return null;
  const colors=new Set();
  for(const s of rows){const m=direct.exec(s);if(m) colors.add(m[1]||m[4]);}
  return colors.size===1 ? {material:focus,color:[...colors][0]} : null;
}

export function inspectNeutralSurface(image,rule) {
  if(!rule || !Object.hasOwn(MATERIALS,rule.material) || !image?.data || !image.width || !image.height)return null;
  const hues=Array(12).fill(0);let samples=0,vivid=0;
  // Equal-area interior samples. Neither the permitted corner label nor the
  // native crop of an inspection view is the colour of the depicted surface.
  for(let y=0;y<72;y++) for(let x=0;x<72;x++) {
    const offset=4*(Math.floor(image.height*(.10+(y+.5)*.80/72))*image.width+Math.floor(image.width*(.10+(x+.5)*.80/72)));
    if(image.data[offset+3]<128)continue;
    const r=image.data[offset],g=image.data[offset+1],b=image.data[offset+2],max=Math.max(r,g,b),d=max-Math.min(r,g,b);samples++;
    if(d<55 || d/max<.36)continue;
    vivid++;
    const h=max===r ? (g-b)/d : max===g ? (b-r)/d+2 : (r-g)/d+4;
    hues[Math.round((h+6)*2)%12]++;
  }
  if(samples<1000)return null;
  const distinct=hues.some((a,i)=>a/samples>=.035 && hues.some((b,j)=>
    b/samples>=.035 && Math.min(Math.abs(i-j),12-Math.abs(i-j))>=2));
  const vividFraction=vivid/samples;
  return {vividFraction,multipleHueFamilies:distinct,contradiction:vividFraction>=.33 && distinct};
}
