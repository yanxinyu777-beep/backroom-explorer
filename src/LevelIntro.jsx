import { useState } from 'react';
import { readSourceLevelIntro, readSourceIntroDocuments, readSourceIntroReliability } from './level-intro.js';
import { groupIntroItemsByContext, sourceIntroPreviewCount } from './source-intro-contract.js';

export default function LevelIntro({ level, loading = false, error = '', onRetry }) {
  const [expandedKey, setExpandedKey] = useState('');
  const sections = readSourceLevelIntro(level);
  const documents = readSourceIntroDocuments(level);
  const reliability = readSourceIntroReliability(level);
  const identity = `${level.slug}|${level.levelIntroSource?.archiveHash || ''}`;
  const expanded = expandedKey === identity;
  const extraCount = sections.reduce((total, section) => total + section.items.length - sourceIntroPreviewCount(section.items), 0);
  const contentId = `intro-${level.slug}-excerpts`;

  return <section className="level-summary" aria-label="层级介绍">
    <h2>层级介绍</h2>
    {sections.length ? <>
      <p className="level-summary-note">以下为整个层级的信源摘录，不代表这些事物已出现在你面前。</p>
      {reliability && <div className="level-summary-reliability"><strong>来源可靠性说明</strong><p>{reliability.text}</p></div>}
      {level.levelIntroStatus === 'source-limited' && <p className="level-summary-limited" role="status">
        已找到原始条目，但目前尚未整理出独立介绍。保留出处，不补写设定。
      </p>}
      {extraCount > 0 && <button type="button" className="level-summary-toggle" aria-expanded={expanded}
        aria-controls={contentId} onClick={() => setExpandedKey(expanded ? '' : identity)}>
        {expanded ? '收起详细摘录' : `展开更多来源条目（${extraCount}）`}
      </button>}
      {level.levelIntroStatus !== 'source-limited' && <div className="level-summary-grid" id={contentId}>
        {sections.map((section) => {
          const visible = expanded ? section.items : section.items.slice(0, sourceIntroPreviewCount(section.items));
          return <div className="level-summary-group" key={section.id}>
            <h3>{section.label}</h3>
            {visible.length ? groupIntroItemsByContext(visible).map((group) => <div className="level-summary-context-group" key={group.context}>
              {group.context && <p className="level-summary-context">{group.context}</p>}
              <ul>{group.items.map((item) => <li key={`${item.sourceRef.entryIndex}|${item.text}`}>
                {item.antecedent && <p className="level-summary-antecedent">原文前提：{item.antecedent.text}</p>}{item.text}
              </li>)}</ul>
            </div>) : <p className="level-summary-empty">{section.id === 'risk'
              ? '暂缺独立风险说明，不能据此判断本层安全。'
              : '本次来源归档未整理出可核验的独立说明。'}</p>}
          </div>;
        })}
      </div>}
      {documents.length > 0 && <details className="level-summary-documents">
        <summary>原文叙述与资料（{documents.length}段）</summary>
        <p className="level-summary-note">以下保留原文性质；证言、文学描写与宣传承诺不等同于已确认的规则，也不是你本回合的经历。</p>
        {documents.map((document) => <div key={`${document.genre}|${document.sourceRef.entryIndex}`}>
          <h4>{document.label}</h4><p>{document.text}</p>
        </div>)}
      </details>}
      <p className="level-summary-source">来源：<a href={level.levelIntroSource.url} target="_blank" rel="noreferrer">
        {level.levelIntroSource.label} · 原始条目</a>{level.levelIntroSource.partial ? ' · 归档不完整' : ''}
      </p>
    </> : <div className={error ? 'level-summary-error inline-operation' : 'level-summary-loading'} role={error ? 'alert' : 'status'}>
      <span>{error || (loading ? '正在后台更新本层级档案…' : '本层级暂无可用的档案介绍。')}</span>
      {error && <button type="button" className="inline-retry-button" onClick={onRetry} disabled={loading}>
        {loading ? '重试中…' : '重试介绍'}
      </button>}
    </div>}
  </section>;
}
