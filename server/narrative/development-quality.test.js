import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { findDevelopmentIssues } from './development-quality.js';
import { validateSimplifiedSceneQuality } from './simplified-quality.js';

test('同义谨慎不靠重复名词也能识别，单次迟疑不拦截', () => {
  const paragraphs = ['我看着柜台。', '货架上摆着食物。', '猜测填不上疑问。', '未知里还有隐患。', '缺少实证，无法做出决定。'];
  assert.ok(findDevelopmentIssues(paragraphs.join('\n\n')).some(({ code }) => code === 'cognitive_reassurance_loop'));
  assert.equal(findDevelopmentIssues(paragraphs.slice(0, 3).join('\n\n')).length, 0);
});

test('新证据造成连续迟疑不视为原地打转', () => {
  const facts = ['柜台上有裂纹。', '门锁已经生锈。', '货架上摆着食物。'];
  const text = ['我推开门。', '灯还亮着。', '柜台裂纹让我拿不准，猜测还没停。', '门锁生锈，疑问又带出隐患。', '货架食物引起猜测，也难免谨慎。'].join('\n\n');
  assert.equal(findDevelopmentIssues(text, facts).length, 0);
});

test('黑暗亮处微光换词铺满五段仍是同一视觉材料复读', () => {
  const text = [
    '黑暗吞掉远处边缘。',
    '亮处只剩几道轮廓。',
    '微光把墙面切开。',
    '照明落在近处地面。',
    '阴影又压住走道。',
    '最后只听见水声。',
  ].join('\n\n');
  assert.ok(findDevelopmentIssues(text).some(({ code }) => code === 'semantic_evidence_repetition'));
});

test('实测自动96分稿识别报告腔和重复心理结论', async () => {
  const sample = JSON.parse(await readFile(new URL('../../artifacts/text-validation/2026-09-13T10-56-27-810Z-level-189.json', import.meta.url), 'utf8'));
  const issues = validateSimplifiedSceneQuality({ narrative: sample.narrative }, {}).errors;
  assert.ok(issues.some(({ code }) => code === 'narrative_report_voice'));
  assert.ok(issues.some(({ code }) => code === 'cognitive_reassurance_loop'));
});

test('同一往事反复铺陈会触发修订，换成不同往事不误报重复', () => {
  const prefix = ['我看着柜台。', '货架上摆着食物。', '出口仍然开着。'];
  const memory = '想起故乡的厨房，母亲摆好饭碗，热汤冒着白汽。';
  assert.ok(findDevelopmentIssues([...prefix, memory, `曾经故乡的厨房里，母亲把饭碗和热汤放在桌上，白汽缓缓散去。`].join('\n\n')).some(({ code }) => code === 'memory_repetition'));
  assert.ok(!findDevelopmentIssues([...prefix, memory, '回忆起学校的操场，老师吹响哨子，同学冲过终点。'].join('\n\n')).some(({ code }) => code === 'memory_repetition'));
});

test('换说法反复宣布无变化无结论，仍按语义停滞拒绝', () => {
  const text = [
    '铁环钉在木柱上。',
    '绳子从环口垂下。',
    '我还分辨不出它为何松着，没有答案。',
    '画面没有变化，依旧无从判断。',
    '再看也没有新线索，更没有什么差别。',
    '木桩露出云面的部分笔直。',
  ].join('\n\n');
  assert.ok(findDevelopmentIssues(text).some(({ code }) => code === 'semantic_stagnation_loop'));
});

test('稳定结论换成扎实、踏实和不会脱位也不能跨段复述', () => {
  const text = [
    '铁环稳稳贴在柱侧。',
    '绳头扣得扎实。',
    '木桩露出云面的部分笔直。',
    '连接处不会突然脱位。',
    '这份稳当让人心里踏实。',
  ].join('\n\n');
  assert.ok(findDevelopmentIssues(text).some(({ code }) => code === 'semantic_conclusion_repetition'));
});

test('踏实与安稳属于同一个结论，换同义词不能躲过跨段检查', () => {
  const text = [
    '铁环从木柱侧面露出来。',
    '三十步的桥不长，这一眼却带来一点踏实。',
    '绳子垂在桥面上方。',
    '这份松弛又让人心里踏实。',
    '云流得慢，我只觉得安稳。',
  ].join('\n\n');
  assert.ok(findDevelopmentIssues(text).some(({ code }) => code === 'semantic_conclusion_repetition'));
});

