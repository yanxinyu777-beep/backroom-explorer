/** Keep named regional variants separate without a per-level allowlist. */
import { selectLoreForTurn, hasCompleteLore } from './lore-source.js';
import { projectSourceTurn, buildSourceValidationView } from './source-turn-scope.js';

export function selectSceneSource(level = {}, options = {}) {
  if (Object.hasOwn(options, 'turnScope') && hasCompleteLore(level)) {
    const projected = projectSourceTurn(level, options.turnScope, { strictLocalVariants: options.strictLocalVariants === true });
    return { summary: [], blocks: [...projected.observations, ...projected.knowledge].map((entry) => entry.text),
      observationEntries: projected.observations, knowledgeEntries: projected.knowledge,
      withheldEntries: projected.withheld, validationEntries: projected.validationEntries,
      validationView: buildSourceValidationView(projected),
      writingUnits: projected.writingUnits,
      turnScope: projected.scope, scope: { active: projected.scope.region, location: projected.scope.location }, audit: projected.audit };
  }
  const archived = hasCompleteLore(level);
  // Old summaries/blocks were produced before semantic filtering. They must
  // not reintroduce excluded author notes or local memoirs through fallback.
  const summary = !archived && Array.isArray(level.summary) ? level.summary : [];
  const lore = selectLoreForTurn(level);
  const blocks = archived || lore.entries.length ? lore.entries.map((entry) => entry.text) : Array.isArray(level.blocks) ? level.blocks : [];
  if (lore.active) return { summary, blocks, scope: { active: lore.active, alternatives: lore.availableSections } };
  const lines = [...summary, ...blocks];
  // Require repeated, explicit subjects describing a physical property. A
  // passing mention of another region does not define the current location.
  const subject = /^([\p{Script=Han}]{1,4}(?:区域|地带|区|原|域))的?(?=地表|草坪|草丛|房屋|天空|街道|建筑|地面|温度|墙壁|光线|空气)/u;
  const counts = new Map();
  for (const line of new Set(lines.flatMap((line) => String(line).split(/(?<=[。！？])/u)))) {
    const match = String(line).trim().match(subject);
    if (match && !/^(?:该|本|此|整个|这|那)/u.test(match[1])) {
      counts.set(match[1], (counts.get(match[1]) ?? 0) + 1);
    }
  }
  const names = [...counts].filter(([, count]) => count >= 1).map(([name]) => name);
  const siblings = names.filter((name) => names.some((other) => (
    other !== name && other.at(-1) === name.at(-1)
  )));
  if (siblings.length < 2 || !siblings.some((name) => counts.get(name) >= 2)) return { summary, blocks, scope: null };
  const active = siblings.includes(level.sceneScope?.active) ? level.sceneScope.active : siblings[0];
  const keep = (values) => {
    let section = '';
    return values.filter((line) => {
      const value = String(line).trim();
      const leading = value.match(subject)?.[1];
      if (siblings.includes(leading)) section = leading;
      const foreignMention = siblings.some((name) => name !== active && value.includes(name));
      if (foreignMention) return false;
      return !section || section === active;
    });
  };
  return { summary: keep(summary), blocks: keep(blocks), scope: { active, alternatives: siblings } };
}
