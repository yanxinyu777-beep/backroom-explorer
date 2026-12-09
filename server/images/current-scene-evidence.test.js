import test from 'node:test';
import assert from 'node:assert/strict';
import { extractCurrentVisualEvidence, describeObservedVisualConstraints, selectDistributedEvidence, selectPhotographicEvidence } from './current-scene-evidence.js';
import { buildImageSemanticContract } from './semantic-gate.js';
import { buildStableGeneratedPromptSpecs } from '../backrooms.js';

test('历史习惯修饰不画成当前灰尘，当前同词断言与头名词仍保留', () => {
  for (const photographicOnly of [false, true]) {
    const prior = '连往日里最容易积灰的墙面，此刻都干净。';
    const evidence = extractCurrentVisualEvidence(prior, { photographicOnly, retainOriginal: true });
    const text = evidence.map(item => item.text).join('；');
    assert.match(text, /墙面/u);
    assert.doesNotMatch(text, /积灰|往日/u);
    assert.ok(evidence.every(item => prior.includes(item.originalText)));
    const actual = '连往日里最容易积灰的角落，此刻都有灰尘。';
    const actualEvidence = extractCurrentVisualEvidence(actual, { photographicOnly, visualTerms: ['角落'], retainOriginal: true });
    const actualText = actualEvidence.map(item => item.text).join('；');
    assert.match(actualText, /角落/u);
    assert.match(actualText, /灰尘/u);
    assert.doesNotMatch(actualText, /积灰/u);
    assert.ok(actualEvidence.every(item => actual.includes(item.originalText)));
  }
});

test('省略主语的当前表面属性只紧接明确头词，不跨关系、无主体或背包对象', () => {
  for (const narrative of ['墙面，关系很复杂，此刻都有灰尘。',
    '表面，此刻都有灰尘。', '物件，此刻都有灰尘。',
    '墙面，此刻我的背包里有灰尘。']) {
    const text = extractCurrentVisualEvidence(narrative, { photographicOnly: true, visualTerms: ['物件'] })
      .map(item => item.text).join('；');
    assert.doesNotMatch(text, /灰尘/u, narrative);
  }
  const present = '墙面，此刻都干净。';
  assert.match(extractCurrentVisualEvidence(present, { photographicOnly: true }).map(item => item.text).join('；'), /墙面，此刻都干净/u);
});

test('时间场景比喻的依赖续句不作为现场，独立现在观察与局部属性仍保留', () => {
  for (const photographicOnly of [false, true]) {
    for (const narrative of ['墙面发凉，像盛夏清晨里刚推开窗，恰好有一缕风停在了后颈上。',
      '墙面发亮，如同午后刚走进院子，正好有一片云遮住太阳。']) {
      const evidence = extractCurrentVisualEvidence(narrative, { photographicOnly, retainOriginal: true });
      const text = evidence.map(item => item.text).join('；');
      assert.match(text, /墙面/u);
      assert.doesNotMatch(text, /风停|云|太阳|推开窗|院子/u);
      assert.ok(evidence.every(item => narrative.includes(item.originalText)));
    }
    for (const narrative of ['光线像旧影院一样，墙角现在有风。',
      '墙面发凉，像清晨推开窗，但这里有风吹过。',
      '墙面发凉，像深秋清晨里刚推开窗，墙上有一盏灯。']) {
      // Wind is not itself a photographic object. Supply the caller's
      // explicit visual term here to test scope, not the noun dictionary.
      const text = extractCurrentVisualEvidence(narrative, { photographicOnly, visualTerms: ['风吹'] }).map(item => item.text).join('；');
      assert.match(text, /风|一盏灯/u, narrative);
    }
    const text = extractCurrentVisualEvidence('水面像玻璃，泛着白光。', { photographicOnly }).map(item => item.text).join('；');
    assert.match(text, /水面/u); assert.match(text, /白光/u);
  }
});

test('文字载体引文不是现场物件，外层有字事实与完整原句保留', () => {
  const narrative = '墙上写着：“我想起眼下最棘手的事，墙上出现了一扇门。”';
  for (const photographicOnly of [false, true]) {
    const evidence = extractCurrentVisualEvidence(narrative, { photographicOnly, retainOriginal: true });
    assert.equal(evidence.length, 1);
    assert.equal(evidence[0].text, '墙上写着：');
    assert.equal(evidence[0].originalText, narrative);
    assert.doesNotMatch(evidence[0].text, /想起|门/u);
  }
});

