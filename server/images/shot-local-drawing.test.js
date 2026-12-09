import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStableGeneratedPromptSpecs as current, buildEmergencyGeneratedPromptSpecs,
  buildRetainedDrawingV2Specs as previous, buildRetainedDrawingV3Specs as v3, imageSceneApprovalBinding } from '../backrooms.js';
import { applyImageRetryFeedback, imageRejectionCodes } from './retry-feedback.js';
import { definiteFootSurface, observedSwimmingOutline, surfaceOnlyPhotograph, wideFootingColour } from './shot-local-drawing.js';
import { swimmingLandmark } from './establishing-frame.js';

const level = { slug:'independent-waterfront',label:'独立取景' };
const scene = { actionText:'原地观察水面',narrative:'我站在一座栈桥上。脚下是灰色木板。栈桥一侧贴着水面。柔和的天光洒在桥面上。远处有一座红色砖塔。' };
const streetIssue='观测到城市楼群或沿街建筑，当前场景没有依据';

test('不同层级的已知脚下材质单拍；站位、远处物体和全文继续绑定正式审查',()=>{
  const old=previous(level,scene), revised=current(level,scene);
  assert.match(old[1].prompt,/机位固定于栈桥/u);
  for(const build of [current,buildEmergencyGeneratedPromptSpecs]){
    const shots=build(level,scene);
    assert.equal(shots[1].visualSpec.localSurfaceFrame,true);
    assert.match(shots[1].prompt,/木板表面特写.*垂直俯拍.*灰色木板.*柔和的天光/u);
    assert.doesNotMatch(shots[1].prompt,/栈桥|水面|砖塔|全景/u);
    assert.match(shots[1].visualSpec.evidenceText,/站位是栈桥.*红色砖塔/u);
    for(let i=0;i<3;i++)assert.deepEqual(shots[i].visualSpec.semanticContract,old[i].visualSpec.semanticContract);
  }
  assert.deepEqual(imageSceneApprovalBinding(level,scene),imageSceneApprovalBinding(level,scene,previous));
  assert.equal(old[0].prompt,v3(level,scene)[0].prompt);
  assert.match(revised[0].prompt,/脚下栈桥的木板是灰色。/u);
  assert.match(revised[0].prompt,/红色砖塔/u);
  assert.doesNotMatch(revised[0].prompt,/木板是红色|主色：/u);
  assert.equal(revised[1].prompt,v3(level,scene)[1].prompt);
  assert.equal(old[2].prompt,revised[2].prompt);
  assert.equal(surfaceOnlyPhotograph('', '海面平静', '桥面'),null);
  assert.equal(surfaceOnlyPhotograph('玻璃门', '', '桥面'),null);
});

test('无水层也可单拍正文明确的脚下材质；另一表面、混合铺装、未知照明和复合行动不猜',()=>{
  const indoor={actionText:'原地看向脚下',narrative:'脚下是米白色的瓷砖。白光照在地面上。远处是一扇红色铁门。'};
  const [wide,detail]=current({slug:'another-interior',label:'室内'},indoor);
  assert.equal(detail.visualSpec.localSurfaceFrame,true);
  assert.match(detail.prompt,/米白色的瓷砖.*白光/u);
  assert.doesNotMatch(detail.prompt,/水面|红色|门|整个房间/u);
  assert.match(wide.visualSpec.evidenceText,/红色铁门/u);
  assert.match(wide.prompt,/脚下的瓷砖是米白色。/u);
  assert.match(detail.visualSpec.evidenceText,/红色铁门/u);
  for(const [e,a,state] of [
    ['远处的地板铺着瓷砖','原地观察'],['墙面是白瓷砖','原地观察'],
    ['脚下是灰色瓷砖；脚下是木板','原地观察'],['脚下是灰色瓷砖；脚下是白色瓷砖','原地观察'],
    ['脚下是瓷砖；变色的灯光在砖间摇曳','原地观察'],['脚下是瓷砖','看向脚下然后走进走廊'],
    ['脚下是瓷砖','原地观察','照明已熄灭']])assert.equal(definiteFootSurface('瓷砖',e,a,state),null,e);
});

