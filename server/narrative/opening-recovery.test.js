import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { reflowFirstEntryOpening, generateSceneWithSceneCard } from './scene-generator.js';
import { compactOpeningMemory, inspectCharacterMemories, LIVE_CHARACTER_MEMORY_POLICY } from './character-memory.js';
import { findNarrativeActionViolations } from './action-authority.js';
import { validateSourceSemanticReviewReceipt } from './source-semantic-review.js';
import { startRunStreaming } from '../story.js';
import { normalizeRuntimeLevel } from '../level-enhancer.js';
import { GenerationBudget, WEB_ADAPTIVE_REVIEW_LIMITS, spendGenerationBudget, withGenerationBudget } from '../generation-budget.js';

const json = async file => JSON.parse(await readFile(new URL(file, import.meta.url), 'utf8'));
const recorded = () => json('../../artifacts/text-validation/replay-2026-11-27T09-32-02-984Z-level-c-344-4e76d340-f5fa-4953-a2ef-5af6756e19c4.json');
const archive = () => json('../../data/primary-source-archive-v1/level-c-344/d3abc1c2601f2c600bda42ba0128990c52521a496b1fae29631d8874d96e8e59.json');
const courtyardReplay = () => json('../../artifacts/text-validation/replay-2026-11-27T10-06-50-619Z-level-c-28-1-42f2f133-ed6b-452e-90de-cb1bf90dedc4.json');
const courtyardArchive = () => json('../../data/primary-source-archive-v1/level-c-28-1/1c3d6cde0d1ff7dc6e64e34fba4238e06388f0e37d1e721f5ad0b41e08063a8b.json');
const card = { isFirstEntry: true, protagonist: { memoryPolicy: LIVE_CHARACTER_MEMORY_POLICY } };
const han = text => text.match(/\p{Script=Han}/gu)?.length ?? 0;

test('实际消防楼梯初稿：保留切入前与现场的段界，只裁一篇过长往事，原现场字节不变', async () => {
  const input = await recorded();
  const original = input.drafts[0].paragraphs.join('\n\n');
  const before = inspectCharacterMemories(original, card.protagonist);
  assert.match(before.errors[0].message, /169汉字/u);
  assert.equal(reflowFirstEntryOpening(original, true), original);
  const edited = compactOpeningMemory(original, card);
  const after = inspectCharacterMemories(edited, card.protagonist);
  assert.equal(after.errors.length, 0);
  assert.equal(after.episodes.length, 1);
  assert.ok(han(after.episodes[0].text) <= 140);
  assert.equal(edited.slice(edited.indexOf('\n\n')), original.slice(original.indexOf('\n\n')));
  assert.ok(han(edited) >= 620 && han(edited) >= han(original) * 0.9);
  assert.equal(compactOpeningMemory(original, { ...card, isFirstEntry: false }), original);
  const mixed = original.replace('\n\n', '此刻我握住栏杆。\n\n');
  assert.equal(compactOpeningMemory(mixed, card), mixed, 'cannot eat actual contact by trimming a mixed paragraph');
  const short = input.drafts[0].paragraphs.slice(0, 2).join('\n\n');
  assert.equal(compactOpeningMemory(short, card), short, 'length stays a hard gate');
});

test('真实观察句：没有物件随行不是移动，手电点亮和网络实测仍必须经行动授权', async () => {
  const { drafts, actionAuthority } = await recorded();
  const body = drafts[0].paragraphs.join('\n\n');
  const issues = findNarrativeActionViolations(body, actionAuthority);
  assert.ok(!issues.some(row => row.code === 'unauthorized_relocation'));
  const actual = issues.find(row => row.code === 'unchosen_device_operation');
  assert.deepEqual(actual.details, ['手电的光束刚亮起', '信号微弱又断续']);
  for (const negative of ['那些通勤物件并未跟着我来到这里。', '我没有开手电筒。', '我只是想打开手电筒。',
    '走廊的感应灯突然亮起。', '手电的光束仍照在墙上。', '我在心里设想连一连网。']) {
    assert.deepEqual(findNarrativeActionViolations(negative, actionAuthority), [], negative);
  }
  for (const action of ['我把头灯重新点亮。', '我试着在手机上连了一下网络。', '我点亮手电筒。']) {
    assert.ok(findNarrativeActionViolations(action, actionAuthority).some(row => row.code === 'unchosen_device_operation'), action);
  }
  const travel = '那些通勤物件并未跟着我来到这里，随后我走进了门厅。';
  assert.ok(findNarrativeActionViolations(travel, actionAuthority).some(row => row.code === 'unauthorized_relocation'));
  assert.deepEqual(findNarrativeActionViolations('手电筒的光束刚亮起。', { ...actionAuthority, capabilityIds: ['portable-light'] }), []);
});

