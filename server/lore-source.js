import * as cheerio from 'cheerio';

export const LORE_SOURCE_VERSION = 'lore-v3-complete-dom-archive';
const clean = (value) => String(value || '').replace(/\s+/gu, ' ').trim();
const NON_CONTENT = 'script,style,iframe,form,pre,code,.licensebox,.creditRate,.page-rate-widget-box,.footnotes-footer,.toc,#comments,.comments,.list-pages-box,.options,.code,.collapsible-block-link,.yui-nav';

// The archive is not a prompt. Retain sections and complete paragraphs,
// including rules beyond the first ten blocks, then retrieve per turn.
export function extractLoreSource(html, { url = '', maxChars = 100000 } = {}) {
  const $ = cheerio.load(html);
  const root = $('#page-content').length ? $('#page-content').first() : $('body');
  const license = clean(root.find('.licensebox').text());
  // Embedded component manuals are not world facts, even when visible in HTML.
  const manuals = root.find('div[style]').filter((_, node) => /display\s*:\s*none/i.test($(node).attr('style') || '') && /使用 CSS 进行自定义/u.test($(node).text()) && /\[\[include/u.test($(node).text()));
  // Remove only innermost manuals. An outer collapsed chapter can contain a
  // manual AND thousands of words of real lore (notably interactive pages).
  const manualNodes = new Set(manuals.toArray());
  manuals.filter((_, node) => !$(node).find('div').toArray().some((child) => manualNodes.has(child))).remove();
  root.find(NON_CONTENT).remove();
  root.find('sup.footnoteref,a.footnoteref,del,s').remove();
  const headings = [];
  const entries = [];
  const seen = new Set();
  let chars = 0;
  let truncated = false;
  const conditional = (value) => /只有|仅当|如果|除非|否则|必须|不得|请勿|禁止|当.+时|(?:幻觉|错觉).{0,35}(?:包括|如下|以下)/u.test(value);
  function emit(raw, conditions = [], role = '') {
    let value = clean(raw);
    if (!value) return;
    if (conditions.length) value = `${conditions.join('；')}${/[：:；;]$/u.test(conditions.at(-1)) ? '' : '：'}${value}`;
    // A blockquote/list wrapper must not consume the budget a second time.
    const section = headings.map((heading) => heading.title);
    const key = `${section.join('/')}|${value}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (chars + value.length > maxChars || entries.length >= 4096) { truncated = true; return; }
    entries.push({ section, text: value, ...(role ? { role } : {}) });
    chars += value.length;
  }
  // Walk text in document order, including naked text/inline nodes separated
  // by BRs. A selector limited to P/LI silently lost most of C-1235's article.
  function walk(element, conditions = [], role = '') {
    let buffer = '';
    let last = '';
    const flush = () => { if (clean(buffer)) { last = clean(buffer); emit(buffer, conditions, role); } buffer = ''; };
    for (const child of $(element).contents().toArray()) {
      const tag = child.tagName || '';
      if (child.type === 'text') { buffer += child.data; continue; }
      if (child.type === 'comment') continue;
      if (/^h[1-6]$/u.test(tag)) {
        flush();
        const depth = Number(tag[1]);
        while (headings.length && headings.at(-1).depth >= depth) headings.pop();
        headings.push({ depth, title: clean($(child).text()) });
      } else if (tag === 'br' || tag === 'hr') flush();
      else if (/^(?:div|section|article|p|li|ul|ol|table|tbody|thead|tr|td|th|blockquote|dl|dt|dd)$/u.test(tag)) {
        flush();
        const inherited = /^(?:ul|ol)$/u.test(tag) && conditional(last) ? [...conditions, last] : conditions;
        const documentaryQuote = tag === 'blockquote' && /我(?!们|方|国)|日记|日志|访谈|信件|笔记残片|我的记忆/u.test($(child).text());
        walk(child, inherited, documentaryQuote ? 'documentary' : role);
        if (tag === 'p') last = clean($(child).text());
      } else buffer += $(child).text();
    }
    flush();
  }
  walk(root[0]);
  const links = root.find('a[href]').toArray().map((node) => {
    try { return { text: clean($(node).text()), url: new URL($(node).attr('href'), url).href }; } catch { return null; }
  }).filter((link) => link && /^https?:/u.test(link.url));
  const images = root.find('img').toArray().filter((node) => !/avatar|logo|icon|badge/i.test($(node).attr('src') || '')).map((node) => {
    try { return { url: new URL($(node).attr('src'), url).href, caption: clean($(node).closest('.scp-image-block').find('.scp-image-caption').text()) || clean($(node).attr('alt')) }; } catch { return null; }
  }).filter(Boolean);
  return { version: LORE_SOURCE_VERSION, url, entries, chars, truncated, links, images, license };
}

export function extractLoreEntityNames(level = {}) {
  const entries = selectLoreForTurn(level).entries;
  return [...new Set(entries.flatMap((entry) => {
    const names = [];
    for (const match of entry.text.matchAll(/(?:^|[。！？；])([\p{Script=Han}]{2,12})是(?:一[个种类只名])?[^。！？；]{0,12}实体/gu)) names.push(match[1]);
    // Explicit naming in a description is just as authoritative as a
    // separate "实体" heading. Neither form proves this turn has met it.
    for (const match of entry.text.matchAll(/(?:唯一|第[一二三四五六七八九十\d]+种|一种|友善|中立|敌对)?实体\s*(?:——|—|：|:)\s*[“「『"]?([\p{Script=Han}]{2,12})(?=[”」』"，。！？；、（(\s]|$)/gu)) {
      const prefix = entry.text.slice(Math.max(0, (match.index || 0) - 35), match.index || 0).split(/[，。！？；]/u).at(-1) || '';
      if (!/(?:没有|不存在|未发现|未见到|并无|无任何)[^，。！？；]{0,16}$/u.test(prefix)) names.push(match[1]);
    }
    return names.filter((name) => !/^(?:这里|此处|他们|她们|我们|该层级|不存在|未发现|没有)$/u.test(name));
  }))];
}

export function selectLoreForTurn(level = {}, action = '') {
  const archived = level.loreSource?.version === LORE_SOURCE_VERSION ? level.loreSource.entries || [] : [];
  // Filter at paragraph scope, BEFORE sentence extraction. A traveller's
  // concluding sentence is not an objective property of the whole level.
  // Keep the original archive intact for the information/research view.
  const entries = projectLoreEntries(archived).filter(isCurrentLoreEntry).map((entry) => entry.knowledgeCondition
    ? { ...entry, text: `${entry.knowledgeCondition.text}${/[：:]$/u.test(entry.knowledgeCondition.text) ? '' : '：'}${entry.text}` } : entry);
  const spatial = [...new Set(entries.filter((entry) => {
    const heading = entry.section?.at(-1) || '';
    return heading.length >= 2 && heading.length <= 16
      && !/描述|概述|实体|入口|出口|规则|信息|基地|组织|记录|日志|历史|附录|行动|资源|补给|性质|特性|风险|危害|温度|时间|光照|声音|等级/u.test(heading)
      && (entry.text.includes(heading) || entry.section.some((s) => /描述/u.test(s))) && /区域|房间|门厅|走廊|草地|草原|地表|建筑|森林|街道|道路|地面/u.test(entry.text);
  }).map((entry) => entry.section.at(-1)))];
  const target = spatial.filter((name) => String(action).includes(name)).sort((a, b) => b.length - a.length)[0];
  const active = (spatial.includes(level.sceneScope?.active) ? level.sceneScope.active : '')
    || spatial.find((name) => entries.some((entry) => entry.section?.includes(name) && /入口处|最先到达|最初到达/u.test(entry.text))) || target || spatial[0] || '';
  const selected = entries.filter((entry) => {
    // Logs stay available for research, never become people speaking NOW.
    if (entry.section?.some((name) => /入口|出口|日志|记录|访谈|行动|历史|结语|附录|基地|前哨|社区/u.test(name))) return false;
    const region = entry.section?.find((name) => spatial.includes(name));
    // Non-current sections remain in the archive, never as current furniture.
    return !region || region === active;
  });
  return { entries: selected, active, availableSections: spatial, totalEntries: archived.length };
}

export function isCurrentLoreEntry(entry = {}) {
  const value = String(entry.text || '');
  if (entry.role === 'documentary') return false;
  // Standalone rating widgets, usernames and captions are not scene facts.
  if (!/\p{Script=Han}/u.test(value) || (!/[。！？；:：]/u.test(value) && value.length < 25 && !/有|为|在|须|请勿|禁止|不得/u.test(value))) return false;
  if (/(?:图片|图像|照片).{0,40}(?:制作|授权|协议)|(?:CC[- ]BY|版权声明|许可协议)/iu.test(value)) return false;
  if (value.length < 45 && /(?:图片|照片)[。.]?$/u.test(value) && !/墙上|桌上|柜内|挂着|放着|贴着/u.test(value)) return false;
  if (entry.section?.some((name) => /作者|创作说明|后记|致谢|鸣谢|版权|日志|记录|访谈|结语/u.test(name))) return false;
  if (/拍摄者|提问区.{0,16}帮助|电脑自带的.{0,12}画图|彩笔.{0,24}建模|图片均为本人|试图驯服画图|^感谢[：:]/u.test(value)) return false;
  if (/(?:参考|借鉴)了?.{0,80}(?:加入|融合).{0,24}自创|创作灵感|本文作者|本文参考|图片来源|图源[：:]/u.test(value)) return false;
  if (/(?:使用|利用).{0,40}(?:查找病句|润色本文|辅助写作)|(?:AI|人工智能).{0,16}(?:辅助创作|写作声明)/u.test(value)) return false;
  if (value.length < 30 && /^(?:等级|等級|难度|難度|实体数量)[^。！？]*$/u.test(value)) return false;
  // Legacy archives did not consistently retain BLOCKQUOTE roles. A first-
  // person testimony stays documentary regardless of which verb it uses
  // ("我醒来/我写信/我冲向" are not this player's settled actions). Actual
  // printed inscriptions may retain their quoted first-person wording.
  const firstPerson = /(?<!自|忘|无|唯|大|小)我(?!们|方|国|行|故)/u.test(value);
  const physicalQuoteCarrier = /(?:屏幕|告示|招牌|标牌|墙上|牌子|碑上).{0,20}(?:写着|印着|刻着|显示)[：:，,]?[“「『]/u.test(value);
  if (firstPerson && !physicalQuoteCarrier) return false;
  return true;
}

/** Read projection for legacy complete archives. A recovered text keeps its
 * attribution across paragraph breaks; naked BR-separated testimony cannot
 * donate its third-person sentences to today's environment. Raw data stays
 * intact and headings/explicit end markers delimit the documentary scope. */
export function projectLoreEntries(entries = []) {
  let documentarySection = null;
  let perceptionList = null;
  return entries.map((entry, index) => {
    const section = (entry.section || []).join('/');
    if (perceptionList?.section !== section
      || /^(?:根据|研究|已知|另外|此外|除此之外|由于|综上|在.{0,20}中[，,])|(?:CO[₂2]|化验分析)/u.test(entry.text || '')) perceptionList = null;
    if (section !== documentarySection) documentarySection = null;
    if (/^(?:以上(?:记录|日记|文本|引文).{0,8}结束|返回当前描述|当前现场概述)/u.test(entry.text || '')) documentarySection = null;
    const introducesRecoveredText = /(?:日记|日志|信件|手记|笔记|文本|文字|信息).{0,55}(?:转录|摘录|内容如下|记录如下|拼接复原|复原完成)|(?:日记|日志|信件|手记).{0,35}(?:被发现|被找到)/u.test(entry.text || '');
    const witnessFollows = entries.slice(index + 1, index + 10).some((next) =>
      (next.section || []).join('/') === section && /我的|我便|我丢下|我记得|我看见|我曾|围绕着我/u.test(next.text || ''));
    if (introducesRecoveredText && witnessFollows) documentarySection = section;
    const priorCondition = perceptionList;
    if (/(?:幻觉|错觉).{0,35}(?:包括|如下|以下).*[：:]$/u.test(entry.text || '')) {
      perceptionList = { text: entry.text, entryIndex: index, section };
    }
    const projected = priorCondition ? { ...entry, knowledgeCondition: priorCondition } : entry;
    return documentarySection === section || entry.role === 'documentary' ? { ...projected, role: 'documentary' } : projected;
  });
}

export function hasCompleteLore(level = {}) {
  return level.loreSource?.version === LORE_SOURCE_VERSION && level.loreSource.entries?.length > 0 && level.loreSource.truncated === false;
}
