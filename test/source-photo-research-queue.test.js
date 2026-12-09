import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {primarySourceArchive} from '../server/primary-source-archive.js';
import {groupedPhotoCreditLeads,individualPhotoWorkLeads,photoResearchOnCurrentSource} from '../scripts/source-photo-research-queue.js';
import {indexedArticlePhotos} from '../server/images/indexed-photo-credit.js';
const sha=t=>createHash('sha256').update(t).digest('hex');

test('群组署名可排查具体编号，但不替它们授权或猜文件；改动警告逐图保留',async()=>{
  const level=await primarySourceArchive.get('level-3'), leads=groupedPhotoCreditLeads(level);
  const l=leads.find(item=>item.creator==='Steve Mays');
  assert.deepEqual(l.ordinals,[1,2,4]);assert.deepEqual(l.modified,[4]);assert.equal(l.license,'CC BY 2.0');
  assert.equal(l.textDigest,sha(level.loreSource.entries[l.entryIndex].text));
  assert.equal(l.permissionGranted,false);assert.equal(l.fileIdentityVerified,false);
  const from=text=>groupedPhotoCreditLeads({loreSource:{entries:[{text}]}});
  const synthetic='图片三、十一、二十由摄影者甲拍摄，使用 CC BY-SA 4.0 许可发布。图十一有修改。';
  assert.deepEqual(from(synthetic)[0].ordinals,[3,11,20]);assert.deepEqual(from(synthetic)[0].modified,[11]);
  assert.deepEqual(from(synthetic+' 此许可并不适用于原图。'),[]);
  assert.deepEqual(from('图片来源：感谢摄影师与全体支持者。'),[]);
});

test('排查记录仅绑定当时的整张作品和来源内容，层级原图列表改变不得跳过新核对',async()=>{
  const level=await primarySourceArchive.get('level-c-1888'), refs=indexedArticlePhotos(level);
  const seen=new Map(refs.map(r=>[r.refId,{slug:level.slug,ordinal:r.ordinal,status:'metadata-only'}]));
  assert.equal(photoResearchOnCurrentSource(level,seen).allIndexedMetadataPreviouslyChecked,true);
  const changed=structuredClone(level);changed.loreSource.images.reverse();
  assert.equal(photoResearchOnCurrentSource(changed,seen).allIndexedMetadataPreviouslyChecked,false);
});

function notApproved(w) {
  for(const flag of ['fileIdentityVerified','originalBytesVerified','permissionGranted','sceneApprovalGranted'])assert.equal(w[flag],false);
}

test('源图清单：C-770 五个作品 ID 对图名而不是署名顺序，均未授予原件或许可',async()=>{
  const l=await primarySourceArchive.get('level-c-770'),w=individualPhotoWorkLeads(l),s=l.loreSource;
  assert.deepEqual(w.map(r=>[r.id,r.articleImage.ordinal]),[['921924',4],['2454609',5],['2337697',3],['1336164',2],['7004367',1]]);
  for(const r of w){
    notApproved(r);assert.equal(r.licenseStatus,'not-stated');assert.equal(r.status,'unverified-research-only');
    assert.equal(r.articleImage.locatorSha256,sha(s.images[r.articleImage.ordinal-1].url));
    assert.equal(r.articleImage.match,'publisher-id-in-wiki-filename');
    for(const ref of r.entries)assert.equal(ref.digest,sha(s.entries[ref.index].text));
  }
  const moved=structuredClone(l);moved.loreSource.images.reverse();moved.loreSource.links.reverse();
  moved.loreSource.entries.splice(27,5,...s.entries.slice(27,32).reverse());
  for(const r of individualPhotoWorkLeads(moved)){
    const first=w.find(x=>x.id===r.id);
    assert.equal(r.articleImage.locatorSha256,first.articleImage.locatorSha256);
    assert.equal(r.articleImage.ordinal,6-first.articleImage.ordinal);
    assert.notEqual(r.referenceId,first.referenceId);
  }
});

test('具名作品和紧随的独立链接不能充当正文图片编号，博物馆非商业条款不可抹去',async()=>{
  const l=await primarySourceArchive.get('level-164'),w=individualPhotoWorkLeads(l);
  assert.deepEqual(w.map(r=>[r.id,r.entries.map(e=>e.index),r.articleLicense,r.status]),[
    ['2071233204',[34,35],'CC BY 2.0','unverified-research-only'],
    ['2070517079',[36,37],'CC BY 2.0','unverified-research-only'],
    ['402886413',[38,39],'CC BY-NC-SA 2.0','restricted']]);
  for(const r of w){assert.equal(r.articleImage,null);notApproved(r);}
  const ambiguous=structuredClone(l);ambiguous.loreSource.entries.splice(36,0,structuredClone(l.loreSource.entries[39]));
  assert.ok(!individualPhotoWorkLeads(ambiguous).some(w=>w.id==='2071233204'));
  const scoped=structuredClone(l);scoped.loreSource.entries[35].section=['另一个栏目'];
  assert.ok(!individualPhotoWorkLeads(scoped).some(w=>w.id==='2071233204'));
});