test('可靠与安稳同样是重复的稳定结论', () => {
  const text = [
    '木柱露在云面上。',
    '第一处连接让我觉得可靠。',
    '绳子垂向码头。',
    '第二处铁环仍显得可靠。',
    '桥栏带来一点安稳。',
  ].join('\n\n');
  assert.ok(findDevelopmentIssues(text).some(({ code }) => code === 'semantic_conclusion_repetition'));
});

test('两段重复展开同一组来源事实会被识别，不依赖完全相同的句子', () => {
  const facts = ['栈桥从亭子往回延伸三十步，宽木板纵向拼接，木桩笔直插进云层，露出云面的部分没有偏斜。'];
  const text = [
    '开头只有一片白光。',
    '栈桥从亭子往回延伸三十步，宽木板纵向拼接，木桩笔直插进云层。',
    '铁环中穿着绳子。',
    '从另一句里再说一遍，三十步栈桥由宽木板纵向拼接，云层中的木桩依旧笔直。',
    '绳的另一端系在木桩上。',
  ].join('\n\n');
  assert.ok(findDevelopmentIssues(text, facts).some(({ code }) => code === 'semantic_evidence_repetition'));
});

test('写水下柱子时带到水面语境，不误判为重复水体事实', () => {
  const facts = ['整个层级中流淌着微波起伏的温水。', '某些区域有柱子从水下伸出，数量很多。'];
  const text = [
    '短促的白光落下来。',
    '温水在各个房间里微微起伏，把走廊连成一片。',
    '近处没有别的颜色。',
    '柱子从水下接连伸出，温水的起伏遮住了较远的轮廓。',
    '记忆只停了一瞬。',
  ].join('\n\n');
  assert.equal(findDevelopmentIssues(text, facts).some(({ code }) => code === 'semantic_fact_restatement'), false);
});

test('用同义词让五段都围着同一水体仍属于证据复读', () => {
  const text = [
    '水池的边缘在光里发白。', '池水越过瓷砖向前延伸。', '水面上的涟漪始终没有停。',
    '温水在远处的房间里起伏。', '池沿留下一条过分整齐的线。', '柱子从更远的暗处升起。', '我记得杯壁上的雾。',
  ].join('\n\n');
  assert.ok(findDevelopmentIssues(text, ['这里有温水、水池和水面涟漪。', '水下有柱子。'])
    .some(({ code }) => code === 'semantic_evidence_repetition'));
});

test('同一段用三句展开分配到的声音事实不冒充跨段复读', () => {
  const text = ['光落下来。', '噪音突然减小。脚步声变得清楚。回声也从走廊里消失了。', '我看见走廊。', '记忆短暂掠过。', '灯光停在墙上。'].join('\n\n');
  assert.equal(findDevelopmentIssues(text, ['环境噪音会减小。']).some(({ code }) => code === 'semantic_evidence_repetition'), false);
});

test('同一段相邻两句重说唯一颜色也属于事实复读', () => {
  const text = [
    '温水轻轻起伏。',
    '水面是唯一的蓝绿色，映着近处白瓷砖。墙、顶和地面铺满白瓷砖，水体也是唯一的蓝绿色。近处房间保持安静。',
    '远处房间彼此相连。',
    '我想起杯壁上的水汽。',
    '光线停在接缝上。',
  ].join('\n\n');
  assert.ok(findDevelopmentIssues(text, ['墙、顶与地面均铺白瓷砖，水体是唯一的蓝绿色。'])
    .some(({ code }) => code === 'semantic_fact_restatement'));
});

test('扩写把同一视觉材料拖到四句以上时按段内复读修订', () => {
  const text = ['开头。', '光线变暗。暗处压住墙角。微光落在地面。明暗又把走廊切开。', '路线。', '记忆。', '结尾。'].join('\n\n');
  assert.ok(findDevelopmentIssues(text, ['光线使部分区域黑暗。']).some(({ code }) => code === 'semantic_evidence_repetition'));
});

test('受控记忆不得从杯壁水汽推导饮用温度', () => {
  const text = ['光落下来。', '我看见走廊。', '声音忽然变轻。', '我想起杯壁水汽，它意味着温度刚好能入口。', '暗处依旧没有边界。'].join('\n\n');
  assert.ok(findDevelopmentIssues(text, ['走廊很长。']).some(({ code }) => code === 'memory_repetition'));
});