test('保留消防楼梯真实材料和审稿记录，生产生成接线不接受曾漏掉实测行为的旧修订', async t => {
  const [input, page] = await Promise.all([recorded(), archive()]);
  const seen = []; let offered = null; let completion = 0;
  t.mock.method(globalThis, 'fetch', () => { throw new Error('OFFLINE_REPLAY_ONLY'); });
  const budget = new GenerationBudget({ limits: WEB_ADAPTIVE_REVIEW_LIMITS });
  await assert.rejects(withGenerationBudget(budget, () => startRunStreaming((event, payload) => {
    if (event === 'meta') assert.equal(payload.currentLevel.slug, input.slug);
    if (event === 'complete') completion++;
  }, { recordMemory: false, openingLevelProvider: async () => ({ ...normalizeRuntimeLevel(page.level), gallery: [] }),
    sceneGenerator: args => generateSceneWithSceneCard({ ...args, singleDraft: true, shortSentenceReview: true,
      onDiagnostic: event => { if (event.stage === 'draft_inspection') offered = event; },
      modelComplete: async task => {
        const call = seen.length + 1; seen.push(task.reviewStage || 'writer');
        spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp');
        if (call === 1) {
          assert.match(task.user, /消防楼梯|感应式电灯/u);
          assert.doesNotMatch(task.user, /发光工具在.*可见度|Wi-Fi信号表现得非常不稳定/u);
          return input.drafts[0].paragraphs.join('\n\n');
        }
        if (call === 2) {
          assert.equal(task.reviewStage, 'source-semantic');
          assert.match(task.user, /可见度|Wi-Fi/u, 'the writer projection does not erase the archival facts from review');
          return input.reviewResponses[0].response;
        }
        assert.equal(call, 3);
        assert.match(task.user, /手电的光束刚亮起/u);
        assert.match(task.user, /信号微弱又断续/u);
        return input.drafts[1]; // real old patch missed both newly localized operations
      } }) })), error => error.code === 'SCENE_TEXT_HARD_FAILURE');
  assert.equal(completion, 0);
  assert.deepEqual(seen, ['writer', 'source-semantic', 'writer']);
  assert.ok(offered.quality.errors.some(row => row.code === 'unchosen_device_operation'));
  assert.ok(!offered.quality.errors.some(row => ['character_memory_scope', 'unauthorized_relocation'].includes(row.code)));
  assert.ok(!offered.quality.errors.some(row => row.unsupportedDetails?.some(detail => detail.fragment === '屏幕')));
});

test('C-28.1 实稿：本人的膝盖不是现场物体，句中后续触物和走动仍拦截', async () => {
  const { actionAuthority } = await courtyardReplay();
  assert.deepEqual(findNarrativeActionViolations('我扶着膝盖在原地站了几秒，才抬眼看向四周。', actionAuthority), []);
  for (const clause of ['我扶着栏杆在原地站了几秒。', '我扶着膝盖在原地站了几秒然后敲了两下墙。']) {
    assert.ok(findNarrativeActionViolations(clause, actionAuthority).some(row => row.code === 'unchosen_contact_action'), clause);
  }
  assert.ok(findNarrativeActionViolations('我扶着膝盖在原地站了几秒就走进了走廊。', actionAuthority)
    .some(row => row.code === 'unauthorized_relocation'));
});

