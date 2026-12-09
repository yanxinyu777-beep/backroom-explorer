import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectSectionType,
  isNoiseContent,
  isCrossLevelContent,
  extractStructuredSections,
  buildLevelFactsFromSections,
  STANDARD_SECTIONS,
} from '../server/wiki-section-extractor.js';

test('detectSectionType 识别标准章节', () => {
  assert.equal(detectSectionType('描述'), STANDARD_SECTIONS.DESCRIPTION);
  assert.equal(detectSectionType('Description'), STANDARD_SECTIONS.DESCRIPTION);
  assert.equal(detectSectionType('生存难度'), STANDARD_SECTIONS.SURVIVAL_DIFFICULTY);
  assert.equal(detectSectionType('Survival Class 1'), STANDARD_SECTIONS.SURVIVAL_DIFFICULTY);
  assert.equal(detectSectionType('实体'), STANDARD_SECTIONS.ENTITIES);
  assert.equal(detectSectionType('Entities'), STANDARD_SECTIONS.ENTITIES);
  assert.equal(detectSectionType('入口与出口'), STANDARD_SECTIONS.ENTRANCES_EXITS);
  assert.equal(detectSectionType('Entrances & Exits'), STANDARD_SECTIONS.ENTRANCES_EXITS);
});

test('detectSectionType 排除噪声章节', () => {
  assert.equal(detectSectionType('发现记录'), 'excluded');
  assert.equal(detectSectionType('探索日志'), 'excluded');
  assert.equal(detectSectionType('作者说明'), 'excluded');
  assert.equal(detectSectionType('讨论'), 'excluded');
  assert.equal(detectSectionType('故事'), 'excluded');
});

test('isNoiseContent 识别CSS和组件代码', () => {
  assert.equal(isNoiseContent('[[include component:level-class]]'), true);
  assert.equal(isNoiseContent('@import url(theme.css)'), true);
  assert.equal(isNoiseContent('module css'), true);
  assert.equal(isNoiseContent('<style> .class { } </style>'), true);
});

test('isNoiseContent 识别Wiki编辑语言', () => {
  assert.equal(isNoiseContent('请译者自行甄别'), true);
  assert.equal(isNoiseContent('请参阅其他页面'), true);
  assert.equal(isNoiseContent('component:info-bar'), true);
});

test('isNoiseContent 识别作者讨论', () => {
  assert.equal(isNoiseContent('作者注：这是一个实验'), true);
  assert.equal(isNoiseContent('译者注：原文为...'), true);
  assert.equal(isNoiseContent('编者注：此处有争议'), true);
});

test('isNoiseContent 识别发现记录格式', () => {
  assert.equal(isNoiseContent('[12/05/23 14:30] 记录开始'), true);
  assert.equal(isNoiseContent('摄像机激活'), true);
  assert.equal(isNoiseContent('记录结束'), true);
});

test('isNoiseContent 识别人物对话', () => {
  assert.equal(isNoiseContent('研究员：你看到了什么？'), true);
  assert.equal(isNoiseContent('Dr. Smith: What do you see?'), true);
  assert.equal(isNoiseContent('特工A：收到'), true);
});

test('isNoiseContent 不误判正常描述', () => {
  assert.equal(isNoiseContent('Level 828是一座由枕头构成的建筑群'), false);
  assert.equal(isNoiseContent('此处温度为8至12摄氏度'), false);
  assert.equal(isNoiseContent('已知存在实体'), false);
});

test('isNoiseContent 过滤过短内容', () => {
  assert.equal(isNoiseContent(''), true);
  assert.equal(isNoiseContent('   '), true);
  assert.equal(isNoiseContent('123'), true);
  assert.equal(isNoiseContent('...'), true);
});