test('配对文字引文的内部标点不切成实景；闭引文后的独立观察继续取证', () => {
  for (const [open, close] of [['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'], ['"', '"']]) {
    const inscription = `墙上刻着：${open}眼前的门是红色的，窗口外面有积雪。${close}`;
    const present = '眼前的台面是白色的。';
    const narrative = inscription + present;
    for (const photographicOnly of [false, true]) {
      const evidence = extractCurrentVisualEvidence(narrative, { photographicOnly, retainOriginal: true });
      const text = evidence.map(item => item.text).join('；');
      assert.match(text, /墙上刻着：/u);
      assert.match(text, /台面是白色/u);
      assert.doesNotMatch(text, /门|红色|窗口|积雪/u);
      assert.equal(evidence[0].originalText, inscription);
      assert.equal(evidence[1].originalText, present);
    }
  }
});

test('嵌套文字与多段引用不会向外捐赠属性，同句和闭引文后的现实属性不丢', () => {
  const narrative = '墙上印着：“他说‘墙是红色的’，随后看见蓝色水池。”眼前的墙仍是白色的。墙上写着“门已打开”，台面上放着洗发水。';
  for (const photographicOnly of [false, true]) {
    const evidence = extractCurrentVisualEvidence(narrative, { photographicOnly, retainOriginal: true });
    const text = evidence.map(item => item.text).join('；');
    assert.match(text, /墙上印着：|墙上写着/u);
    assert.match(text, /墙仍是白色|台面上放着洗发水/u);
    assert.doesNotMatch(text, /他说|红色|蓝色|水池|门已打开/u);
    for (const item of evidence) assert.ok(narrative.includes(item.originalText));
  }
});

test('同一文字谓词的并列引文共用载体，逗号后的普通物名不偷继承文字范围', () => {
  for (const connective of ['和', '与', '及', '以及', '、']) {
    const narrative = `墙上写着“红色的门”${connective}“蓝色的窗户”。`;
    for (const photographicOnly of [false, true]) {
      const evidence = extractCurrentVisualEvidence(narrative, { photographicOnly, retainOriginal: true });
      assert.ok(evidence.some(({ text }) => text.includes('墙上写着')));
      assert.doesNotMatch(evidence.map(({ text }) => text).join('；'), /红色|门|蓝色|窗户/u);
      assert.equal(evidence[0].originalText, narrative);
    }
  }
  const actual = '墙上写着“门”，而我看见“瓷砖”铺在墙面。';
  for (const photographicOnly of [false, true]) {
    const evidence = extractCurrentVisualEvidence(actual, { photographicOnly }).map(({ text }) => text).join('；');
    assert.match(evidence, /瓷砖.*墙面/u);
    assert.doesNotMatch(evidence, /门/u);
  }
});

test('当前字面物名的引号不变成文字载体豁免，未闭合引文留在事实检查', () => {
  for (const narrative of ['“瓷砖”铺在墙面，白光照着洗手台。',
    '墙面贴着“白色”瓷砖，台面旁边是浴缸。']) {
    for (const photographicOnly of [false, true]) {
      const text = extractCurrentVisualEvidence(narrative, { photographicOnly }).map(item => item.text).join('；');
      assert.match(text, /瓷砖/u);
      assert.match(text, /墙面/u);
    }
  }
  const unclosed = '墙上写着：“门的旁边出现了一面镜子。';
  const factual = extractCurrentVisualEvidence(unclosed, { retainOriginal: true });
  assert.ok(factual.some(({ text }) => text.includes('镜子')));
  assert.ok(factual.every(({ originalText }) => unclosed.includes(originalText)));
});

test('条件里的字面载体仍受外层条件约束，闭引用后明确的新句不受引用牵连', () => {
  const hypothetical = '如果墙上写着“眼前有一扇红色的门”，台面就会变成黑色。';
  for (const photographicOnly of [false, true]) {
    assert.deepEqual(extractCurrentVisualEvidence(hypothetical, { photographicOnly }), []);
    const value = hypothetical + '眼前的白色墙面没有改变。';
    const evidence = extractCurrentVisualEvidence(value, { photographicOnly, retainOriginal: true });
    assert.equal(evidence.length, 1);
    assert.equal(evidence[0].originalText, '眼前的白色墙面没有改变。');
    assert.doesNotMatch(evidence[0].text, /红色|门|台面|黑色/u);
  }
});