test('真实庭院失败重放：写作不带室内和旧事件；超时仍沿用同一范围，不放行空审稿或坏稿', async t => {
  const [input, page] = await Promise.all([courtyardReplay(), courtyardArchive()]);
  const original = input.drafts[0].paragraphs.join('\n\n');
  const tasks = [], diagnostics = [], published = [];
  t.mock.method(globalThis, 'fetch', () => { throw new Error('OFFLINE_REPLAY_ONLY'); });
  const budget = new GenerationBudget({ limits: WEB_ADAPTIVE_REVIEW_LIMITS });
  await assert.rejects(withGenerationBudget(budget, () => startRunStreaming((event, value) => {
    if (event === 'meta') assert.equal(value.currentLevel.slug, input.slug);
    if (['narrative', 'images', 'complete'].includes(event)) published.push(event);
  }, { recordMemory: false, openingLevelProvider: async () => ({ ...normalizeRuntimeLevel(page.level), gallery: [] }),
    sceneGenerator: args => generateSceneWithSceneCard({ ...args, singleDraft: true, shortSentenceReview: true,
      onDiagnostic: event => diagnostics.push(event),
      modelComplete: async task => {
        spendGenerationBudget('textCalls', task.signal); spendGenerationBudget('textHttp', task.signal);
        tasks.push(task);
        if (tasks.length === 1) {
          assert.match(task.user, /场景范围：庭院.*儿童的娱乐设施.*失真/su);
          assert.doesNotMatch(task.user, /卧室|黑板|说话声|梦魇事件|少量轻微有害实体|3000公里/u);
          return original;
        }
        if (tasks.length === 2) {
          assert.equal(task.reviewStage, 'source-semantic');
          assert.match(task.user, /"role":"historical-record"/u, 'review can see history, explicitly marked non-current');
          assert.match(task.user, /"role":"location-knowledge"/u);
          return input.reviewResponses[0].response; // captured incorrect empty approval, not a real new response
        }
        if (tasks.length === 3) {
          assert.match(task.user, /黑板|秋千|微风/u);
          throw Object.assign(new Error('source_semantic_repair_timeout'), { code: 'SCENE_MODEL_TIMEOUT' });
        }
        assert.equal(tasks.length, 4);
        assert.equal(task.writingStage, 'recomposition');
        assert.match(task.user, /场景范围：庭院.*失真/su);
        assert.doesNotMatch(task.user, /卧室|黑板|秋千|说话声|梦魇事件/u);
        return original; // a bad recovery result must not draw images or get publication approval
      } }) })), error => error.code === 'SCENE_TEXT_HARD_FAILURE');
  const initial = diagnostics.find(row => row.stage === 'draft_inspection');
  assert.ok(initial?.quality.errors.some(row => row.unsupportedDetails?.some(detail => detail.fragment === '黑板')));
  assert.ok(initial?.quality.errors.some(row => row.unsupportedDetails?.some(detail => detail.fragment === '秋千')));
  assert.ok(!initial?.quality.errors.some(row => row.code === 'unchosen_contact_action'));
  assert.equal(diagnostics.filter(row => row.stage === 'reviewed_edit_timed_out').length, 1);
  assert.deepEqual(published, []);
  assert.deepEqual(budget.used, { textCalls: 4, textHttp: 4, imageHttp: 0, visionHttp: 0 });
});

