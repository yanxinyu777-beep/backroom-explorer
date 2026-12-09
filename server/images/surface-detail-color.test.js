import assert from 'node:assert/strict';
import test from 'node:test';
import { neutralSurfaceDetail,inspectNeutralSurface } from './surface-detail-color.js';
import { swimmingLandmark,seesSwimmingLandmark } from './establishing-frame.js';
import { enforceObservedObjectAuthority } from './scene-visual-review.js';
test('only the explicitly described neutral material is checked, not a hue from another item or a coloured light',()=>{
  assert.deepEqual(neutralSurfaceDetail('砖石','灰白砖块间还嵌着些细细的水泥缝','海是蓝色的'),{color:'灰白',material:'砖石'});
  assert.deepEqual(neutralSurfaceDetail('瓷砖','瓷砖表面呈浅灰色'),{color:'浅灰',material:'瓷砖'});
  for(const [focus,surface,context] of [
    ['木板','绿色木板',''],['砖石','海面呈灰白色；砖面很凉',''],['砖石','灰白砖块','红色灯光照在路上'],
    ['砖石','灰白砖块上沾满橙色油彩',''],['砖石','灰白砖块','镶嵌马赛克的空间'],['砖石','并非灰白砖块',''],
  ])assert.equal(neutralSurfaceDetail(focus,surface,context),null);
});
test('negative-only neutral detail test tolerates low-chroma texture, small accents and single-hue casts',()=>{
  const rule={material:'砖石',color:'灰白'};
  const inspect=mode=>{
    const width=180,height=180,data=Buffer.alloc(4*width*height);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const grey=60+(x+y)%90;
      const c=mode==='mono'?[122,65,30]:mode==='multi'?(x<90?[255,15,20]:[30,200,20]):
        mode==='accent'&&x<44?[255,50,10]:[grey,grey,grey];
      data.set([...c,255],4*(y*width+x));
    }
    return inspectNeutralSurface({data,width,height},rule).contradiction;
  };
  for(const mode of ['grey','accent','mono']) assert.equal(inspect(mode),false);
  assert.equal(inspect('multi'),true);
});
test('an actually surfacing animal needs identifiable independent observations, not a sculpture or a speculative shape',()=>{
  const ev='一头巨大的鲸鱼缓缓浮出水面，浅蓝的身躯在太阳底下泛着透亮的光';
  assert.equal(swimmingLandmark(ev),'鲸鱼');
  assert.equal(swimmingLandmark('一只海豚跃出海面。'),'海豚');
  for(const s of ['如果鲸鱼浮出水面','我想起海豹游动','鲸鱼的照片','未见海龟浮出水面','隐约听到鲸鱼的声音'])assert.equal(swimmingLandmark(s),'');
  for(const s of ['一团金属般的突起','没有鲸鱼','形似鲸鱼的礁石','鲸鱼形的石头','鲸鱼雕塑浮在水面'])assert.equal(seesSwimmingLandmark(s,'鲸鱼'),false);
  const verdict=wide=>enforceObservedObjectAuthority({setIssues:[],images:[wide,'灰色石板路面','临水的石板路'].map((observed,index)=>({
    index,observed,framing:['wide','detail','closeup'][index],issues:[],uncertain:false}))},ev,['','砖石','砖石路']);
  assert.ok(verdict('海面和一团金属般的突起').images[0].issues.some(v=>v.includes('鲸鱼')));
  assert.ok(!verdict('浅蓝的鲸鱼浮在水面').images[0].issues.length);
});
