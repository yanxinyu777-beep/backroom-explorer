import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { compileRetainedFileTableCredit } from './source-credit-table.js';
import { collectSourceAssetCandidates, publicArchiveImageUrl } from './source-asset-acquirer.js';

const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const urls = [1, 2, 3].map(id => `https://brsandbox-pro.wdfiles.com/local--files/example-assets/image-${id}`);
const row = (url, creator = '图像作者甲', license = 'CC BY-SA 4.0') => `名称： 实际作品 作者： ${creator} 链接： ${url} 许可： ${license} 来源： 本人建模渲染`;
function levelWithTable(license = `本站正文采用CC BY-SA 3.0。 ${urls.map(url => row(url)).join(' ')}`) {
  const url = 'https://backrooms-wiki-cn.wikidot.com/level-c-9137';
  const sourceIdentity = { sourceId: 'wikidot-cn', canon: 'wikidot' };
  return { slug: 'level-c-9137', url, sourceIdentity, gallery: urls.map(url => ({ url, caption: '场景原图' })),
    loreSource: { version: 'test-complete-source-v1', url, sourceIdentity, license,
      entries: [{ text: '房间是白色的。' }], links: [], images: [] } };
}
const identity = level => ({ ...level.sourceIdentity, levelSlug: level.slug, sourcePage: level.url,
  archiveVersion: level.loreSource.version, archiveHash: hash(JSON.stringify(level.loreSource)) });
const compile = (level, sourceIdentity = identity(level)) => compileRetainedFileTableCredit({ imageUrl: urls[0], level,
  sourceIdentity, normalizeUrl: publicArchiveImageUrl });
const plan = level => collectSourceAssetCandidates({ archive: { entries: [{ slug: level.slug, level }] } });

test('正常候选编译逐文件表，正文页尾3.0不覆盖三张图各自明确的4.0', () => {
  const level = levelWithTable(); const before = JSON.stringify(level);
  const result = plan(level);
  assert.equal(result.candidates.length, 3);
  for (const item of result.candidates) {
    assert.equal(item.credit.imageLicenseEvidenceRetained, true);
    assert.equal(item.credit.permissionScope, 'this-image');
    assert.equal(item.credit.license, 'CC-BY-SA-4.0');
    assert.equal(item.credit.licenseUrl, 'https://creativecommons.org/licenses/by-sa/4.0/');
    assert.equal(item.credit.legalOrSceneApproval, false);
    assert.equal(item.credit.sourceStatementRef.field, 'loreSource.license');
    assert.deepEqual(item.credit.sourceStatementRef.sourceIdentity, identity(level));
    const ref = item.credit.sourceStatementRef;
    assert.equal(level.loreSource.license.slice(ref.charStart, ref.charEnd), item.credit.sourceStatement);
    assert.equal(ref.textDigest, hash(level.loreSource.license));
    assert.equal(ref.statementDigest, hash(item.credit.sourceStatement));
    assert.equal(ref.declaredImageUrl, item.sourceUrl);
    assert.equal(item.originalPixelsVerified, undefined);
  }
  assert.equal(result.approvalGranted, false);
  assert.equal(JSON.stringify(level), before);
});

test('单纯网站页尾、全页CC、作者标题或caller true不能代替逐文件表', () => {
  for (const text of ['本站采用CC BY-SA 4.0，图片作者甲。', '所有内容作者甲，CC BY 4.0。',
    '名称：图片 作者：图像作者甲 许可：CC BY-SA 4.0', `链接：${urls[0]} 许可：CC BY-SA 4.0`]) {
    const level = levelWithTable(text); level.loreSource.imageLicenseVerified = true;
    assert.equal(compile(level), null);
    assert.ok(plan(level).candidates.every(item => !item.credit.imageLicenseVerified));
  }
});

test('每行需要独立作者/许可/文件，不向相邻行继承字段', () => {
  for (const broken of [`名称：作品 链接：${urls[0]} 许可：CC BY-SA 4.0`,
    `名称：作品 作者：图像作者甲 链接：${urls[0]}`, row(urls[0]).replace(urls[0], urls[0] + '-different')]) {
    const result = plan(levelWithTable(`${broken} ${row(urls[1])} ${row(urls[2])}`));
    assert.equal(result.candidates.find(item => item.sourceUrl === urls[0]).credit.imageLicenseVerified, false);
    assert.equal(result.candidates.filter(item => item.credit.imageLicenseVerified).length, 2);
  }
});