test('不是那种冷而是某种日常体验的清爽，不把比较中的门窗加进现场', () => {
  for (const comparison of ['不是那种刺骨的冷，是空调房里闷久了、一推开门就被薄凉气包住的清爽。',
    '不是那种难忍的热，是冬天里一推开窗就觉得舒服的温暖。']) {
    const body = `${comparison}眼前的墙面覆着薄雾。`;
    for (const photographicOnly of [false, true]) {
      const evidence = extractCurrentVisualEvidence(body, { photographicOnly }).map(item => item.text).join('；');
      assert.doesNotMatch(evidence, /门|窗|空调/u); assert.match(evidence, /墙面/u);
    }
  }
  const actual = '不是那种刺骨的冷，是空调房里闷久了、一推开门就被薄凉气包住的清爽。眼前出现了一道门。';
  assert.match(extractCurrentVisualEvidence(actual).map(item => item.text).join('；'), /一道门/u);
  assert.match(extractCurrentVisualEvidence('这里的清爽来自我已经推开的门。').map(item => item.text).join('；'), /门/u);
});

test('摄影回忆只占本段，末段无需复述回到现场就能画出柱子，比较不留下残句', () => {
  const narrative = '白瓷砖墙围着水面。\n\n水面平得像玻璃。墙缝干净得不像野外。\n\n我想起办公楼的电暖器和纸箱。\n\n水边有一根柱子，灰白的柱体从水下伸出。';
  const evidence = extractCurrentVisualEvidence(narrative, { photographicOnly: true }).map(({ text }) => text).join('；');
  assert.match(evidence, /柱子|柱体/u);
  assert.match(evidence, /水面平|墙缝干净/u);
  assert.doesNotMatch(evidence, /电暖器|纸箱|平得|干净得不/u);
  const specs = buildStableGeneratedPromptSpecs({ slug: 'any-pool', label: '测试' }, { narrative });
  assert.equal(specs[0].visualSpec.focusObject, ''); // 全景检查整体空间，不复用近景的裁切主体。
  assert.equal(specs[2].visualSpec.focusObject, '柱子');
  assert.match(specs[0].prompt, /柱子/u);
});

test('海岛特写不把室内房间的否定词喂给绘图，物种转为自然名称并明确数量', () => {
  const specs = buildStableGeneratedPromptSpecs({ slug: 'any', label: '测试' }, { narrative: '这是一座岛和一片海。岛上立着一颗棕榈科棕榈属植物。脚下是沙面。阳光充足。' });
  assert.match(specs[2].prompt, /棕榈树/u);
  assert.match(specs[2].prompt, /棕榈全场最多1个/u);
  assert.doesNotMatch(specs[2].prompt, /房间|整间房|棕榈属/u);
  assert.doesNotMatch(specs[1].prompt, /房间|整间房/u);
  assert.match(specs[2].visualSpec.evidenceText, /棕榈属/u);
});

test('日常人工湖只是比较，不污染当前海岛，也不吞掉后面的棕榈', () => {
  const narrative = '这片海和半圆形的岛构成眼前的天地。日常里我顶多瞧见小区的人工湖，哪见过这样的开阔水域。\n\n靠岸的位置立着一颗棕榈科棕榈属植物。\n\n脚下是沙砾。\n\n阳光照着那片平整的海。';
  const evidence = extractCurrentVisualEvidence(narrative).map(({ text }) => text).join('；');
  assert.doesNotMatch(evidence, /小区|人工湖/u);
  assert.match(evidence, /棕榈/u);
  const specs = buildStableGeneratedPromptSpecs({ slug: 'any-island', label: '测试' }, { narrative });
  assert.match(specs[0].prompt, /半圆形.*岛/u);
  assert.match(specs[0].prompt, /棕榈/u);
  assert.match(specs[0].prompt, /不画波浪/u);
  assert.equal(specs[1].visualSpec.focusObject, '沙砾');
  assert.equal(specs[2].visualSpec.focusObject, '棕榈');
  assert.match(specs[2].prompt, /棕榈.*清晰可辨/u);
});

test('视觉素材抽样先覆盖具体主体，不能因段落位置遗漏唯一植物', () => {
  const evidence = Array.from({ length: 20 }, (_, i) => ({ text: `海面没有波浪，光线照着水面${i}。`, paragraphIndex: i }));
  evidence[7] = { text: '岛上有一颗棕榈，脚下是沙砾。', paragraphIndex: 7 };
  const picked = selectPhotographicEvidence(evidence);
  assert.ok(picked.some(({ paragraphIndex }) => paragraphIndex === 7));
  assert.ok(picked.length <= 6);
  assert.ok(picked.reduce((sum, { text }) => sum + text.length, 0) <= 520);
});

