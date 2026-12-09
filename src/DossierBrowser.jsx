import { useEffect, useRef, useState } from 'react';
import LevelIntro from './LevelIntro.jsx';

const PAGE_SIZE = 12;
const dateLabel = (value) => {
  const time = Date.parse(value || '');
  return Number.isFinite(time) ? new Date(time).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '版本日期未记录';
};
async function readJSON(url, signal) {
  const response = await fetch(url, { signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.detail || '档案暂时无法读取。');
  return data;
}

export default function DossierBrowser({ currentTitle = '', initiallyOpen = false }) {
  const [open, setOpen] = useState(initiallyOpen === true);
  const [source, setSource] = useState('wikidot-cn');
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('');
  const [offset, setOffset] = useState(0);
  const [catalog, setCatalog] = useState(null);
  const [selected, setSelected] = useState('');
  const [dossier, setDossier] = useState(null);
  const [primaryLevel, setPrimaryLevel] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const dialogRef = useRef(null);
  const searchRef = useRef(null);
  const articleRef = useRef(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (open) { if (!dialog.open) dialog.showModal(); searchRef.current?.focus(); }
    else if (dialog.open) dialog.close();
  }, [open]);
  useEffect(() => {
    if (!open || selected) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(new Error('档案读取超时，请重试。')), 10000);
    setError(''); setLoading(true);
    const debounce = window.setTimeout(() => {
      const params = new URLSearchParams({ q: query, kind, offset: String(offset), limit: String(PAGE_SIZE) });
      readJSON(`/api/library/${source === 'wikidot-cn' ? 'levels' : 'dossiers'}?${params}`, controller.signal)
        .then((data) => { if (!controller.signal.aborted) setCatalog(data); })
        .catch((caught) => { if (!controller.signal.aborted || controller.signal.reason?.message?.includes('超时')) setError(caught.message || '档案读取失败。'); })
        .finally(() => { if (!controller.signal.aborted || controller.signal.reason?.message?.includes('超时')) setLoading(false); });
    }, 180);
    return () => { window.clearTimeout(timeout); window.clearTimeout(debounce); controller.abort(); };
  }, [open, selected, query, kind, offset, retry, source]);
  useEffect(() => {
    if (!open || !selected) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(new Error('档案读取超时，请重试。')), 10000);
    setDossier(null); setPrimaryLevel(null); setLoading(true); setError('');
    readJSON(`/api/library/${source === 'wikidot-cn' ? 'levels' : 'dossiers'}/${encodeURIComponent(selected)}`, controller.signal)
      .then((data) => { if (!controller.signal.aborted) { setDossier(data.dossier || null); setPrimaryLevel(data.level || null); articleRef.current?.scrollTo(0, 0); } })
      .catch((caught) => { if (!controller.signal.aborted || controller.signal.reason?.message?.includes('超时')) setError(caught.message || '档案读取失败。'); })
      .finally(() => { if (!controller.signal.aborted || controller.signal.reason?.message?.includes('超时')) setLoading(false); });
    return () => { window.clearTimeout(timeout); controller.abort(); };
  }, [open, selected, retry, source]);
  function search(value) { setQuery(value); setOffset(0); setSelected(''); setCatalog(null); setDossier(null); setPrimaryLevel(null); setError(''); setLoading(true); }
  function changeSource(value) { setSource(value); setSelected(''); setCatalog(null); setDossier(null); setPrimaryLevel(null); setKind(''); setOffset(0); setError(''); }
  return <>
    <button type="button" className="dossier-trigger" onClick={() => setOpen(true)}>档案馆</button>
    <dialog ref={dialogRef} className="dossier-dialog" aria-labelledby="dossier-heading"
      onCancel={(event) => { event.preventDefault(); setOpen(false); }} onClose={() => setOpen(false)}>
      <div className="dossier-heading">
        <div><span className="dossier-eyebrow">{source === 'wikidot-cn' ? '当前游戏的来源资料' : '一份来自另一版本的记录'}</span><h2 id="dossier-heading">后室档案馆</h2></div>
        <button type="button" className="dossier-link" onClick={() => setOpen(false)} aria-label="关闭档案馆">关闭</button>
      </div>
      <div className="dossier-source-tabs" role="tablist" aria-label="资料来源">
        <button type="button" role="tab" aria-selected={source === 'wikidot-cn'} onClick={() => changeSource('wikidot-cn')}>游戏信源 · Wikidot</button>
        <button type="button" role="tab" aria-selected={source === 'fandom-zh'} onClick={() => changeSource('fandom-zh')}>其他版本 · Fandom</button>
      </div>
      <p className="dossier-notice">{source === 'wikidot-cn'
        ? '中文后室 Wikidot · 只读归档。可以直接查阅层级介绍，不需要先生成正文或图片，也不会更改游戏进度。'
        : 'Fandom 中文 · 独立版本。与当前游戏的 Wikidot 设定分开，记载不代表眼前的现场。'}</p>
      <div className="dossier-search">
        <label className="sr-only" htmlFor={`dossier-search-${currentTitle ? 'game' : 'intro'}`}>搜索层级、实体或关键词</label>
        <input ref={searchRef} id={`dossier-search-${currentTitle ? 'game' : 'intro'}`} value={query}
          onChange={(event) => search(event.target.value)} placeholder="层级编号、实体，或“泳池”“声音”" maxLength={80} />
        {source === 'fandom-zh' && <select aria-label="档案类型" value={kind} onChange={(event) => { setKind(event.target.value); setOffset(0); setSelected(''); }}>
          <option value="">全部资料</option><option value="level">层级</option><option value="related">实体与关联资料</option>
        </select>}
      </div>
      {currentTitle && !selected && <button type="button" className="dossier-link dossier-current"
        onClick={() => { changeSource('fandom-zh'); search(currentTitle.match(/Level\s+(?:[A-Z]+[ -]?)?\d+(?:\.\d+)?/iu)?.[0] || currentTitle); }}>查找当前层级的其他版本</button>}
      <div className="dossier-body" ref={articleRef} aria-busy={loading}>
        {loading && <p className="dossier-muted" role="status">正在读取本地档案…</p>}
        {error && <div role="alert"><p>{error}</p><button type="button" className="dossier-link" onClick={() => setRetry((value) => value + 1)}>重试读取</button></div>}
        {selected && <button type="button" className="dossier-link dossier-back" onClick={() => setSelected('')}>← 返回目录</button>}
        {!selected && catalog && <>
          <p className="dossier-count">{catalog.total}份匹配档案{source === 'wikidot-cn' ? ' · 当前游戏信源的本地归档' : ` · 备份版本 ${dateLabel(catalog.editionDate)}`}</p>
          {catalog.total === 0 && <p>{catalog.catalogTotal ? '没有匹配的档案。试试其他编号或关键词。' : '资料库尚未准备完成，现有游戏仍可照常探索。'}</p>}
          <div className="dossier-grid">{catalog.entries.map((entry) => <button key={entry.id} type="button" className="dossier-card" disabled={loading} onClick={() => setSelected(entry.id)}>
            <span>{entry.kind === 'level' ? '层级' : '关联资料'}{entry.redirect ? ' · 别名' : ''}</span>
            <h3>{entry.pageTitle}</h3><p>{entry.preview}</p>{entry.partial && <small>部分内容待解析</small>}
          </button>)}</div>
          {catalog.total > PAGE_SIZE && <nav className="dossier-pagination" aria-label="档案翻页">
            <button type="button" disabled={offset === 0 || loading} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>上一页</button>
            <span>{Math.floor(offset / PAGE_SIZE) + 1} / {Math.ceil(catalog.total / PAGE_SIZE)}</span>
            <button type="button" disabled={offset + PAGE_SIZE >= catalog.total || loading} onClick={() => setOffset(offset + PAGE_SIZE)}>下一页</button>
          </nav>}
        </>}
        {selected && primaryLevel && <article className="dossier-article">
          <h3>{primaryLevel.title}</h3><LevelIntro level={primaryLevel} />
        </article>}
        {selected && dossier && <article className="dossier-article">
          <h3>{dossier.pageTitle}</h3>
          <p className="dossier-count">页面修订 {dateLabel(dossier.revisedAt)} · 来源 {dossier.sourceLabel}</p>
          {dossier.coverage.partial && <p className="dossier-coverage">本页仍有{dossier.coverage.unresolved}处模板或语法待解析。以下为可读片段，不代表原页全部内容。</p>}
          {dossier.redirect && <p className="dossier-alias">本标题指向 {dossier.redirect.id
            ? <button type="button" className="dossier-link" onClick={() => setSelected(dossier.redirect.id)}>{dossier.redirect.title} →</button> : dossier.redirect.title}</p>}
          {dossier.groups.filter((group) => group.blocks.length > 0).map((group) => <section key={group.id}>
            <h4>{group.label}</h4>
            {group.id === 'routes' && <p className="dossier-muted">路径是这一版本的记载，不是当前回合已发现的出口。</p>}
            {group.blocks.map((block) => <div className="dossier-block" key={block.id}>
              {block.section.length > 0 && <small>{block.section.join(' / ')}</small>}
              <p>{block.text}</p>
              {block.partial && <span className="dossier-muted">该段有未展开内容，需结合原页核对。</span>}
              {block.notes.map((note) => <p className="dossier-footnote" key={note.id}>注：{note.text || '此条注释尚未解析。'}</p>)}
            </div>)}
          </section>)}
          {dossier.related.length > 0 && <section><h4>关联档案</h4><div className="dossier-related">{dossier.related.map((link) => link.id
            ? <button type="button" className="dossier-link" key={link.title} onClick={() => setSelected(link.id)}>{link.title} →</button>
            : <span className="dossier-muted" key={link.title}>{link.title} · 未入库</span>)}</div></section>}
          <details className="dossier-credits"><summary>出处与署名</summary>
            {!dossier.credits.length && <p>这份备份中的署名尚未展开，请核对来源原页。</p>}
            {dossier.credits.map((text, i) => <p key={i}>{text}</p>)}
            <p>署名来自该备份；不表示站点所有图片均获准用于本游戏。</p>
          </details>
          <a className="dossier-original" href={dossier.url} target="_blank" rel="noopener noreferrer">查看来源原页 ↗</a>
        </article>}
      </div>
    </dialog>
  </>;
}
