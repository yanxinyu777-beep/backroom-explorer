import test from 'node:test';
import assert from 'node:assert/strict';
import { ENTRY_OBSERVATION_ACTION } from './entry-scene.js';
import { buildSceneCardFromContext } from '../adapters/scene-card-adapter.js';
import { readFile } from 'node:fs/promises';

test('入场呈现环境，不自动执行层级建议中的移动、触碰或画记号', () => {
  for (const proposed of ['沿着海岸向前移动', '触摸墙面', '用纸片留下记号']) {
    const card = buildSceneCardFromContext({ level: { slug: 'level-entry', summary: ['砖墙与水泥地完全崭新。房间由门和走廊连接。'], openingActions: [proposed] },
      actionText: ENTRY_OBSERVATION_ACTION, context: { inventory: ['杏仁水'], isContinuation: false, levelTurn: 0 } });
    assert.equal(card.action, ENTRY_OBSERVATION_ACTION);
    assert.equal(card.actionResolution.actionKind, 'observe');
    assert.equal(card.actionResolution.authorized, true);
    assert.equal(card.narrativeActionAuthority.canRelocate, false);
    assert.deepEqual(card.actionResolution.capabilityIds, []);
    assert.deepEqual(card.narrativeActionAuthority.activeItems, []);
    assert.deepEqual(card.authorizedEffects, { hp: 0, sanity: 0, energy: 0, hydration: 0 });
  }
});

test('普通开始、流式开始与换层入口共用入场契约，不按单一层级特判', async () => {
  const source = await readFile(new URL('../story.js', import.meta.url), 'utf8');
  // Actual normal/streaming starts and pending entries are executed against
  // fixed real sources by entry-authority.test.js. This check only guards
  // the old structural bug, not a particular temporary variable name/count.
  assert.match(source, /import\s*\{[^}]*ENTRY_OBSERVATION_ACTION[^}]*isEntryObservation[^}]*\}\s*from '\.\/domain\/entry-scene\.js'/u);
  assert.doesNotMatch(source,
    /(?:const|let)\s+(?:openingAction|actionText|nextOpeningAction)\s*=\s*[^;\n]{0,120}(?:level|nextLevel)\.openingActions/u);
});