test('感受与物理所见按分句分开，绘图不接收心情或自嘲任务', () => {
  const evidence = extractCurrentVisualEvidence('我站在岛上的沙面，身体发木，心却慢慢落到实处。看着那棵真树，我忽然自嘲，竟然手足无措。', { photographicOnly: true }).map(({ text }) => text).join('；');
  assert.match(evidence, /沙面/u);
  assert.doesNotMatch(evidence, /身体发木|心却|自嘲|手足无措/u);
});

test('当前空间类别不被视觉词表丢弃，绘图提示先交代镜头并保留卫生间事实', () => {
  const specs = buildStableGeneratedPromptSpecs({ slug: 'level-any', label: '测试层', alias: '不相关的别名' }, {
    narrative: '这是一间封闭狭小的卫生间。墙面铺着白色瓷砖。白光照着洗手台。',
  });
  assert.equal(specs.length, 3);
  for (const spec of specs) {
    assert.match(spec.prompt, /封闭狭小的卫生间/u);
    assert.doesNotMatch(spec.prompt, /不相关的别名|构图种子/u);
    assert.ok(spec.prompt.length < 230);
  }
  assert.match(specs[0].prompt, /^广角全景/u);
  assert.match(specs[1].prompt, /^瓷砖表面特写/u);
  assert.match(specs[2].prompt, /^洗手台局部近景/u);
  assert.match(extractCurrentVisualEvidence('这是一座教堂。')[0].text, /教堂/u);
  assert.deepEqual(extractCurrentVisualEvidence('我想起以前的卫生间。'), []);
});

test('近景绘图避免浴缸争夺洗手台主体，但复核证据仍保留完整事实', () => {
  const specs = buildStableGeneratedPromptSpecs({ slug: 'test', label: '测试' }, {
    narrative: '这是一间狭小的卫生间。白色瓷砖覆着水雾。白光照亮室内。洗手台和浴缸边缘放着洗浴用品。',
  });
  assert.match(specs[0].prompt, /洗手台和浴缸/);
  assert.equal(specs[0].visualSpec.focusObject, '');
  assert.equal(specs[2].visualSpec.focusObject, '洗手台');
  assert.match(specs[2].prompt, /洗手台边缘放着洗浴用品/);
  assert.doesNotMatch(specs[2].prompt, /浴缸/);
  assert.match(specs[2].visualSpec.evidenceText, /洗手台和浴缸/);
  assert.match(specs[2].prompt, /白光.*室内/);
});

test('准备洗澡的下一步和灯会随之变化不进入当前画面，结算模板不冒充视觉证据', () => {
  const specs = buildStableGeneratedPromptSpecs({ slug: 'level-fixture', label: '测试', summary: ['白瓷砖卫生间。'] }, {
    narrative: '瓷砖铺满墙面。灯会随之变成橘黄色。下一步是进入浴缸。',
    changed: ['主人公完成了这次尝试，结果必须由眼前事实直接表现', '这次动作带来轻微疲劳'],
  });
  assert.equal(specs.length, 3);
  assert.doesNotMatch(specs[0].prompt, /橘黄色|下一步|主人公|疲劳|结果必须/);
  assert.match(specs[0].prompt, /瓷砖铺满墙面/);
});

test('同一对象颜色连续变化只绘制末态，不强制保留已经消失的暖色', () => {
  const text = '天光在头顶变化，先是白里透出一点浅金，接着往橙的方向转，最后沉成紫灰，把整片云层压暗。';
  const evidence = extractCurrentVisualEvidence(text).map((item) => item.text).join('；');
  assert.match(evidence, /天光.*紫灰.*云层/);
  assert.doesNotMatch(evidence, /浅金|橙|白里/);
  const contract = buildImageSemanticContract({ narrative: text, currentEvidence: evidence });
  assert.ok(!contract.colorFamilies.includes('warm'));
  const simultaneous = extractCurrentVisualEvidence('橙色墙面与白色天花板同时可见。')[0].text;
  assert.match(simultaneous, /橙色墙面.*白色天花板/);
});

test('亭子和木质结构保留，若是路径中的未见候船亭不能成为已到达场景', () => {
  const evidence = extractCurrentVisualEvidence('木柱支撑着低矮的屋檐。若是沿栈桥往前走，尽头则是一个候船亭，四面敞开。').map((item) => item.text).join('；');
  assert.match(evidence, /木柱.*屋檐/);
  assert.doesNotMatch(evidence, /候船亭|四面敞开/);
});