test('extractStructuredSections 移除正文中的脚注上标', () => {
  const html = `
    <div id="page-content">
      <h2>描述</h2>
      <p>层级的时间<sup class="footnoteref">1</sup>、特征会随季节改变。</p>
      <p>地表是一片无边界草原，天空保持青绿色。</p>
    </div>`;
  const sections = extractStructuredSections(html, 'level-c-396');
  const text = sections[STANDARD_SECTIONS.DESCRIPTION].map((item) => item.text).join(' ');

  assert.match(text, /时间、特征/u);
  assert.equal(text.includes('时间1'), false);
});

test('isCrossLevelContent 识别跨层级污染', () => {
  // 当前层级是 level-828
  assert.equal(isCrossLevelContent('Level 0是起始层级', 'level-828'), true);
  assert.equal(isCrossLevelContent('Level 11有更多资源', 'level-828'), true);
});

test('isCrossLevelContent 不误判出口描述', () => {
  // 出口描述是合法的跨层级引用
  assert.equal(isCrossLevelContent('可以通往Level 11', 'level-828'), false);
  assert.equal(isCrossLevelContent('进入Level 0的方式', 'level-828'), false);
});

test('isCrossLevelContent 不误判当前层级', () => {
  assert.equal(isCrossLevelContent('Level 828是安全的', 'level-828'), false);
});

test('extractStructuredSections 从HTML提取章节', () => {
  const html = `
    <div id="page-content">
      <h2>描述</h2>
      <p>Level 828是一座封闭的建筑。</p>
      <p>墙壁由枕头构成。</p>

      <h2>实体</h2>
      <p>该层没有已知实体。</p>

      <h2>发现记录</h2>
      <p>[12/05/23] 探索开始</p>
    </div>
  `;

  const sections = extractStructuredSections(html, 'level-828');

  // 应该提取描述章节
  assert.ok(sections[STANDARD_SECTIONS.DESCRIPTION]);
  assert.ok(sections[STANDARD_SECTIONS.DESCRIPTION].length >= 2);

  // 应该提取实体章节
  assert.ok(sections[STANDARD_SECTIONS.ENTITIES]);
  assert.ok(sections[STANDARD_SECTIONS.ENTITIES].length >= 1);

  // 不应该提取排除的章节（发现记录）
  assert.ok(!sections['excluded']);
});

test('extractStructuredSections 过滤噪声内容', () => {
  const html = `
    <div id="page-content">
      <h2>描述</h2>
      <p>Level 828是一座建筑。</p>
      <p>[[include component:level-class]]</p>
      <p>作者注：这是实验作品</p>
      <p>温度为8至12摄氏度。</p>
    </div>
  `;

  const sections = extractStructuredSections(html, 'level-828');
  const descTexts = sections[STANDARD_SECTIONS.DESCRIPTION].map(item => item.text);

  // 应该包含正常描述
  assert.ok(descTexts.some(t => t.includes('Level 828')));
  assert.ok(descTexts.some(t => t.includes('温度')));

  // 不应该包含组件代码和作者注
  assert.ok(!descTexts.some(t => t.includes('component')));
  assert.ok(!descTexts.some(t => t.includes('作者注')));
});