test('多条摄影题注按标题独立关联，汤姆与理查德在图片和署名中的顺序正好相反',async()=>{
  const l=await primarySourceArchive.get('level-c-712'),w=individualPhotoWorkLeads(l);
  assert.equal(w.length,6);assert.equal(new Set(w.map(v=>v.referenceId)).size,6);
  assert.deepEqual(w.map(v=>[v.id,v.articleImage.ordinal]),[
    ['hg7k5UEOyOo',1],['482351443',2],['SPohPN5Nc5I',3],['Q1u8s3jnl_c',4],['TkQjNx6qCTA',6],['aeNg4YA41P8',5]]);
  for(const v of w){notApproved(v);assert.equal(v.articleImage.match,'unique-article-caption');}
  const x=structuredClone(l);x.loreSource.images.push({...l.loreSource.images[5],url:'https://example.test/different.jpg'});
  const collision=individualPhotoWorkLeads(x).find(v=>v.id==='TkQjNx6qCTA');
  assert.equal(collision.status,'ambiguous');assert.equal(collision.articleImage,null);notApproved(collision);
  x.loreSource.entries[46].text+='；以上许可仅限本站使用。';
  assert.ok(individualPhotoWorkLeads(x).every(r=>r.status==='restricted'));
});

test('歧义标题、共用摄影者和整本相册都不能当作每张图的精确出处',async()=>{
  const shared=await primarySourceArchive.get('level-3');
  assert.equal(groupedPhotoCreditLeads(shared).length,1);assert.deepEqual(individualPhotoWorkLeads(shared),[]);
  const l=await primarySourceArchive.get('level-185'),w=individualPhotoWorkLeads(l);
  for(const id of ['458556969','458556975']){
    const v=w.find(r=>r.id===id);assert.equal(v.status,'ambiguous');assert.equal(v.articleImage,null);
    assert.equal(v.articleLicense,null);notApproved(v);
  }
  // Duplicate hyperlinks to the same work do not manufacture two photographs.
  assert.equal(w.filter(v=>v.id==='8405904').length,1);
  assert.equal(w.filter(v=>v.status==='unverified-research-only').length,5);
  const museum=await primarySourceArchive.get('level-164');
  const before=museum.loreSource.entries[35].text,album='https://www.flickr.com/photos/60364452@N00/albums/2071233204';
  museum.loreSource.entries[35].text=album;
  for(const v of museum.loreSource.links)if(v.url===before){v.url=album;v.text=album;}
  assert.ok(!individualPhotoWorkLeads(museum).some(w=>w.id==='2071233204'));
});

test('同一 URL 子串、错误的图床、数字尺寸、截图和无法确认的主源不形成单图线索',async()=>{
  const l=await primarySourceArchive.get('level-c-770'),n=3,id='921924',base=l.loreSource.images[n].url;
  const articleWith=url=>{const x=structuredClone(l);x.loreSource.images[n].url=url;return x;};
  for(const url of [base.replace('-921924_', '-1921924_'),base.replace('921924_1280','1280_921924'),
    base.replace('backroomssandboxcn.wikidot.com','backroomssandboxcn.wikidot.com.evil.test'),base+'?id=921924',
    base.replace('bath-water-921924_1280.jpg','921924/screenshot.jpg')]){
    assert.ok(!individualPhotoWorkLeads(articleWith(url)).some(r=>r.id===id),url);
  }
  const rep=structuredClone(l);
  rep.loreSource.images.push({...rep.loreSource.images[n],url:base.replace('1280','1920')});
  assert.equal(individualPhotoWorkLeads(rep).find(r=>r.id===id).status,'ambiguous');
  rep.loreSource.truncated=true;assert.deepEqual(individualPhotoWorkLeads(rep),[]);
  const restricted=structuredClone(l);restricted.loreSource.entries.splice(32,0,{...l.loreSource.entries[31],text:'以上图片仅限本网站使用。'});
  for(const w of individualPhotoWorkLeads(restricted)){assert.equal(w.status,'restricted');notApproved(w);}
  const gap=structuredClone(l);gap.loreSource.images[2]=null;gap.loreSource.links.unshift(null);
  const missing=individualPhotoWorkLeads(gap);assert.equal(missing.length,4);
  assert.equal(missing.find(r=>r.id===id).articleImage.ordinal,4);
});