test('同句的猜测不能吞掉已经看到的现场，条件后件不能成为事实', () => {
  const evidence = extractCurrentVisualEvidence('铁门已经关闭，我不知道门后是否有楼梯。\n\n如果铁门打开，雪地会铺满房间。\n\n墙上有一面镜子，也许它通往别处。').map((item) => item.text).join('；');
  assert.match(evidence, /铁门已经关闭/u);
  assert.match(evidence, /墙上有一面镜子/u);
  assert.doesNotMatch(evidence, /楼梯|雪地|通往/u);
});

test('局部触摸预测不吞掉后半独立主语的确定触感断言', () => {
  for (const text of ['瓷砖摸上去可能很滑，墙面的手感很凉。',
    '瓷砖摸上去或许很滑，栏杆的触感很冷。',
    '地面摸上去也许很滑，但墙面摸上去很凉。']) {
    const evidence = extractCurrentVisualEvidence(text, { retainOriginal: true });
    assert.ok(evidence.some(({ text: actual }) => /墙面|栏杆/u.test(actual)), text);
    assert.ok(evidence.every(({ originalText }) => originalText === text), text);
    assert.doesNotMatch(evidence.map(item => item.text).join('；'), /可能|或许|也许/u, text);
  }
  assert.match(extractCurrentVisualEvidence('墙面的手感很凉，瓷砖摸上去可能很滑。')[0].text, /墙面的手感很凉/u);
});

test('局部触摸预测的省略主语、比较和条件后件不恢复为确定触感', () => {
  for (const text of ['瓷砖摸上去可能很滑，手感也很凉。',
    '瓷砖摸上去可能很滑，和墙面的手感一样凉。',
    '瓷砖摸上去可能很滑，那么墙面的手感很凉。',
    '瓷砖摸上去可能很滑，墙面的手感也许很凉。',
    '瓷砖摸上去可能很滑，墙面的手感应该很凉。']) {
    assert.deepEqual(extractCurrentVisualEvidence(text), [], text);
  }
});

test('外层条件、推测、引述和未来不借局部触摸或眼前一词变为当前事实', () => {
  for (const prefix of ['如果', '假如', '假设', '我猜', '我怀疑', '据说', '听说', '明天的', '下一步的']) {
    for (const suffix of ['墙面的手感很凉。', '眼前的墙面触感很凉。']) {
      const text = `${prefix}瓷砖摸上去可能很滑，${suffix}`;
      assert.deepEqual(extractCurrentVisualEvidence(text), [], text);
    }
  }
  for (const text of ['他说：“瓷砖摸上去可能很滑，墙面的手感很凉。”',
    '“瓷砖摸上去可能很滑，眼前的墙面触感很凉。”',
    '我想起出租屋的瓷砖摸上去可能很滑，墙面的手感很凉。']) {
    assert.deepEqual(extractCurrentVisualEvidence(text), [], text);
  }
});

test('触感范围保护不删除前置可见事实或句号后的独立当前观察', () => {
  const evidence = extractCurrentVisualEvidence('墙面铺白色瓷砖，如果瓷砖摸上去可能很滑，眼前的栏杆触感很凉。墙面的手感很凉。').map(item => item.text).join('；');
  assert.match(evidence, /墙面铺白色瓷砖/u);
  assert.match(evidence, /墙面的手感很凉/u);
  assert.doesNotMatch(evidence, /栏杆|可能/u);
  assert.match(extractCurrentVisualEvidence('我希望门外有一棵树，但这里的墙面是白色瓷砖。')[0].text, /墙面是白色瓷砖/u);
});

test('范围检查同时保护文本与摄影投影，不删除正常观察或带引号的物名', () => {
  for (const photographicOnly of [false, true]) {
    const options = { photographicOnly };
    for (const text of ['白色瓷砖铺在墙面，浴缸位于洗手台旁边。',
      '那么眼前的墙面是白色瓷砖。', '“瓷砖”铺在墙面，白光照着洗手台。']) {
      const actual = extractCurrentVisualEvidence(text, options).map(item => item.text).join('；');
      assert.match(actual, /墙面/u, text);
    }
    const actual = extractCurrentVisualEvidence('瓷砖摸上去可能很滑，墙面的手感很凉。', options).map(item => item.text).join('；');
    assert.match(actual, /墙面的手感很凉/u);
    assert.doesNotMatch(actual, /可能/u);
    assert.deepEqual(extractCurrentVisualEvidence('如果门打开，眼前的墙面变成黑色。', options), []);
  }
});

