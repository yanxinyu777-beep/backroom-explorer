import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNegativeClaims, matchNegativeClaimAuthority, findUnsupportedNegativeClaims } from './negative-claim-authority.js';
import { collectBoundSourceClaimRecords } from './source-claim-authority.js';
import { readFile } from 'node:fs/promises';
import { validateSimplifiedSceneQuality } from './simplified-quality.js';

const legacy = source => ({ levelFacts: { allowedFacts: [source] } });

test('异常修饰声音是局部听觉，不放行独立的安全结论', () => {
  const safetyTargets = text => parseNegativeClaims(text).filter(claim => claim.family === 'safety').map(claim => claim.target);
  assert.deepEqual(safetyTargets('没有异常的响动。'), []);
  assert.deepEqual(safetyTargets('踩上去没有异常的响动。门外也没有异常声响。'), []);
  assert.deepEqual(safetyTargets('没有异常的响动，也确认这里没有危险。'), ['危险']);
  assert.deepEqual(safetyTargets('没有异常的响动和危险。'), ['危险']);
  assert.deepEqual(safetyTargets('这里没有异常。'), ['异常']);
});

test('装饰缺失是一次待核对的陈设主张，不再重复判成结构缺失', () => {
  const written = '砖墙没有多余装饰。';
  assert.deepEqual(parseNegativeClaims(written).map(claim => [claim.family, claim.target]), [['furnishing', '装饰']]);
  assert.equal(findUnsupportedNegativeClaims(written, legacy('砖墙看上去很整齐。')).length, 1);
  assert.equal(findUnsupportedNegativeClaims(written, legacy(written)).length, 0);
});

test('原文UTF16/整句保留；每个并列目标单独判定，不将相邻谓词混成否定', () => {
  const text = '😀墙面没有裂纹，门没有把手和门锁。这里没有出口。';
  const claims = parseNegativeClaims(text);
  assert.ok(claims.some(c => c.target === '把手')); assert.ok(claims.some(c => c.target === '门锁'));
  for (const claim of claims) assert.equal(text.slice(claim.start, claim.end), claim.fragment);
  assert.ok(claims.some(c => c.evidence === '😀墙面没有裂纹，门没有把手和门锁' && c.target === '把手'));
  assert.ok(claims.some(c => text.slice(c.clauseStart, c.clauseEnd) === '门没有把手和门锁'));
  assert.equal(parseNegativeClaims('墙上没有划痕，像没有物件的空屋。').length, 0);
  assert.equal(parseNegativeClaims('我想起小时候，家里没有物件。').length, 0);
  assert.equal(parseNegativeClaims('如果开灯，门口没有出口。').length, 0);
  assert.ok(parseNegativeClaims('如果开灯会怎样？现在这里没有出口。').some(c => c.target === '出口'));
});

test('自然位置词不丢侧向，全部载体到其单个成员仅同对象同地点可蕴含', () => {
  for (const [source, candidate] of [
    ['左门没有把手。', '右门没有把手。'],
    ['右窗没有窗锁。', '左窗没有窗锁。'],
    ['每扇门没有把手。', '每扇窗没有把手。'],
  ]) assert.ok(findUnsupportedNegativeClaims(candidate, legacy(source)).length, `${source}/${candidate}`);
  for (const [source, candidate] of [
    ['每扇门没有把手。', '这扇门没有把手。'],
    ['所有门都没有合页。', '门没有铰链。'],
    ['视野可见范围内不存在任何物件。', '眼前看不到任何东西。'],
  ]) assert.deepEqual(findUnsupportedNegativeClaims(candidate, legacy(source)), [], `${source}/${candidate}`);
});

test('否定自己的动作不等于后来肯定看见的对象不存在', () => {
  for (const value of ['我没有拿起瓶子就看见入口。', '我没有说话，却看见前面有出口。']) {
    assert.deepEqual(parseNegativeClaims(value), [], value);
  }
  assert.ok(parseNegativeClaims('我没有找到出口。').some(claim => claim.predicate === 'not-found'));
  assert.ok(parseNegativeClaims('我没有看见入口。').some(claim => claim.predicate === 'not-visible'));
});

