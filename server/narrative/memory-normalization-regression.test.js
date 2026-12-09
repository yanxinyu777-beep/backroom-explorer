import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { deterministicallyRepairScene } from './scene-generator.js';
import { currentNarrativeText } from './memory-marker.js';

test('隐式办公楼回忆原样保留且可识别，不合成标记或挪给现场', () => {
  const memory = '凌晨的写字楼里，我喝完纸杯咖啡，清洁车从走廊另一端推来。出口牌照着离开的方向。';
  const raw = ['我望向黎明中的砖墙。', '空气凉，光线昏暗。', '走廊延伸到远处，出口的方向没有变化。', memory, '眼前的墙仍是砖墙。'].join('\n\n');
  const normalized = deterministicallyRepairScene({ narrative: raw }, {
    preserveAuthoredMemory: true, protagonist: { memoryCue: `记忆底稿：${memory}；只用这些细节成段` },
  }).narrative;
  assert.ok(normalized.includes(memory));
  assert.equal(normalized.includes(`我想起${memory}`), false);
  assert.ok(normalized.includes('走廊延伸到远处，出口的方向没有变化。'));
  assert.equal((normalized.match(/清洁车/gu) || []).length, 1);
  const current = currentNarrativeText(normalized, memory);
  assert.doesNotMatch(current, /清洁车|纸杯咖啡|出口牌/u);
  assert.match(current, /眼前的墙仍是砖墙/u);
});

test('真实两块草稿不因当前任务想起误判而删掉茶水间记忆或断开温水照应', async () => {
  const recorded = JSON.parse(await readFile(new URL('../../artifacts/text-validation/2026-10-02T13-59-26-557Z-level-37.json', import.meta.url), 'utf8'));
  const raw = [...recorded.drafts[0].paragraphs, ...recorded.drafts[1].paragraphs].join('\n\n');
  const card = { isFirstEntry: true, preserveAuthoredMemory: true,
    protagonist: { memoryCue: '记忆底稿：公司茶水间里，饮水机迟钝地加热，玻璃杯壁慢慢凝起水汽。红灯迟迟不肯变绿，隔壁同事抱怨加班，我只盼接满水就回到工位；只用这些细节成段' },
    levelFacts: recorded.inputFacts, developmentFacts: recorded.developmentFacts,
  };
  const normalized = deterministicallyRepairScene({ narrative: raw }, card).narrative;
  assert.equal(raw.match(/\p{Script=Han}/gu).length, 467);
  assert.equal(normalized.replace(/\s/gu, ''), raw.replace(/\s/gu, ''));
  const paragraphs = normalized.split(/\n\n/u);
  assert.ok(paragraphs[2].includes('让我想起仍需辨认路线'));
  assert.ok(paragraphs[4].includes('公司茶水间'));
  assert.ok(paragraphs[4].includes('我却不能把它当成那杯温水'));
});