test('只绑定脚下已证实材质的颜色，不借远物、同名的另一条路、混合铺装、假设、记忆或终态',()=>{
  const camera={support:'石板路',material:'石板'};
  const project=(n,c=camera,e=n,action='原地观察',finalStateText='')=>wideFootingColour({
    camera:c,narrative:n,evidence:e,action,finalStateText});
  assert.equal(project('脚下是浅灰色的石板。远处的砖塔呈红色。'),'脚下石板路的石板是浅灰色。');
  assert.equal(project('脚下的石板呈棕褐色。'),'脚下石板路的石板是棕褐色。');
  for(const n of [
    '远处是红色砖墙。水面呈深蓝色。','面前是一座木屋，深灰色木板间留着窄窄的板缝。',
    '眼前是一条石板路，远处是灰白石门，灰白石板间有接缝。',
    '面前是一条石板路，灰白石板间有接缝。远处另有第二条石板路。',
    '脚下是白色的木板。','脚下是石板。远处的墙面由灰白石板铺成。',
    '脚下是浅灰色的石板和红色的木板。','脚下是浅灰色的石板，夹着红色木板。',
    '脚下是浅灰色的石板。脚下是白色的石板。','脚下似乎是灰白石板。','如果来了暴雨，脚下是灰白石板。',
    '现实里，我在办公室等了很久，脚下是灰白石板。\n\n我回过神来，看着眼前的水面。',
    '海豚的身体呈深蓝色，浅灰的倒影映在石板路上。','脚下是石板。', '我的脚下有瓶米白色的涂料。',
  ])assert.equal(project(n),'',n);
  assert.equal(project('脚下是灰白石板。',null,'脚下是灰白石板。','观察然后进入另一间房间'),'');
  assert.equal(project('脚下是灰白石板。',camera,'只有深蓝的鲸鳍。'),'');
  assert.equal(project('脚下是灰白石板。',camera,'脚下是灰白石板。','原地观察','地面已被积水淹没'),'');
  assert.equal(project('桥面呈灰色。',{support:'桥面',material:''}),'');
});

test('近景失败后只修该镜头，街道误入、错颜色和场景不一致不会再要求拍全景或画别的物件',()=>{
  const shots=current(level,scene), sample=shots[1];
  const codes=imageRejectionCodes([streetIssue,'表面特写取景过宽','joint_review_mismatch','palette_warm_mismatch']);
  assert.ok(codes.includes('space_type_invented_city'));
  const fix=applyImageRetryFeedback(sample,'only-this-image',codes);
  assert.ok(fix.prompt.startsWith(sample.prompt));assert.match(fix.prompt,/靠近.*四角/u);
  assert.doesNotMatch(fix.prompt,/完整交代|全景|城市|街|砖塔|水面|地形|套用/u);
  assert.deepEqual(fix.visualSpec,sample.visualSpec);
  assert.equal(fix.prompt,applyImageRetryFeedback(sample,'only-this-image',codes).prompt);
  assert.equal(applyImageRetryFeedback(sample,'only-this-image',['not_a_defect']),sample);
  const old=previous(level,scene)[1];
  assert.match(applyImageRetryFeedback(old,'original-checkpoint',codes).prompt,/完整交代.*空间结构/u);
  const wide=applyImageRetryFeedback(shots[0],'wide-control',['space_type_invented_city']);
  assert.match(wide.prompt,/完整交代/u);
});

test('只取当前已看见的同一生物部位，不借另一动物、往事、假设、雕像或消失的尾部',()=>{
  const get=(text,name='鲸鱼')=>observedSwimmingOutline(text,swimmingLandmark,name);
  assert.equal(get('一头鲸鱼缓缓浮出水面，浅蓝的身躯在阳光下透亮，鲸尾轻轻拍了下海面'),'鲸尾轻轻拍了下海面');
  assert.equal(get('一只海龟缓缓浮出水面，海龟的前肢露出水面','海龟'),'海龟的前肢露出水面');
  for(const item of ['鲸鱼缓缓浮出水面，海豚的尾鳍露出水面','鲸鱼缓缓浮出水面，鲸尾或许会拍水',
    '鲸鱼缓缓浮出水面，鲸尾消失在沉下的水里','鲸鱼缓缓浮出水面；海报上的鲸尾轻拍水面',
    '我记得，鲸鱼缓缓浮出水面，鲸尾轻拍海面','如果这是真的，鲸鱼缓缓浮出水面，鲸尾轻拍海面',
    '鲸鱼缓缓浮出水面，鲸尾轻拍水面的雕像就在旁边','海龟缓缓浮出水面，鲸尾轻拍海面'])
    assert.equal(get(item),'',item);
});