test('实际失败稿的收起回忆恢复现场取证，不能漏掉后半篇', () => {
  const evidence = extractCurrentVisualEvidence('我想起家里的地毯。窗外是雪地。\n\n我把这份回忆压回心里，继续看着自动售货机。\n\n镶满镜面的墙壁映着吊灯。').map((item) => item.text).join('；');
  assert.doesNotMatch(evidence, /地毯|雪地/u);
  assert.match(evidence, /售货机/u);
  assert.match(evidence, /镜面.*吊灯/u);
});

test('回忆、假设与比喻不会变成现场物件，回到眼前后恢复取证', () => {
  const text = '白色瓷砖铺在脚下，像雪原上的墓碑。\n\n我想起出租屋的红色沙发。窗外长着绿色大树。\n\n眼前的池水依然清澈。如果黑色怪物从门后走来呢？我怀疑水下藏着一架机器。';
  const evidence = extractCurrentVisualEvidence(text).map((item) => item.text).join('；');
  assert.match(evidence, /白色瓷砖|池水依然清澈/u);
  assert.doesNotMatch(evidence, /墓碑|雪原|沙发|大树|怪物|机器/u);
  const contract = buildImageSemanticContract({ narrative: text, currentEvidence: evidence });
  assert.deepEqual(contract.colorFamilies, ['neutral']);
  assert.equal(contract.allowFigures, false);
});

test('视觉抽样覆盖开头、中间和结尾，不只收集前四句', () => {
  const evidence = extractCurrentVisualEvidence(Array.from({ length: 20 }, (_, i) => `墙面编号${i}。`).join('\n\n'));
  const picked = selectDistributedEvidence(evidence, 6);
  assert.equal(picked[0].paragraphIndex, 0);
  assert.equal(picked.at(-1).paragraphIndex, 19);
  assert.equal(picked.length, 6);
});

test('三张提示均绑定全文，正文末尾变化会改变整组绑定且不会画回忆', () => {
  const level = { slug: 'level-any', label: '测试层', summary: ['白色瓷砖房间。'], gallery: [] };
  const narrative = '白色瓷砖铺满房间。\n\n我想起家里的红色窗帘。\n\n眼前的铁门已经关闭。';
  const a = buildStableGeneratedPromptSpecs(level, { narrative });
  const b = buildStableGeneratedPromptSpecs(level, { narrative: narrative.replace('关闭', '打开') });
  assert.equal(a.length, 3);
  for (let i = 0; i < 3; i += 1) {
    assert.doesNotMatch(a[i].prompt, /红色窗帘/u);
    assert.match(a[i].prompt, /铁门已经关闭/u);
    assert.notEqual(a[i].visualSpec.semanticContract.finalTextDigest, b[i].visualSpec.semanticContract.finalTextDigest);
  }
});

test('有当前正文时三个镜头均不接收层级其他房间和旧白名单', () => {
  const level = { slug: 'level-any', label: '测试层', summary: ['大型商店分为收银区、仓库与服务器机房。'], gallery: [] };
  const specs = buildStableGeneratedPromptSpecs(level, { narrative: '入口的收银机屏幕空白。扫描器留在台面上。', prompts: ['服务器机房有红色机架'] });
  assert.equal(specs.length, 3);
  for (const spec of specs) {
    assert.match(spec.prompt, /收银机屏幕空白/u);
    assert.doesNotMatch(spec.prompt, /机房|仓库|红色机架/u);
  }
});

test('完整正文确定视点后，旧实验和默认连续性灯具不能重新污染三张图', () => {
  const specs = buildStableGeneratedPromptSpecs({ slug: 'level-fiction-fixture', label: '测试' }, {
    narrative: '砖墙与水泥地均崭新。房间的墙面粉刷为白色。',
    primaryAnomaly: '某流浪者在数瓶杏仁水上站立。随后坠落至地面。',
    temporaryAnchor: '另一个房间的镜子',
    changed: ['已看清当前显露的样貌', '花费了这段时间；未确认新的伤势或身体不适'],
    visualContinuity: { anchor: '另一个房间的镜子', lightSource: 'ambient practical lights', camera: 'eye-level', orientation: 'keep previous retreat line' },
  });
  assert.equal(specs.length, 3);
  for (const spec of specs) {
    assert.doesNotMatch(spec.prompt, /杏仁水|流浪者|坠落|镜子|practical|retreat|花费|伤势|已看清/u);
    assert.match(spec.prompt, /场景空置/u);
    assert.equal(spec.visualSpec.semanticContract.personPolicy, 'forbid');
    assert.equal(spec.visualSpec.semanticContract.allowFigures, false);
  }
  assert.deepEqual(extractCurrentVisualEvidence('某流浪者用细线悬挂杏仁水。此后他落在水泥地面上。'), []);
  assert.match(extractCurrentVisualEvidence('旧案例里有杏仁水。\n\n眼前的砖墙是白色。')[0].text, /砖墙/u);
});