test('最新 Level 37 实测合格稿的跨段明暗复述和泛化风险堆叠必须被拦截', async () => {
  const sample = JSON.parse(await readFile(new URL('../../artifacts/text-validation/2026-09-30T02-15-25-499Z-level-37.json', import.meta.url), 'utf8'));
  const facts = sample.inputFacts.allowedFacts;
  const issues = findDevelopmentIssues(sample.narrative, facts);
  assert.ok(issues.some(({ code }) => code === 'semantic_fact_restatement'));
  assert.ok(issues.some(({ code }) => code === 'risk_exposition_stack'));
});

test('同一来源的明暗事实分三段换词解说仍算复述', () => {
  const facts = ['光线从不规律的角度射入，导致某些区域完全处于黑暗之中。'];
  const text = [
    '门内有一条路。',
    '光线从斜上方落下，一部分地方沉在黑暗里。',
    '我想起窗边的旧书桌。',
    '不同的光源留下阴影，原本开阔的空间显得零碎。',
    '走到尽头后，亮光与暗区的交界仍难以分辨。',
  ].join('\n\n');
  assert.ok(findDevelopmentIssues(text, facts).some(({ code }) => code === 'semantic_fact_restatement'));
});

test('同一个物象可以回归，只要后文有新的事件而非重复解释来源事实', () => {
  const facts = ['光线从不规律的角度射入，导致某些区域完全处于黑暗之中。'];
  const text = [
    '我看见暗角里有光。',
    '光线斜照，尽头仍陷在黑暗中。',
    '我想起旧屋里亮着的台灯。',
    '一道门忽然在暗处关上，撞响了墙面。',
    '我循声回头，亮处已没人站着。',
  ].join('\n\n');
  assert.equal(findDevelopmentIssues(text, facts).some(({ code }) => code === 'semantic_fact_restatement'), false);
  assert.equal(findDevelopmentIssues(text, facts).some(({ code }) => code === 'risk_exposition_stack'), false);
});

test('明暗贯穿三个不同现场变化时不按事实复述拒绝', () => {
  const facts = ['光线从不规律的角度射入，导致某些区域完全处于黑暗之中。'];
  const text = [
    '我看见前方的门。',
    '斜射的光线没照进暗处，我认出门框。',
    '我想起旧屋的灯。',
    '灯忽然灭了，黑暗里传来门扇撞墙的声音。',
    '我循声回头，亮光从另一条缝里漏出，照到暗角的一只鞋。',
    '门还在轻轻晃动。',
  ].join('\n\n');
  assert.equal(findDevelopmentIssues(text, facts).some(({ code }) => code === 'semantic_fact_restatement'), false);
});

test('单一物象回归两次并获得人物意义不硬拒，三段重说仍拒', () => {
  const fact = '左侧有露出水面的短台阶。';
  const motif = ['我来到圆拱通道。', '左侧露出水面一段短台阶。',
    '远处几道圆拱一圈套着一圈。',
    '台阶露出水面的几级已经足够让我喜欢，我想要片刻不必判断的功夫。',
    '我留在通道入口。'].join('\n\n');
  assert.equal(findDevelopmentIssues(motif, [fact]).some(({ code }) => code === 'semantic_fact_restatement'), false);
  const repeated = motif + '\n\n左侧有短台阶露出水面，我又重新解释这段台阶。';
  assert.ok(findDevelopmentIssues(repeated, [fact]).some(({ code }) => code === 'semantic_fact_restatement'));
});

test('两条独立来源事实各重说两次仍拒，不能用单一意象豁免整包复播', () => {
  const facts = ['左侧有露出水面的短台阶。', '右侧墙体有大曲面。'];
  const narrative = ['我走进圆拱通道。', '左侧有露出水面的短台阶。',
    '右侧墙体有一道大曲面。', '左侧那段短台阶依旧露出水面。',
    '右侧墙体还是那道大曲面。'].join('\n\n');
  assert.ok(findDevelopmentIssues(narrative, facts).some(({ code }) => code === 'semantic_fact_restatement'));
});

test('真实1130汉字控制稿回归台阶不硬拒，其小说质量另行验收', async () => {
  const reference = await readFile(new URL('../../docs/PROSE_REFERENCE_2026-10-09.md', import.meta.url), 'utf8');
  const narrative = reference.match(/```text\r?\n([\s\S]*?)\r?\n```/u)?.[1]?.trim();
  const observations = JSON.parse(await readFile(new URL('../../artifacts/source-validation/level-37-route-media-observations-2026-10-07.json', import.meta.url), 'utf8'));
  const facts = observations.nodes.slice(0, 3).flatMap((node) => node.visibleProperties);
  assert.equal(findDevelopmentIssues(narrative, facts).some(({ code }) => code === 'semantic_fact_restatement'), false);
});