test('隔离庭院回放：一次超时后取回长稿，完整复核实际替换稿才输出正文', async t => {
  const [input, page] = await Promise.all([courtyardReplay(), courtyardArchive()]);
  const original = input.drafts[0].paragraphs.join('\n\n');
  // A transport response fixture, never an available story or a fallback in
  // the app. Use the real archive and action for all local publication gates.
  const repaired = [
    '我头一个念头竟不是找路，而是觉得这地方大概不该让人等太久。庭院和那座建筑看起来实在寻常，像是为了替谁照看一群孩子才摆在这里的。我差点就因为这点眼熟松了口气。',
    '那些供孩子玩耍的设施摆在院中，一眼就能看出是给什么人预备的。我倒成了那个多出来的大人。这么大一座建筑，放在平常也不过是一处办事或等人的地方；站在它跟前，我居然习惯性地觉得别人也许正在等我。',
    '切入前有一阵，我每周五都替我姐去接外甥。头一次迟到，他不肯说等了多久，只问我是不是每次都要最后一个来。我说下周我第一个到。他考虑了一路才同意，那副公事公办的样子比我老板可怕多了。',
    '眼前的建筑本不该叫我有这种错觉。我不是来接人的，也没有谁托付过我什么。可看到那些设施，第一反应还是给自己找个能说得过去的角色，好像事情一旦有了名目，剩下的就都好办。',
    '要是这一切真像过去那么简单就好了。那座建筑好端端挨着院子，整体却透出一点走样。奇怪的是，我最早注意到的不是哪里错了，而是自己一直在把它看成一个熟悉的地方。仿佛只要承认见过类似的布局，眼睛里那点说不通的东西就该由我负责解释。',
    '这次我没有那么急着替它找理由。平常做错判断，无非是多等半个钟头，或是被一个小孩追问到第二周。眼下两件事却得分开：这地方看起来为孩子准备过，不等于我明白它是怎样一处地方。把它们混在一起，得到的只是自己愿意听的答案。',
    '其实我有一句话一直说不出口：我愿意它只是个寻常的院子。我不是非得遇到什么异样才承认害怕，也不需要怪罪这里的谁。我只是忽然懂了，若所有东西都得有个解释，我最先挑中的往往是能哄我安下心的那个。',
    '我又看了一眼院里那些给孩子留的位置。孩子才不该为了等谁，把一处地方看得那么仔细。有些地方在我心里只有一个意思：等一会儿，自会有人来。可此刻让我看不下去的，正是它依旧长着一副让人愿意等下去的样子。',
  ].join('\n\n');
  assert.ok(han(repaired) >= 620);
  const steps = []; const events = []; let generated; let submitted;
  t.mock.method(globalThis, 'fetch', () => { throw new Error('OFFLINE_REPLAY_ONLY'); });
  const budget = new GenerationBudget({ limits: WEB_ADAPTIVE_REVIEW_LIMITS });
  await withGenerationBudget(budget, () => startRunStreaming((event, payload) => {
    if (event === 'complete') events.push(payload);
  }, { recordMemory: false, openingLevelProvider: async () => ({ ...normalizeRuntimeLevel(page.level), gallery: [] }),
    sceneGenerator: async args => {
      generated = await generateSceneWithSceneCard({ ...args, singleDraft: true, shortSentenceReview: true,
        onDiagnostic: event => { if (event.stage === 'repair_inspection') {
          assert.deepEqual(event.quality.errors, [], 'the local gates must accept the replacement, not the archived draft');
        } },
        modelComplete: async task => {
          spendGenerationBudget('textCalls', task.signal); spendGenerationBudget('textHttp', task.signal);
          steps.push(task.reviewStage || task.writingStage || 'writer');
          switch (steps.length) {
            case 1: return original;
            case 2: return input.reviewResponses[0].response;
            case 3: throw Object.assign(new Error('source_semantic_repair_timeout'), { code: 'SCENE_MODEL_TIMEOUT' });
            case 4: return repaired;
            case 5: {
              submitted = task.user.split('待核正文全文：\n').at(-1).replace(/\[T\d+\]/gu, '');
              return { issues: [] }; // no prior memories, so no old/new decision is requested
            }
            default: assert.fail('no fourth writer or additional review');
          }
        } });
      return generated;
    } }));
  assert.deepEqual(steps, ['writer', 'source-semantic', 'writer', 'recomposition', 'source-semantic']);
  assert.equal(events.length, 1);
  const delivered = events[0].currentScene.narrative;
  // Editorial reflow may move a paragraph break before review. The complete
  // text actually reviewed and emitted must be identical, not merely a hash
  // of the model's pre-format reply.
  assert.equal(delivered.replace(/\s+/gu, ''), repaired.replace(/\s+/gu, ''));
  assert.equal(submitted, delivered);
  assert.equal(validateSourceSemanticReviewReceipt(generated._sourceSemanticReceipt, generated._sceneCard, delivered).valid, true);
  assert.equal(validateSourceSemanticReviewReceipt(generated._sourceSemanticReceipt, generated._sceneCard, original).valid, false);
  assert.deepEqual(budget.used, { textCalls: 5, textHttp: 5, imageHttp: 0, visionHttp: 0 });
});
