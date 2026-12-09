import * as cheerio from 'cheerio';
import { sourcePageUrl } from './lore-library.js';

// This is a conservative source compiler, not a replacement for MediaWiki's
// renderer. Its output deliberately has no validated DOM `loreSource` field.
export const WIKITEXT_MATERIAL_VERSION = 'wikitext-material-v1-conservative';
const clean = (value) => String(value ?? '').replace(/\s+/gu, ' ').trim();
const normalizeTitle = (value) => clean(value).replace(/_/gu, ' ');
const decode = (value) => cheerio.load(String(value), {}, false).root().text();
const attributes = (value) => Object.fromEntries([...String(value).matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gu)].map((m) => [m[1].toLowerCase(), m[2] ?? m[3] ?? m[4]]));

function pageURL(sourceId, title, siteInfo) {
  if (['fandom-zh', 'backroomszh-org'].includes(sourceId)) return sourcePageUrl(sourceId, title);
  const base = siteInfo?.base;
  if (base) {
    const parsed = new URL(base);
    if (!['https:', 'http:'].includes(parsed.protocol)) throw new Error('invalid_site_base');
    const marker = parsed.pathname.indexOf('/wiki/');
    if (marker >= 0) return `${parsed.origin}${parsed.pathname.slice(0, marker)}/wiki/${encodeURIComponent(title.replace(/ /gu, '_'))}`;
    // Do not invent a pretty-link route when the dump identifies index.php.
    if (/\/index\.php$/u.test(parsed.pathname)) {
      parsed.search = '';
      parsed.searchParams.set('title', title);
      return parsed.href;
    }
    return `${parsed.origin}/${encodeURIComponent(title.replace(/ /gu, '_'))}`;
  }
  throw new Error('unknown_source_requires_site_base');
}

function splitTopLevel(value, delimiter = '|') {
  const parts = [];
  let start = 0;
  let braces = 0;
  let brackets = 0;
  for (let i = 0; i < value.length; i++) {
    const pair = value.slice(i, i + 2);
    if (pair === '{{') { braces++; i++; }
    else if (pair === '}}') { braces--; i++; }
    else if (pair === '[[') { brackets++; i++; }
    else if (pair === ']]') { brackets--; i++; }
    else if (value[i] === delimiter && braces === 0 && brackets === 0) { parts.push(value.slice(start, i)); start = i + 1; }
  }
  parts.push(value.slice(start));
  return parts;
}