test('日常常识的假想对照不成为当前房间，明确返回这里后恢复现场', () => {
  const evidence = extractCurrentVisualEvidence('砖墙是白色。平日在家里，窗边会放一盏台灯。但这里的房间空着，眼前只有水泥地。').map(({ text }) => text).join('；');
  assert.doesNotMatch(evidence, /台灯|窗边|家里/u);
  assert.match(evidence, /房间空着|水泥地/u);
});

test('地貌和陌生的来源对象都进入视觉证据，所有镜头保留整体空间', () => {
  const text = '目光先落到脚下，再扫过远处。这里是一座岛和一片海。沙砾构成半圆形陆地。岛上有一颗棕榈。海面始终平静。';
  const evidence = extractCurrentVisualEvidence(text);
  assert.ok(!evidence.some(({ text: line }) => /^目光/u.test(line)));
  assert.match(evidence.map(({ text: line }) => line).join('；'), /一座岛和一片海|沙砾|棕榈/u);
  for (const spec of buildStableGeneratedPromptSpecs({ slug: 'test-any', label: '测试' }, { narrative: text })) {
    assert.match(spec.prompt, /一座岛和一片海/u);
  }
  assert.match(extractCurrentVisualEvidence('这里立着一座折光石碑。', { visualTerms: ['折光石碑'] })[0].text, /折光石碑/u);
  assert.deepEqual(extractCurrentVisualEvidence('我想起折光石碑。', { visualTerms: ['折光石碑'] }), []);
});

test('分布抽样必须保留场景主体，不能仅抽到中间的触感或光照', () => {
  const evidence = extractCurrentVisualEvidence('水面很平静。这里是一座岛和一片海。' + Array.from({ length: 20 }, (_, i) => `墙面编号${i}。`).join('\n\n'));
  const picked = selectDistributedEvidence(evidence, 6);
  assert.equal(picked.length, 6);
  assert.ok(picked.some(({ text }) => /一座岛和一片海/u.test(text)));
  assert.equal(picked.at(-1).paragraphIndex, evidence.at(-1).paragraphIndex);
});

test('明确状态转成短绘图约束，植物名的棕字不成为棕色滤镜', () => {
  const evidence = '这座岛在海中央。海面没有起伏。棕榈是唯一的植物。';
  assert.match(describeObservedVisualConstraints(evidence), /不画波浪/u);
  assert.match(describeObservedVisualConstraints(evidence), /不添加其他树木/u);
  const contract = buildImageSemanticContract({ currentEvidence: evidence });
  assert.ok(!contract.colors.includes('棕'));
  assert.match(selectDistributedEvidence(extractCurrentVisualEvidence(evidence), 2)[0].text, /这座岛/u);
});

test('绘图抽样仍短，三图复核接收完整当前物理事实而不是六句采样', () => {
  const narrative = '这是一间仓库。' + Array.from({ length: 14 }, (_, i) => `墙面上第${i}处有白色瓷砖。`).join('\n\n');
  const specs = buildStableGeneratedPromptSpecs({ slug: 'generic', label: '测试' }, { narrative });
  for (const spec of specs) {
    for (let i = 0; i < 14; i++) assert.ok(spec.visualSpec.evidenceText.includes(`第${i}处`));
    assert.ok(spec.prompt.length < 940);
  }
});
test('人物手持和背包内物件不成为无人照片必须出现的物件，已放在场景里的物件仍保留', () => {
  const narrative = '我握着手电筒，眼前的墙面是白色瓷砖。背包里那瓶杏仁水还没动。手电筒放在洗手台边缘。';
  const actual = extractCurrentVisualEvidence(narrative, { photographicOnly: true }).map(({ text }) => text).join('；');
  assert.doesNotMatch(actual, /背包|握着/u); assert.match(actual, /墙面|白色瓷砖/u); assert.match(actual, /手电筒放在洗手台/u);
  const factual = extractCurrentVisualEvidence(narrative, { photographicOnly: false }).map(({ text }) => text).join('；');
  assert.match(factual, /握着手电/u);
});

