import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalLevelReference, levelIdentifierKey, LEVEL_REFERENCE_PATTERN_SOURCE, LEVEL_SLUG_PATTERN } from '../server/level-identity.js';
import { sanitizeRuntimeFact } from '../server/runtime-fact-contract.js';

test('完整数字/字母亚层号归一，不能把自己的字母亚层截作异层', () => {
  for (const [label, slug] of [['Level C-30.k', 'level-c-30.k'], ['LevelC30.K', 'level-c-30.k'],
    ['Level 405.1', 'level-405.1'], ['Level C-87.2.a', 'level-c-87.2.a']]) {
    assert.equal(canonicalLevelReference(label), slug);
    assert.equal(LEVEL_SLUG_PATTERN.test(slug), true);
    assert.deepEqual(label.match(new RegExp(LEVEL_REFERENCE_PATTERN_SOURCE, 'giu')), [label]);
    assert.ok(sanitizeRuntimeFact(`${label}是由蓝色沙砾覆盖的沙漠。`, { kind: 'narrative', currentSlug: slug }));
  }
  assert.equal(sanitizeRuntimeFact('Level C-30.k是由蓝色沙砾覆盖的沙漠。', { kind: 'narrative', currentSlug: 'level-c-30' }), '');
  assert.equal(levelIdentifierKey('Level C-30.k'), levelIdentifierKey('level-c-30-k'));
  assert.ok(sanitizeRuntimeFact('Level C-30.k是由蓝色沙砾覆盖的沙漠。', { kind: 'narrative', currentSlug: 'level-c-30-k' }));
  for (const slug of ['level-c-30.k/../../secret', 'level-0?foo', 'level-0.']) assert.equal(LEVEL_SLUG_PATTERN.test(slug), false);
});
