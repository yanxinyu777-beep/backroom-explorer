import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { compileRoomBlueprint, verifyBlueprintBinding } from '../experiments/local-scene-sample/room-blueprint.js';
import { buildRoomWorld } from '../experiments/local-scene-sample/room-builder.js';
import { primarySourceContentHash } from '../server/primary-source-archive.js';
import { SOURCE_TURN_PROJECTION_VERSION } from '../server/source-turn-scope.js';

async function realArchive(key) {
  const p = JSON.parse(await readFile(`data/primary-source-archive-v1/${key}/current.json`, 'utf8'));
  return JSON.parse(await readFile(`data/primary-source-archive-v1/${key}/${p.sourceHash}.json`, 'utf8'));
}
test('two distinct real primary sources compile from current observations, never a level-specific fallback', async () => {
  const [bath, maze] = await Promise.all(['level-c-770', 'level-0'].map(realArchive));
  const a = compileRoomBlueprint(bath), b = compileRoomBlueprint(maze);
  assert.equal(a.family, 'white-ceramic-bathroom'); assert.equal(b.family, 'partitioned-paper-rooms');
  assert.equal(a.dimensions.sourceArea, 11); assert.equal(b.dimensions.sourceArea, null);
  for (const [blueprint, archive] of [[a, bath], [b, maze]]) {
    assert.equal(blueprint.source.canon, 'wikidot'); assert.equal(blueprint.source.sourceId, 'wikidot-cn');
    assert.ok(verifyBlueprintBinding(blueprint, { archive }));
    assert.equal(blueprint.binding.approvedGameText, false); assert.equal(blueprint.grantsImageApproval, false);
    for (const row of blueprint.source.evidence) {
      const original = archive.level.loreSource.entries[row.sourceRef.entryIndex];
      assert.equal(row.evidence, original.text); assert.ok(original.text.includes(row.text));
    }
    const world = buildRoomWorld(blueprint, { archive }); assert.equal(world.recipe.cameras.length, 3);
    assert.ok(world.objects.length > 0 && world.objects.length <= 128); assert.ok(Object.isFrozen(world));
  }
  assert.ok(buildRoomWorld(a, { archive: bath }).objects.some(o => o.name === 'bath'));
  assert.ok(!buildRoomWorld(b, { archive: maze }).objects.some(o => /bath|basin|bottle|cabinet|condensation/u.test(o.name)));
});
test('room families are determined by source properties rather than slug names', async () => {
  const renamed = structuredClone(await realArchive('level-c-770'));
  renamed.key = renamed.level.slug = 'level-c-9998';
  renamed.level.loreSource.url = 'https://backrooms-wiki-cn.wikidot.com/level-c-9998';
  renamed.sourceHash = primarySourceContentHash(renamed.level);
  assert.equal(compileRoomBlueprint(renamed).family, 'white-ceramic-bathroom');
});
test('partial, foreign-canon and modified originals cannot be compiled', async () => {
  const original = await realArchive('level-0');
  const foreign = structuredClone(original); foreign.canon = 'fandom';
  const partial = structuredClone(original); partial.level.loreSource.truncated = true;
  const altered = structuredClone(original); altered.level.loreSource.entries[9].text += '有一面镜子。';
  for (const record of [foreign, partial, altered]) assert.throws(() => compileRoomBlueprint(record), { code: 'SCENE_BLUEPRINT_SOURCE_INVALID' });
});
test('new text, phase, scope or a claim of production approval invalidates the blueprint binding', async () => {
  const source = await realArchive('level-c-770'), b = compileRoomBlueprint(source);
  assert.throws(() => verifyBlueprintBinding(b, { archive: source, caption: b.binding.caption + '我向墙边走。' }), { code: 'SCENE_BLUEPRINT_BINDING_CHANGED' });
  assert.throws(() => compileRoomBlueprint(source, { phase: 'bathing' }), { code: 'SCENE_BLUEPRINT_PHASE_UNSUPPORTED' });
  assert.throws(() => compileRoomBlueprint(source, { captionRole: 'approved-game-text' }), { code: 'SCENE_BLUEPRINT_PRODUCTION_NOT_ENABLED' });
  const altered = structuredClone(b); altered.scope.location = '别处';
  assert.throws(() => verifyBlueprintBinding(altered, { archive: source }), { code: 'SCENE_BLUEPRINT_BINDING_CHANGED' });
});
test('not-triggered red paper, stair illusions and another family furnishings are never placed into ordinary rooms', async () => {
  const source = await realArchive('level-0');
  for (const caption of ['我站在红色墙纸的房间里。', '楼梯通向洗手台与浴缸。', '办公桌摆在镜子旁边。'])
    assert.throws(() => compileRoomBlueprint(source, { caption }), { code: 'SCENE_BLUEPRINT_CONTENT_UNSUPPORTED' });
  const blueprint = compileRoomBlueprint(source);
  assert.equal(blueprint.phase, 'ordinary-room'); assert.ok(!blueprint.source.evidence.some(row => /红色墙纸|幻觉/u.test(row.text)));
});
test('unsupported real source does not quietly receive a bathroom snapshot', async () => {
  const source = await realArchive('level-c-1235');
  assert.throws(() => compileRoomBlueprint(source), { code: 'SCENE_BLUEPRINT_UNSUPPORTED_SOURCE' });
});

