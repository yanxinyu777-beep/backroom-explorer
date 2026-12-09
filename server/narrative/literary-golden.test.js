import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildNarrativeActionAuthority } from './action-authority.js';
import { validateSimplifiedSceneQuality } from './simplified-quality.js';

test('完整真实98分误放行稿：正式质量入口必须拒绝观察中的越权移动', () => {
  const fixture = JSON.parse(readFileSync(new URL('../../test/fixtures/literary-false-pass.json', import.meta.url), 'utf8'));
  const result = validateSimplifiedSceneQuality({ narrative: fixture.narrative, situation: '' }, {
    sceneCard: { action: fixture.actionText, narrativeActionAuthority: buildNarrativeActionAuthority({ authorized: true, actionKind: 'observe' }), levelFacts: { allowedFacts: [] } },
  });
  assert.equal(result.valid, false);
  const movement = result.errors.find(({ code }) => code === 'unauthorized_relocation');
  assert.ok(movement);
  assert.ok(movement.details.length >= 3);
});
