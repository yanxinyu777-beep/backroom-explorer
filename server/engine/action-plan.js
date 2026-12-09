const MOVE_VERBS = [
  '进入', '走进', '深入', '潜入', '滑入', '穿过', '通过', '前进', '推进',
  '钻入', '钻进', '爬入', '爬进', '走出', '离开', '移动', '退回', '返回',
];
const INSPECT_VERBS = ['检查', '查看', '观察', '搜查', '探查', '审视'];
const TAKE_VERBS = ['取用', '拿取', '拾取', '拿走', '带走', '收起', '获取'];

const STEP_SPLITTER = /(?:\s*(?:然后|接着|随后|再|并且|并|之后)\s*|\s*[；;]+\s*|\s*(?:，|,)\s*(?=(?:进入|走进|深入|潜入|滑入|穿过|通过|前进|推进|钻入|钻进|爬入|爬进|走出|离开|移动|退回|返回|检查|查看|观察|搜查|探查|审视|取用|拿取|拾取|拿走|带走|收起|获取)))/u;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clean(value) {
  return String(value ?? '').trim();
}

function normaliseVerb(value) {
  return clean(value).replace(/\s+/gu, '');
}

function findVerb(text) {
  const verb = [...MOVE_VERBS, ...INSPECT_VERBS, ...TAKE_VERBS]
    .sort((left, right) => right.length - left.length)
    .find((candidate) => text.includes(candidate));
  if (!verb) return { type: 'unknown', verb: '' };
  if (MOVE_VERBS.includes(verb)) return { type: 'move', verb };
  if (INSPECT_VERBS.includes(verb)) return { type: 'inspect', verb };
  return { type: 'take', verb };
}

function parseEdgeId(text) {
  const match = /(?:edgeId|edge|边|出口)\s*(?:[:=：#]|编号)?\s*([A-Za-z0-9_.-]+)/iu.exec(text)
    ?? /#([A-Za-z0-9_.-]+)/u.exec(text);
  return match?.[1] ?? null;
}

function parseTarget(text, verb) {
  const afterVerb = text.slice(text.indexOf(verb) + verb.length)
    .replace(/(?:通过|沿着|经由|从|至|到|向|的|该|这个|那条|这条|那个|这个)\s*/gu, '')
    .replace(/(?:edgeId|edge|边|出口)\s*(?:[:=：#])?\s*[A-Za-z0-9_.-]+/giu, '')
    .replace(/#[A-Za-z0-9_.-]+/gu, '')
    .trim();
  return afterVerb || null;
}

function buildStep(raw, index, supplied = {}) {
  const text = clean(raw.text ?? raw.action ?? raw.raw ?? raw);
  const declaredType = normaliseVerb(raw.type).toLocaleLowerCase();
  const explicitVerb = normaliseVerb(raw.verb);
  const found = explicitVerb ? findVerb(explicitVerb) : findVerb(text);
  const declaredMove = ['move', 'traverse', 'enter', 'return'].includes(declaredType);
  const declaredTypeIsAction = ['inspect', 'take'].includes(declaredType);
  const type = declaredMove ? 'move' : declaredTypeIsAction ? declaredType : found.type;
  const verb = declaredType === 'return' ? '退回' : (found.verb || explicitVerb || declaredType);
  const edgeId = clean(raw.edgeId ?? raw.edge ?? supplied.edgeId) || parseEdgeId(text);
  const targetId = clean(raw.targetId ?? raw.itemId ?? raw.nodeId ?? raw.entityId) || null;
  return {
    id: `step-${index + 1}`,
    type,
    verb,
    movementKind: type === 'move' && ['退回', '返回'].includes(verb) ? 'return' : type === 'move' ? 'traverse' : null,
    edgeId: edgeId || null,
    quantity: Math.max(1, Number(raw.quantity ?? raw.qty ?? 1) || 1),
    targetId,
    targetText: clean(raw.targetText ?? raw.target ?? parseTarget(text, verb)) || null,
    raw: text,
  };
}

function actionText(action) {
  return clean(typeof action === 'string' ? action : action?.text ?? action?.action ?? action?.command);
}

export function parseActionPlan(action) {
  if (isRecord(action) && Array.isArray(action.steps)) {
    return {
      kind: 'ActionPlan',
      source: actionText(action),
      steps: action.steps.map((step, index) => buildStep(step, index)),
    };
  }

  const text = actionText(action);
  const segments = text ? text.split(STEP_SPLITTER).filter(Boolean) : [];
  const suppliedEdgeIds = Array.isArray(action?.edgeIds) ? action.edgeIds : [];
  let movementIndex = 0;
  const steps = segments.map((segment, index) => {
    const found = findVerb(segment);
    const supplied = found.type === 'move'
      ? { edgeId: suppliedEdgeIds[movementIndex++] ?? (movementIndex === 1 ? action?.edgeId : null) }
      : {};
    return buildStep({ raw: segment }, index, supplied);
  });

  if (steps.length === 0 && isRecord(action)) {
    steps.push(buildStep(action, 0, { edgeId: action.edgeId }));
  }
  return { kind: 'ActionPlan', source: text, steps };
}

export function isActionPlan(value) {
  return isRecord(value) && value.kind === 'ActionPlan' && Array.isArray(value.steps);
}

export class ActionPlan {
  constructor(action) {
    Object.assign(this, parseActionPlan(action));
  }

  static parse(action) {
    return parseActionPlan(action);
  }
}

export const ACTION_VERBS = Object.freeze({
  move: MOVE_VERBS,
  inspect: INSPECT_VERBS,
  take: TAKE_VERBS,
});