test('a bathroom family cannot borrow the fixture kit supplies/cupboard/condensation law from another source', async () => {
  const archive = await realArchive('level-c-770');
  const proven = compileRoomBlueprint(archive);
  for (const feature of ['wash-supplies', 'closed-cupboard', 'condensation-law', 'permanent-tile-mist'])
    assert.ok(proven.source.evidence.some(row => row.feature === feature));
  assert.equal(proven.artState.grantsPlayerConditionActivation, false);
  assert.equal(proven.sourceProjectionVersion, SOURCE_TURN_PROJECTION_VERSION);
  const mist = proven.source.evidence.find(row => row.feature === 'permanent-tile-mist');
  const original = archive.level.loreSource.entries[mist.sourceRef.entryIndex].text;
  assert.equal(original.slice(mist.sourceRef.charStart, mist.sourceRef.charEnd), mist.text);
  for (const variant of ['no-cupboard', 'no-wash-supplies', 'no-condensation-law']) {
    // Intentionally modified source protocol fixtures, not real wiki pages.
    const changed = structuredClone(archive);
    if (variant === 'no-cupboard') changed.level.loreSource.entries[11].text = '在沐浴前，可以留在卫生间休息。';
    if (variant === 'no-wash-supplies') changed.level.loreSource.entries[9].text = changed.level.loreSource.entries[9].text.replaceAll('沐浴露和洗发水', '器具');
    if (variant === 'no-condensation-law') changed.level.loreSource.entries[9].text = changed.level.loreSource.entries[9].text.replace('无论何时，瓷砖上都覆满一层稀薄的水雾，倘若房间的湿度过大，雾汽则以小水珠的形式凝结。', '瓷砖保持光洁。');
    changed.sourceHash = primarySourceContentHash(changed.level);
    assert.throws(() => compileRoomBlueprint(changed), { code: 'SCENE_BLUEPRINT_KIT_UNSUPPORTED' }, variant);
  }
});

test('a different retained paragraph humidity rule cannot donate droplets to the current thin-mist tiles', async () => {
  const archive = structuredClone(await realArchive('level-c-770'));
  const condition = '倘若房间的湿度过大，雾汽则以小水珠的形式凝结。';
  assert.ok(archive.level.loreSource.entries[9].text.includes(condition));
  archive.level.loreSource.entries[9].text = archive.level.loreSource.entries[9].text.replace(condition, '');
  archive.level.loreSource.entries.push({ ...archive.level.loreSource.entries[9], text: condition });
  archive.sourceHash = primarySourceContentHash(archive.level);
  assert.throws(() => compileRoomBlueprint(archive), { code: 'SCENE_BLUEPRINT_KIT_UNSUPPORTED' });
});
test('negated, remembered and untriggered captions are not positive current props or phase activation', async () => {
  const bath = await realArchive('level-c-770'), maze = await realArchive('level-0');
  assert.ok(compileRoomBlueprint(bath, { caption: '眼前的浴缸尚未注水，白光照着瓷砖。' }));
  assert.ok(compileRoomBlueprint(maze, { caption: '房间没有红色墙纸，也没有办公桌。' }));
  assert.ok(compileRoomBlueprint(maze, { caption: '我想起现实里的办公桌和窗户。\n\n眼前是泛黄墙纸。' }));
  assert.throws(() => buildRoomWorld(compileRoomBlueprint(bath)), /ARCHIVE_REQUIRED/u);
});