test('同地点同目标和自然谓词变体支持，不以严格门为名拦截全部负句', () => {
  for (const [source, candidate] of [
    ['这里没有出口。', '此处没有任何出口。'],
    ['这里并无出口。', '此处没有出口。'],
    ['门没有把手。', '这扇门没有把手。'],
    ['墙面没有接缝。', '墙壁上看不到接缝。'],
    ['视野可见范围内不存在其他物体。', '远处没有任何东西。'],
    ['台面上没有标记。', '台面上没有记号。'],
  ]) {
    const card = legacy(source); const authority = collectBoundSourceClaimRecords(card);
    const claims = parseNegativeClaims(candidate);
    assert.ok(claims.length, candidate);
    assert.ok(claims.every(c => matchNegativeClaimAuthority(c, authority).supported), `${source}/${candidate}`);
    assert.deepEqual(findUnsupportedNegativeClaims(candidate, card), [], `${source}/${candidate}`);
  }
});

test('未见/未找到不升级不存在，载体/位置/范围/限定不能换词消失', () => {
  for (const [source, candidate] of [
    ['房间里找不到出口。', '房间里没有出口。'],
    ['眼前看不到出口。', '整个层级没有出口。'],
    ['左侧的门没有把手。', '右侧的门没有把手。'],
    ['墙面没有接缝。', '地面没有接缝。'],
    ['水池里没有杂质。', '杯里的温水没有杂质。'],
    ['视野中没有任何物件。', '整个层级没有东西。'],
    ['视野中没有任何物件。', '我的背包没有任何东西。'],
    ['这里没有大型物件。', '这里没有物件。'],
    ['这里暂时没有出口。', '这里永远没有出口。'],
  ]) assert.ok(findUnsupportedNegativeClaims(candidate, legacy(source)).length, `${source}/${candidate}`);
});

test('限定须按命题保持，字面包含不把相反属性或不同数量要求互相授权', () => {
  for (const [source, candidate] of [
    ['这里没有白色物件。', '这里没有非白色物件。'],
    ['这里没有金属物件。', '这里没有非金属物件。'],
    ['这里没有太多资源。', '这里没有足够资源。'],
    ['这里没有充足资源。', '这里没有任何资源。'],
  ]) assert.ok(findUnsupportedNegativeClaims(candidate, legacy(source)).length, `${source}/${candidate}`);
  for (const [source, candidate] of [
    ['这里没有白色物件。', '此处没有任何白色东西。'],
    ['这里没有足够资源。', '这里没有充足资源。'],
    ['这里没有物件。', '这里没有非白色物件。'],
  ]) assert.deepEqual(findUnsupportedNegativeClaims(candidate, legacy(source)), [], `${source}/${candidate}`);
});

test('前置逗号例外保留到受其限定的否定，不把除外命题升级成全部缺失', () => {
  for (const [source, candidate] of [
    ['除了东墙，房间没有入口。', '房间没有入口。'],
    ['除去东墙以外，房间没有入口。', '房间没有入口。'],
    ['除了这件物品，眼前看不到其他东西。', '眼前看不到任何东西。'],
  ]) assert.ok(findUnsupportedNegativeClaims(candidate, legacy(source)).length, `${source}/${candidate}`);
  for (const source of ['除了东墙，房间没有入口。', '除去东墙以外，房间没有入口。']) {
    assert.deepEqual(findUnsupportedNegativeClaims(source, legacy(source)), [], source);
  }
  assert.ok(findUnsupportedNegativeClaims('除了西墙，房间没有入口。', legacy('除了东墙，房间没有入口。')).length);
});

test('简短无字否定仍检查同一目标，不把无法、无力或无论当作对象缺失', () => {
  for (const [source, candidate] of [['这里无出口。', '此处没有出口。'],
    ['门没有把手。', '门无把手。'], ['这里没有标记。', '这里无任何标记。']]) {
    assert.ok(parseNegativeClaims(candidate).length, candidate);
    assert.deepEqual(findUnsupportedNegativeClaims(candidate, legacy(source)), [], `${source}/${candidate}`);
  }
  assert.ok(findUnsupportedNegativeClaims('这里无入口。', legacy('这里无出口。')).length);
  for (const value of ['我无法走到出口。', '我无力看到入口。', '无论入口通向哪里。',
    '我无意拿起物件。', '这里不是并无出口。']) assert.deepEqual(parseNegativeClaims(value), [], value);
});