function balancedEnd(value, start, open, close) {
  let depth = 1;
  for (let i = start + open.length; i < value.length; i++) {
    if (/^<nowiki\b/iu.test(value.slice(i))) {
      const tag = value.slice(i).match(/^<nowiki\b[^>]*>/iu)?.[0];
      if (tag && !/\/\s*>$/u.test(tag)) {
        const end = value.toLowerCase().indexOf('</nowiki>', i + tag.length);
        if (end >= 0) { i = end + 8; continue; }
      }
    }
    if (value.startsWith('<!--', i)) {
      const end = value.indexOf('-->', i + 4);
      if (end >= 0) { i = end + 2; continue; }
    }
    if (value.startsWith(open, i)) { depth++; i += open.length - 1; }
    else if (value.startsWith(close, i)) {
      depth--; i += close.length - 1;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

export function compileWikitextMaterial(page, { sourceId = 'fandom-zh', siteInfo = {}, dumpProvenance = {}, templates } = {}) {
  if (!page || typeof page.text !== 'string' || !normalizeTitle(page.title)) throw new Error('invalid_wikitext_page');
  const pageTitle = normalizeTitle(page.title);
  const sourceURL = pageURL(sourceId, pageTitle, siteInfo);
  const canon = sourceId === 'fandom-zh' ? 'fandom' : sourceId === 'backroomszh-org' ? 'backroomszh' : sourceId;
  const unresolved = [];
  const entries = [];
  const sections = [];
  const links = [];
  const imageReferences = [];
  const fileReferences = [];
  const footnotes = [];
  const tables = [];
  const templateReferences = [];
  const categories = [];
  const attribution = [];
  const metadata = [];
  const interlanguageLinks = [];
  const headings = [];
  const tokenMap = new Map();
  let tokenCounter = 0;
  const sectionPath = () => headings.filter(Boolean);
  const diagnostic = (type, raw, details = {}) => {
    const record = { id: `unresolved-${unresolved.length + 1}`, type, raw, section: sectionPath(), sourceURL, ...details };
    unresolved.push(record);
    return record.id;
  };
  const token = (text, extras = {}) => {
    const key = `\uE000${++tokenCounter}\uE001`;
    tokenMap.set(key, { text, ...extras });
    return key;
  };
  const restoreRaw = (value) => String(value).replace(/\uE000\d+\uE001/gu, (key) => {
    const record = tokenMap.get(key);
    return record ? restoreRaw(record.originalRaw ?? record.rawMarkup ?? record.text) : key;
  });
  const noteByName = new Map();
  const templateSnapshot = (name) => templates instanceof Map ? templates.get(name) : templates?.[name];
  let currentRole = 'source-text';
  function safeLinkURL(target, raw, refs, { allowFragment = false } = {}) {
    const restoredTarget = restoreRaw(target);
    const pieces = allowFragment ? restoredTarget.split('#') : [restoredTarget];
    const title = pieces[0] || (allowFragment ? pageTitle : '');
    let reason = null;
    // A parameter expression is not a literal MediaWiki page identity. Keep
    // its source but never fabricate a URL or reject the enclosing article.
    if (/[{}\[\]<>\uE000\uE001]/u.test(restoredTarget)) reason = 'constructed_or_unknown_target';
    if (!reason) {
      try {
        const url = pageURL(sourceId, title, siteInfo);
        return pieces.length > 1 ? `${url}#${encodeURIComponent(pieces.slice(1).join('#'))}` : url;
      } catch (error) { reason = error.message || 'invalid_page_title'; }
    }
    const id = diagnostic('invalid_link_target', restoreRaw(raw), { target: restoredTarget, reason });
    refs?.unresolvedIds.push(id);
    return null;
  }
  const addFileReference = (record, refs) => {
    const extension = record.fileName.split('.').at(-1)?.toLowerCase();
    const mediaKind = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'avif', 'bmp', 'tif', 'tiff'].includes(extension) ? 'image'
      : ['mp3', 'wav', 'ogg', 'oga', 'flac', 'm4a'].includes(extension) ? 'audio'
      : ['mp4', 'webm', 'ogv', 'mov'].includes(extension) ? 'video' : 'unknown';
    const file = { ...record, id: `file-${fileReferences.length + 1}`, mediaKind };
    fileReferences.push(file);
    if (mediaKind === 'unknown' || /[{}\[\]<>#\u0000-\u001f]/u.test(file.fileName) || /^(?:class|style|alt|link)\s*=/iu.test(file.fileName)) {
      file.status = 'unsupported-file-reference';
      refs.unresolvedIds.push(diagnostic('unsupported_file_reference', record.raw, { fileName: file.fileName }));
    } else if (mediaKind === 'image' && file.filePageURL) { imageReferences.push(file); refs.imageIds.push(file.id); }
    return file;
  };

  function render(value, refs = { footnoteIds: [], unresolvedIds: [], templateIds: [], imageIds: [] }, depth = 0) {
    if (depth > 16) { refs.unresolvedIds.push(diagnostic('markup_nesting_limit', value)); return '[未解析的嵌套标记]'; }
    let output = '';
    for (let i = 0; i < value.length;) {
      if (value.startsWith('\uE000', i)) {
        const end = value.indexOf('\uE001', i);
        const metadata = tokenMap.get(value.slice(i, end + 1));
        if (metadata) {
          output += metadata.rawMarkup !== undefined ? render(metadata.rawMarkup, refs, depth + 1) : metadata.text;
          for (const key of ['footnoteIds', 'unresolvedIds', 'templateIds', 'imageIds']) refs[key].push(...(metadata[key] || []));
          i = end + 1; continue;
        }
      }
      if (value.startsWith('{{', i)) {
        const end = balancedEnd(value, i, '{{', '}}');
        const syntax = value.slice(i, end < 0 ? value.length : end);
        const raw = restoreRaw(syntax);
        const parts = splitTopLevel(syntax.slice(2, end < 0 ? undefined : -2));
        const name = normalizeTitle(parts[0]).replace(/^(?:Template|模板):/iu, '');
        const supplied = templateSnapshot(name);
        const templateText = typeof supplied === 'string' ? supplied : supplied?.text;
        // Only explicit, argument-free, plain-text snapshots can be expanded.
        // Never infer template meanings, arguments, parser functions or defaults.
        const expanded = end >= 0 && parts.length === 1 && typeof templateText === 'string' && templateText.length <= 10000 && !/[{}\[\]<>|#*=\n\r]/u.test(templateText);
        const reference = { id: `template-${templateReferences.length + 1}`, name, raw, section: sectionPath(), sourceURL, expanded, revisionId: supplied?.revisionId ?? null };
        templateReferences.push(reference);
        refs.templateIds.push(reference.id);
        const parameterPairs = parts.slice(1).map((part) => { const split = part.indexOf('='); return split > 0 ? [clean(part.slice(0, split)), part.slice(split + 1)] : null; }).filter(Boolean);
        reference.parameters = Object.fromEntries(parameterPairs.map(([key, value]) => [key, restoreRaw(value)]));
        const parameterImage = ['Blurimage', 'Background', 'Class Custom Image', 'Blurquote'].includes(name) && typeof templateText === 'string'
          ? name === 'Blurquote' ? 'image' : name === 'Class Custom Image' ? 'bg-image' : 'file' : null;
        // This is extraction of an explicit image reference, not expansion of
        // the template. A matching real template snapshot proves which named
        // parameter supplies [[File:...]]; no default filename is invented.
        if (parameterImage && templateText.includes(`[[File:{{{${parameterImage}`) && reference.parameters[parameterImage] && !/[{}\[\]\n]/u.test(reference.parameters[parameterImage])) {
          const fileName = clean(reference.parameters[parameterImage]);
          const caption = clean(render(reference.parameters.caption || '', refs, depth + 1));
          addFileReference({ fileName, target: `File:${fileName}`, raw, caption, section: sectionPath(), sourceURL, filePageURL: safeLinkURL(`File:${fileName}`, raw, refs), originalURL: null, status: 'file-reference-only', templateId: reference.id, role: name === 'Blurimage' ? 'source-illustration' : 'page-decoration' }, refs);
        }
        if (name === 'Collapse' && typeof templateText === 'string' && templateText.includes('{{{body') && reference.parameters.body && /(?:作者|著作|协议|授权|署名|credits)/iu.test(reference.parameters.initial || '')) {
          const bodyRefs = { footnoteIds: [], unresolvedIds: [], templateIds: [], imageIds: [] };
          const bodyText = clean(render(reference.parameters.body, bodyRefs, depth + 1));
          attribution.push({ templateId: reference.id, text: bodyText, raw: restoreRaw(reference.parameters.body), section: sectionPath(), sourceURL, parsedBy: 'explicit-verified-template-body', unresolvedIds: bodyRefs.unresolvedIds });
        }
        if (expanded) output += templateText;
        else {
          const id = diagnostic(end < 0 ? 'unclosed_template' : 'unexpanded_template', raw, { name, templateId: reference.id });
          refs.unresolvedIds.push(id);
          const role = /^(?:CSS\d*|DISPLAYTITLE:|Underline|Clear|.*Theme|Redirect|Footnotes|Background|.*credits|Class |CustomClass|Alt Class|.*class\b)/iu.test(name) ? 'page-metadata' : 'unresolved-content';
          reference.role = role;
          metadata.push({ type: 'template', templateId: reference.id, role, raw, parameters: reference.parameters, section: sectionPath(), sourceURL });
          if (role !== 'page-metadata') output += `[未展开模板：${name || '未知'}]`;
        }
        i = end < 0 ? value.length : end; continue;
      }
      if (value.startsWith('[[', i)) {
        const end = balancedEnd(value, i, '[[', ']]');
        if (end < 0) { refs.unresolvedIds.push(diagnostic('unclosed_link', value.slice(i))); output += value.slice(i); break; }
        const raw = value.slice(i, end);
        const parts = splitTopLevel(raw.slice(2, -2));
        const target = normalizeTitle(parts.shift());
        if (/^(?:File|Image|文件|檔案|图像|圖像):/iu.test(target)) {
          const fileName = target.replace(/^[^:]+:/u, '');
          const captionParts = parts.filter((part) => !/^(?:thumb|thumbnail|frame|framed|frameless|border|left|right|center|none|缩略图|縮圖|\d+(?:x\d+)?px|upright|(?:alt|link|page|class|style|lang|manualthumb|start|end|thumbtime)\s*=)/iu.test(clean(part)));
          const caption = captionParts.length ? render(captionParts.at(-1), refs, depth + 1) : '';
          addFileReference({ fileName: restoreRaw(fileName), target: restoreRaw(target), raw: restoreRaw(raw), options: parts.map(restoreRaw), caption: clean(caption), section: sectionPath(), sourceURL, filePageURL: safeLinkURL(target, raw, refs), originalURL: null, status: 'file-reference-only' }, refs);
          output += caption ? `[图片：${caption}]` : '';
        } else if (/^(?:Category|分类|分類):/iu.test(target)) categories.push({ target, raw, section: sectionPath(), sourceURL });
        else if (/^(?:[a-z]{2,3}(?:-[a-z]+)?):/iu.test(target)) interlanguageLinks.push({ target, raw, section: sectionPath(), sourceURL });
        else {
          const label = render(parts.length ? parts.at(-1) : target, refs, depth + 1);
          const unknownNamespace = /^(?:[a-z][\w-]*:)/iu.test(target) && !/^(?:Level|Entity|Object|层级|实体|物品):/iu.test(target);
          const url = unknownNamespace && !/[{}\uE000\uE001]/u.test(target) ? null : safeLinkURL(target, raw, refs, { allowFragment: true });
          links.push({ target: restoreRaw(target), label: clean(label), raw: restoreRaw(raw), section: sectionPath(), sourceURL, url });
          output += label;
        }
        i = end; continue;
      }
      if (value[i] === '[' && /^\[https?:\/\//iu.test(value.slice(i))) {
        const end = value.indexOf(']', i);
        if (end >= 0) {
          const raw = value.slice(i, end + 1);
          const matched = raw.match(/^\[(https?:\/\/\S+?)(?:\s+([\s\S]*))?\]$/iu);
          if (matched) { const label = render(matched[2] || matched[1], refs, depth + 1); links.push({ url: matched[1], label: clean(label), raw, section: sectionPath(), sourceURL, external: true }); output += label; i = end + 1; continue; }
        }
      }
      if (value.startsWith('<!--', i)) {
        const end = value.indexOf('-->', i + 4);
        if (end < 0) { refs.unresolvedIds.push(diagnostic('unclosed_comment', value.slice(i))); break; }
        i = end + 3; continue;
      }
      if (value[i] === '<') {
        const matched = value.slice(i).match(/^<\/?([a-z][\w-]*)\b[^>]*>/iu);
        if (matched) {
          const tag = matched[1].toLowerCase();
          if (tag === 'br') output += '\n';
          else if (['div', 'span', 'center', 'blockquote', 'big', 'code'].includes(tag)) {
            metadata.push({ type: 'html-layout', tag, raw: matched[0], section: sectionPath(), sourceURL });
            if (['div', 'p', 'blockquote'].includes(tag)) output += '\n';
          } else if (!['b', 'i', 'u', 's', 'small', 'sup', 'sub', 'p'].includes(tag)) refs.unresolvedIds.push(diagnostic('unsupported_html_tag', matched[0], { tag }));
          i += matched[0].length; continue;
        }
      }
      output += value[i++];
    }
    return decode(output.replace(/'{2,5}/gu, ''));
  }

  // Refs are opaque while block parsing: headings and newlines in a note must
  // not become current-level paragraphs. Forward named references are resolved
  // after the whole source has been visited.
  const withNotes = page.text.replace(/<ref\b([^>]*?)(?:\/\s*>|>([\s\S]*?)<\/ref\s*>)/giu, (raw, attrs, body) => {
    const { name = '', group = '' } = attributes(attrs);
    const key = `${group}:${name}`;
    let note = name ? noteByName.get(key) : null;
    if (!note) {
      note = { id: `footnote-${footnotes.length + 1}`, name: name || null, group: group || null, rawDefinitions: [], text: '', rawText: '', sourceURL, referencedBy: [], defined: false };
      footnotes.push(note);
      if (name) noteByName.set(key, note);
    }
    if (body !== undefined) {
      note.rawDefinitions.push(raw);
      if (note.defined && note.rawText !== body) diagnostic('conflicting_named_footnote', raw, { footnoteId: note.id });
      else { note.rawText = body; note.defined = true; }
    }
    return token(`[注:${note.id}]`, { footnoteIds: [note.id], originalRaw: raw });
  });
  const redirectMatch = page.text.match(/^\s*#(?:REDIRECT|重定向|重新導向)\s*\[\[([^\]]+)\]\]/iu);
  if (redirectMatch) diagnostic('redirect_page', redirectMatch[0], { target: normalizeTitle(redirectMatch[1].split('|')[0]) });
  if (Number(page.ns ?? page.namespace ?? 0) !== 0) diagnostic('non_article_namespace', '', { namespace: page.ns ?? page.namespace });
  // Protect entire multi-line syntax before paragraph and heading splitting.
  // Otherwise CSS braces or template parameters can leak into source facts.
  let protectedText = '';
  for (let i = 0; i < withNotes.length;) {
    const nowiki = withNotes.slice(i).match(/^<nowiki\b[^>]*>([\s\S]*?)<\/nowiki\s*>/iu);
    const comment = withNotes.startsWith('<!--', i) ? withNotes.indexOf('-->', i + 4) : -1;
    if (nowiki) { protectedText += token(nowiki[1].replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;'), { originalRaw: nowiki[0] }); i += nowiki[0].length; continue; }
    if (comment >= 0) { protectedText += token('', { originalRaw: withNotes.slice(i, comment + 3) }); i = comment + 3; continue; }
    const open = withNotes.startsWith('{{', i) ? '{{' : withNotes.startsWith('[[', i) ? '[[' : null;
    if (open) {
      const end = balancedEnd(withNotes, i, open, open === '{{' ? '}}' : ']]');
      if (end >= 0) { protectedText += token('', { rawMarkup: withNotes.slice(i, end) }); i = end; continue; }
    }
    protectedText += withNotes[i++];
  }
  protectedText = protectedText.replace(/__(?:NOTOC|TOC|NOEDITSECTION|FORCETOC|NOGALLERY)__/giu, (raw) => { metadata.push({ type: 'behavior-switch', raw, sourceURL }); return ''; });
  const lines = protectedText.split(/\r?\n/u);
  let paragraph = [];
  let listAncestors = [];
  function addEntry(raw, kind = 'paragraph', extra = {}) {
    const refs = { footnoteIds: [], unresolvedIds: [], templateIds: [], imageIds: [] };
    const text = clean(render(raw, refs));
    if (!text) return null;
    const credit = /(?:作者|译者|翻译|重译|原译|原著|重写者?|署名|著作|校对|图片来源|图像来源|授权|協議|协议)\s*[:：]/u.test(text) || /(?:author|translated by|CC[- ]?BY|public domain)\s*[:：(]/iu.test(text);
    if (/(?:打开|关闭|开启|查看).{0,20}(?:作者|著作|协议|授权)/u.test(text)) currentRole = 'attribution';
    const role = credit ? 'attribution' : currentRole === 'source-text' && /(?:日记|笔记|记录|附记|附加信息|日志|访谈)/u.test(sectionPath().join('/')) ? 'documentary' : currentRole;
    const entry = { id: `entry-${entries.length + 1}`, kind, role, section: sectionPath(), sourceURL, raw: restoreRaw(raw), text, ...extra, ...Object.fromEntries(Object.entries(refs).map(([key, ids]) => [key, [...new Set(ids)]])), resolved: refs.unresolvedIds.length === 0 };
    entries.push(entry);
    for (const id of refs.footnoteIds) footnotes.find((note) => note.id === id)?.referencedBy.push(entry.id);
    if (role === 'attribution') attribution.push({ entryId: entry.id, text, section: entry.section, sourceURL });
    return entry;
  }
  const flush = () => { if (paragraph.length) { addEntry(paragraph.join('\n')); paragraph = []; } };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const heading = line.match(/^(={1,6})\s*(.*?)\s*\1\s*$/u);
    if (heading) {
      flush(); listAncestors = [];
      currentRole = 'source-text';
      const level = heading[1].length;
      const refs = { footnoteIds: [], unresolvedIds: [], templateIds: [], imageIds: [] };
      const title = clean(render(heading[2], refs));
      headings.length = level - 1; headings[level - 1] = title;
      sections.push({ id: `section-${sections.length + 1}`, title, depth: level, path: sectionPath(), raw: line, sourceURL, unresolvedIds: refs.unresolvedIds });
      continue;
    }
    if (/^\s*\{\|/u.test(line)) {
      flush(); listAncestors = [];
      const block = [line];
      while (index + 1 < lines.length && !/^\s*\|\}/u.test(block.at(-1))) block.push(lines[++index]);
      const raw = restoreRaw(block.join('\n'));
      // Even apparently simple tables may encode rowspan/colspan, styling or
      // nested conditions. Preserve whole syntax until a table renderer exists.
      const id = diagnostic('unparsed_table', raw, { closed: /^\s*\|\}/u.test(block.at(-1)) });
      tables.push({ raw, section: sectionPath(), sourceURL, unresolvedId: id });
      continue;
    }
    if (/^\s*<gallery\b/iu.test(line)) {
      flush(); listAncestors = [];
      const start = line;
      if (!/^\s*<gallery\s*>\s*$/iu.test(start)) diagnostic('gallery_attributes_unparsed', start);
      let closed = false;
      for (index++; index < lines.length; index++) {
        if (/^\s*<\/gallery\s*>/iu.test(lines[index])) { closed = true; break; }
        const item = lines[index].trim();
        if (item && /^(?:File|Image|文件|檔案|图像|圖像):/iu.test(item)) addEntry(`[[${item}]]`, 'image-caption');
        else if (item && /\.(?:jpe?g|png|gif|webp|svg|avif|bmp)(?:\||$)/iu.test(item)) addEntry(`[[File:${item}]]`, 'image-caption');
        else if (item) diagnostic('unparsed_gallery_line', item);
      }
      if (!closed) diagnostic('unclosed_gallery', start);
      continue;
    }
    if (/^\s*(?:<references\b[^>]*\/?\s*>|<\/references\s*>)\s*$/iu.test(line)) { flush(); continue; }
    const list = line.match(/^([*#;:]+)\s*(.*)$/u);
    if (list && !/^#(?:REDIRECT|重定向|重新導向)/iu.test(line)) {
      flush();
      const prefix = list[1];
      listAncestors = listAncestors.slice(0, prefix.length - 1);
      // A nested line without a real parent must not gain fabricated context.
      const missingParent = prefix.length > 1 && !listAncestors[prefix.length - 2] ? diagnostic('list_missing_parent', restoreRaw(line)) : null;
      const parentEntryIds = listAncestors.filter(Boolean).map((item) => item.id);
      const entry = addEntry(list[2], 'list-item', { listPrefix: prefix, depth: prefix.length, parentEntryIds });
      if (entry && missingParent) { entry.unresolvedIds.push(missingParent); entry.resolved = false; }
      listAncestors[prefix.length - 1] = entry;
      continue;
    }
    if (!line.trim()) { flush(); listAncestors = []; continue; }
    listAncestors = [];
    if (/^\s*----+\s*$/u.test(line)) { flush(); continue; }
    paragraph.push(line);
  }
  flush();
  for (const note of footnotes) {
    if (!note.defined) { note.unresolvedIds = [diagnostic('undefined_named_footnote', '', { footnoteId: note.id, name: note.name })]; note.resolved = false; continue; }
    const refs = { footnoteIds: [], unresolvedIds: [], templateIds: [], imageIds: [] };
    note.text = clean(render(note.rawText, refs));
    note.unresolvedIds = refs.unresolvedIds;
    note.resolved = refs.unresolvedIds.length === 0;
  }
  // Parent conditions remain linked, not flattened away into unrelated facts.
  for (const entry of entries) {
    for (const id of entry.footnoteIds) {
      const note = footnotes.find((item) => item.id === id);
      if (note) {
        note.sections ||= [];
        if (!note.sections.some((path) => JSON.stringify(path) === JSON.stringify(entry.section))) note.sections.push(entry.section);
        if (!note.resolved) { entry.unresolvedIds.push(...note.unresolvedIds); entry.resolved = false; }
      }
    }
    const parents = (entry.parentEntryIds || []).map((id) => entries.find((item) => item.id === id)).filter(Boolean);
    entry.contextText = [...parents.map((item) => item.text), entry.text].join(' → ');
    if (parents.some((item) => !item.resolved)) entry.resolved = false;
  }
  const rawArchive = { format: 'mediawiki-wikitext', text: page.text, pageTitle, namespace: page.ns ?? page.namespace ?? 0, pageId: page.id ?? page.pageId ?? null, revisionId: page.revisionId ?? null, timestamp: page.timestamp ?? null, contributor: page.contributor ?? null, sourceURL, dumpProvenance: { ...dumpProvenance } };
  const completeness = { rawPreserved: true, compiledComplete: unresolved.length === 0 && !redirectMatch && entries.length > 0, unresolvedCount: unresolved.length, unresolved, validatedForGame: false, imagesVerified: false, scope: 'conservative-wikitext-only; no MediaWiki expansion, semantic validation or image binary validation' };
  const material = { version: WIKITEXT_MATERIAL_VERSION, sourceId, canon, language: siteInfo.lang || siteInfo.language || 'zh', pageTitle, title: pageTitle, url: sourceURL, sourcePageKey: `${sourceId}:${pageTitle}`, pageId: page.id ?? page.pageId ?? null, revisionId: page.revisionId ?? null, timestamp: page.timestamp ?? null, rawWikitext: page.text, rawArchive, sections, entries, chars: entries.reduce((total, entry) => total + entry.text.length, 0), links, footnotes, imageReferences, fileReferences, tables, templateReferences, categories, attribution, metadata, interlanguageLinks, contributor: page.contributor ?? null, provenance: { siteInfo: { ...siteInfo }, dump: { ...dumpProvenance } } };
  return { material, completeness };
}