test('人物所在姿态和没有拿取不成为画面缺人或物品消失的错误要求', () => {
  const narrative = '我坐在洗手台边。我还是没去拿洗浴用品。我坐在冰凉的地面上。洗手台是白色的，浴缸旁放着洗发水。我看到墙面上有瓷砖。我头顶的灯发出白光。';
  const photo = extractCurrentVisualEvidence(narrative, { photographicOnly: true }).map(({ text }) => text).join('；');
  assert.doesNotMatch(photo, /我坐|没去拿|我还是/u);
  assert.match(photo, /洗手台是白色|洗发水|墙面上有瓷砖|头顶的灯发出白光/u);
  const full = extractCurrentVisualEvidence(narrative).map(({ text }) => text).join('；');
  assert.match(full, /我坐在洗手台|没去拿洗浴用品/u);
});

test('去人物不丢掉动作句中的物性，也不隐藏实际放置在场景中的物件', () => {
  const text = '我靠着斑驳的瓷砖墙。我走在白色瓷砖地面上。我把手电筒放在洗手台边。';
  const evidence = extractCurrentVisualEvidence(text, { photographicOnly: true }).map(({ text }) => text).join('；');
  assert.match(evidence, /斑驳的瓷砖墙|白色瓷砖地面|手电筒放在洗手台/u);
  assert.doesNotMatch(evidence, /我靠|我走|我把/u);
});

test('真实视线目标留下可见浴缸和洗手台，不把观察者画进照片', () => {
  const narrative = '这是一间卫生间。我的视线在洗手台和浴缸边缘来回扫过。我盯着白色墙面。我没去拿洗浴用品。我希望窗外有一棵树。';
  const evidence = extractCurrentVisualEvidence(narrative, { photographicOnly: true }).map(({ text }) => text).join('；');
  assert.match(evidence, /洗手台和浴缸边缘/u); assert.match(evidence, /白色墙面/u);
  assert.doesNotMatch(evidence, /我的视线|我盯|希望|窗外|一棵树|没去拿/u);
  const specs = buildStableGeneratedPromptSpecs({ slug: 'generic', label: '测试',
    blocks: ['卫生间的墙面均铺上光滑、洁白的瓷砖。', '在沐浴前，可以打开柜子取出毛巾。'] }, { narrative });
  assert.match(specs[0].prompt, /同时展示洗手台、浴缸/u);
  assert.match(specs[0].visualSpec.evidenceText, /卫生间的墙面均铺上/u);
  assert.equal(specs[1].visualSpec.focusObject, '瓷砖');
  assert.match(specs[1].prompt, /瓷砖表面特写/u);
  assert.doesNotMatch(specs[1].prompt, /水龙头|洗发水|沐浴露|素色瓶/u);
  assert.doesNotMatch(specs[0].prompt, /镜子|盆栽|毛巾|窗户|玻璃隔断/u);
});

test('所有最终状态仍绑定特写验收，但不强制把视野外用品塞入瓷砖镜头', () => {
  const specs = buildStableGeneratedPromptSpecs({ slug: 'generic', label: '测试', blocks: ['卫生间的墙面均铺上洁白的瓷砖。'] },
    { narrative: '卫生间里有洗手台和浴缸，白光均匀。', changed: ['沐浴露和洗发水仍在原处'] });
  assert.match(specs[1].visualSpec.evidenceText, /沐浴露和洗发水仍在原处/u);
  assert.doesNotMatch(specs[1].prompt, /沐浴露|洗发水|素色瓶/u);
  assert.match(specs[0].prompt, /沐浴露和洗发水/u);
  assert.match(specs[2].prompt, /后方也是连续瓷砖墙面/u);
});

test('源的另一场所、条件区域和非全局表面不得补进当前照片', () => {
  const specs = buildStableGeneratedPromptSpecs({ slug: 'generic', label: '测试', blocks: [
    '办公室的墙面均铺上木板。', '如果进入地下，卫生间的墙面都为金属。', '部分卫生间的墙面都为红色瓷砖。',
  ] }, { narrative: '这是一间卫生间，洗手台在眼前。' });
  assert.doesNotMatch(specs[0].visualSpec.evidenceText, /木板|金属|红色瓷砖/u);
});