test('不把NC/ND/不明协议截断成BY或SA，同文件第二行冲突或未知也不能忽略', () => {
  for (const value of ['CC BY-NC 4.0', 'CC BY-ND 4.0', 'CC BY-SA 4.0 / CC BY-NC 4.0', '不明许可', 'CC BY-SA 4.0 不得商用']) {
    assert.equal(compile(levelWithTable(row(urls[0], '图像作者甲', value))), null);
    assert.equal(compile(levelWithTable(`${row(urls[0])} ${row(urls[0], '图像作者甲', value)}`)), null);
  }
  assert.equal(compile(levelWithTable(`${row(urls[0])} ${row(urls[0], '另一作者')}`)), null);
  assert.equal(compile(levelWithTable(`${row(urls[0])} ${row(urls[0], '图像作者甲', 'CC BY 3.0')}`)), null);
});

test('不同文件可以有不同合法声明，重复同一原件不增加图片数量', () => {
  const level = levelWithTable(`${row(urls[0], '作者甲', 'CC BY 2.0')} ${row(urls[1], '作者乙', 'CC0 1.0')} ${row(urls[2])} ${row(urls[2])}`);
  const result = plan(level);
  assert.deepEqual(result.candidates.map(item => item.credit.license), ['CC-BY-2.0', 'CC0-1.0', 'CC-BY-SA-4.0']);
  assert.equal(result.candidates.length, 3);
});

test('完整六字段、当前原页/版本/全文SHA/源身份缺失或变化时不能复用表格', () => {
  const level = levelWithTable(); const source = identity(level);
  for (const key of Object.keys(source)) {
    assert.equal(compile(level, { ...source, [key]: `${source[key]}-changed` }), null, key);
    assert.equal(compile(level, { ...source, [key]: undefined }), null, key);
  }
  const changed = structuredClone(level); changed.loreSource.license += ' 来源修改';
  assert.equal(compile(changed, source), null);
  const truncated = structuredClone(level); truncated.loreSource.truncated = true;
  assert.equal(compile(truncated), null);
});

test('同一文件行重复许可字段或含限制语，保持待定而不择优放行', () => {
  assert.equal(compile(levelWithTable(`${row(urls[0])} 许可：CC BY-SA 3.0`)), null);
  assert.equal(compile(levelWithTable(`${row(urls[0])} 未授权商业用途`)), null);
  assert.equal(compile(levelWithTable(`${row(urls[0])} 仅供学习`)), null);
});

test('逐文件限制或与全页图片声明冲突，不能退回旧manifest中更方便的许可', () => {
  const statement = '所有图片均由图像作者甲制作，符合CC-BY-SA 4.0协议。';
  for (const license of ['CC BY-NC 4.0', 'CC BY 2.0', '不明许可']) {
    const level = levelWithTable(row(urls[0], '图像作者甲', license));
    level.loreSource.entries.push({ text: statement, section: ['图片来源'] });
    const manifest = { ...level.sourceIdentity, level: level.slug, sourcePage: level.url,
      creator: '图像作者甲', license: 'CC-BY-SA-4.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
      sourceStatement: statement, images: [{ url: urls[0], imageLicenseVerified: true }] };
    const result = collectSourceAssetCandidates({ archive: { entries: [{ slug: level.slug, level }] }, creditManifests: [manifest] });
    assert.equal(result.candidates[0].credit.imageLicenseEvidenceRetained, false, license);
  }
});

test('真实永久C-1870三条桥景URL离线绑定各自原表，而非层级白名单或伪造许可句', async () => {
  const base = new URL('../../data/primary-source-archive-v1/level-c-1870/', import.meta.url);
  const pointer = JSON.parse(await readFile(new URL('current.json', base), 'utf8'));
  const bytes = await readFile(new URL(`${pointer.sourceHash}.json`, base));
  const document = JSON.parse(bytes); const before = hash(bytes);
  const result = plan(document.level);
  const bridge = result.candidates.filter(item => /\/pale-bridge-(?:1|2|4)$/u.test(item.sourceUrl));
  assert.equal(bridge.length, 3);
  for (const item of bridge) {
    assert.equal(item.credit.imageLicenseVerified, true);
    assert.equal(item.credit.creator, 'Deip*isoster');
    assert.equal(item.credit.license, 'CC-BY-SA-4.0');
    assert.equal(item.credit.sourceStatementRef.sourceIdentity.archiveHash, hash(JSON.stringify(document.level.loreSource)));
    assert.equal(item.credit.legalOrSceneApproval, false);
  }
  assert.equal(hash(await readFile(new URL(`${pointer.sourceHash}.json`, base))), before);
  assert.equal(result.approvalGranted, false);
});