test('buildLevelFactsFromSections 生成完整的 LevelFacts', () => {
  const sections = {
    [STANDARD_SECTIONS.DESCRIPTION]: [
      { text: 'Level 828是一座封闭的建筑综合体' },
      { text: '墙壁、地面和天花板由枕头和毛毯构成' },
      { text: '温度为8至12摄氏度' },
      { text: '环境近乎没有背景噪声' },
    ],
    [STANDARD_SECTIONS.PHENOMENA]: [
      { text: '寝具之间存在神秘吸引力' },
      { text: '偶尔能听到钢琴声' },
    ],
    [STANDARD_SECTIONS.ENTITIES]: [
      { text: '该层没有已知实体' },
    ],
    [STANDARD_SECTIONS.ENTRANCES_EXITS]: [
      { text: '从入口衣柜返回Level 11' },
    ],
  };

  const facts = buildLevelFactsFromSections(
    'level-828',
    '枕头堡',
    sections,
    'https://example.com/level-828'
  );

  // 验证基本信息
  assert.equal(facts.identity.slug, 'level-828');
  assert.equal(facts.identity.title, '枕头堡');

  // 验证空间描述
  assert.ok(facts.space.length > 0);
  assert.ok(facts.space.some(s => s.includes('建筑')));

  // 验证材质提取
  assert.ok(facts.materials.includes('枕头'));
  assert.ok(facts.materials.includes('毛毯'));

  // 验证感官规则
  assert.ok(facts.sensoryRules.some(r => r.includes('温度')));

  // 验证异常现象
  assert.ok(facts.anomalies.length > 0);
  assert.ok(facts.anomalies.some(a => a.includes('吸引力')));

  // 验证出口
  assert.ok(facts.exits.length > 0);
  assert.ok(facts.exits.some(e => e.includes('Level 11')));

  // 验证可游戏性（Level 828 应该是安全层）
  assert.equal(facts.playability.playable, true);
  assert.equal(facts.playability.category, 'safe-haven');

  // 验证元数据
  assert.equal(facts.metadata.sourceUrl, 'https://example.com/level-828');
  assert.ok(facts.metadata.contentHash.length > 0);
});

test('buildLevelFactsFromSections 识别危险层级', () => {
  const sections = {
    [STANDARD_SECTIONS.DESCRIPTION]: [
      { text: '工业走廊' },
    ],
    [STANDARD_SECTIONS.ENTITIES]: [
      { text: '该层存在攻击性实体' },
      { text: '接触可能致命' },
    ],
  };

  const facts = buildLevelFactsFromSections('level-test', '测试', sections, '');

  // 应该识别为可探索但有危险
  assert.equal(facts.playability.playable, true);
  assert.equal(facts.playability.category, 'explorable');

  // 危险内容应该进入 hazards
  assert.ok(facts.hazards.length > 0);
});

test('buildLevelFactsFromSections 处理数据不足的层级', () => {
  const sections = {
    [STANDARD_SECTIONS.DESCRIPTION]: [
      { text: '这是一个层级' },
    ],
  };

  const facts = buildLevelFactsFromSections('level-test', '测试', sections, '');

  // 数据不足应该被标记为不可玩
  assert.equal(facts.playability.playable, false);
  assert.equal(facts.playability.category, 'insufficient');
});

test('buildLevelFactsFromSections 对多行重复材质去重（复现 C-370 "混凝土、混凝土"）', () => {
  const sections = {
    [STANDARD_SECTIONS.DESCRIPTION]: [
      { text: 'Level C-370是泳池房，混凝土墙将空间切割成迷宫' },
      { text: '地面铺有瓷砖，混凝土结构无法破坏' },
      { text: '瓷砖之间的接缝笔直' },
    ],
  };

  const facts = buildLevelFactsFromSections('level-c-370', '泳池房', sections, '');

  // 混凝土在两行都出现，去重后只能有一个
  const concreteCount = facts.materials.filter((m) => m === '混凝土').length;
  assert.equal(concreteCount, 1, `混凝土应只出现一次，实际 ${concreteCount} 次`);

  const tileCount = facts.materials.filter((m) => m === '瓷砖').length;
  assert.equal(tileCount, 1, `瓷砖应只出现一次，实际 ${tileCount} 次`);
});

test('buildLevelFactsFromSections 对重复空间句去重（避免首句重复）', () => {
  const sections = {
    [STANDARD_SECTIONS.DESCRIPTION]: [
      { text: 'Level C-370是泳池房，拥有无限广延的空间' },
      { text: 'Level C-370是泳池房，拥有无限广延的空间' },
      { text: '部分区域会突然变得高度规整' },
    ],
  };

  const facts = buildLevelFactsFromSections('level-c-370', '泳池房', sections, '');

  const dupCount = facts.space.filter((s) => s.includes('无限广延')).length;
  assert.equal(dupCount, 1, `重复的空间定义句应被去重，实际 ${dupCount} 次`);
});