test('资源对象逐项检查：匮乏不授权食物、面包、饮用水或水的绝无', () => {
  const source = legacy('这里食物资源匮乏。');
  for (const text of ['这里没有食物。', '这里没有面包。', '这里没有饮用水。', '这里也没有水。',
    '整间屋子里找不到任何能填肚子的食物，没有面包，也没有水。']) {
    assert.ok(findUnsupportedNegativeClaims(text, source).length, text);
  }
  const claims = parseNegativeClaims('整间屋子里找不到任何能填肚子的食物，没有面包，也没有水。');
  assert.ok(claims.some(claim => claim.target === '食物' && claim.predicate === 'not-found'));
  assert.ok(claims.some(claim => claim.target === '面包' && claim.predicate === 'absent'));
  assert.ok(claims.some(claim => claim.target === '水' && claim.predicate === 'absent'));
  assert.deepEqual(findUnsupportedNegativeClaims('这里没有足够食物。', legacy('这里食物资源匮乏。')), []);
  assert.ok(findUnsupportedNegativeClaims('这里没有水。', legacy('这里没有饮用水。')).length);
});

test('否定演变/成为/饮用/说法的补语不是目标对象不存在，真实直接否定仍须来源', () => {
  for (const text of ['匮乏还没有演变成眼前的危险。', '稀缺没有成为危险。',
    '我没有喝水。', '我没有吃面包。', '我不相信这里没有食物。',
    '我并不是说这里没有出口。', '我没有说这里没有水。', '这里没有食物的说法不成立。']) {
    assert.deepEqual(parseNegativeClaims(text), [], text);
  }
  assert.ok(findUnsupportedNegativeClaims('这里没有危险。', legacy('这里明亮整洁。')).length);
  assert.ok(parseNegativeClaims('我不相信这里没有食物，但这里没有水。').some(claim => claim.target === '水'));
  for (const text of ['这里没有水雾。', '这里没有水渍。', '这里没有水声。']) {
    assert.equal(parseNegativeClaims(text).some(claim => claim.target === '水'), false, text);
  }
});

test('未见和未找到谓词不同，未来与过去不能变成当前全层不存在', () => {
  for (const [source, text] of [['这里没有找到食物。', '这里没有食物。'],
    ['这里没有看见食物。', '这里没有食物。'], ['这里没有看见食物。', '这里没有找到食物。'],
    ['明天这里没有饮用水。', '这里没有饮用水。'], ['过去这里没有食物。', '这里没有食物。']]) {
    assert.ok(findUnsupportedNegativeClaims(text, legacy(source)).length, `${source}/${text}`);
  }
  for (const text of ['明天这里没有食物。', '将来这里没有出口。', '过去这里没有食物。']) {
    assert.deepEqual(parseNegativeClaims(text), [], text);
  }
  assert.ok(parseNegativeClaims('过去这里没有食物，但现在这里没有水。').some(claim => claim.target === '水'));
});

test('真实v43第三稿使用原001卡重新验：资源越权被抓，过程否定不再冒充全场安全结论', async () => {
  const base = new URL('../../artifacts/gameplay-validation/located-illustrated-v43-20261107/', import.meta.url);
  const card = JSON.parse(await readFile(new URL('001-scene_card.json', base), 'utf8')).sceneCard;
  const narrative = JSON.parse(await readFile(new URL('024-model_response.json', base), 'utf8')).response;
  const quality = validateSimplifiedSceneQuality({ narrative }, { sceneCard: card, actionText: card.action });
  const details = quality.errors.flatMap(issue => issue.unsupportedDetails ?? []);
  assert.ok(details.some(issue => issue.claim?.target === '食物'));
  assert.ok(details.some(issue => issue.claim?.target === '面包'));
  assert.ok(details.some(issue => issue.claim?.target === '水'));
  assert.equal(details.some(issue => issue.claim?.target === '危险' && issue.evidence.includes('演变成')), false);
  assert.equal(quality.valid, false, 'other actual defects remain; this is not a literary approval');
});
