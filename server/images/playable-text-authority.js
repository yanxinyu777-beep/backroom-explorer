import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const sceneFields = ['narrative', 'situation', 'statusText', 'sceneTitle', 'actionText', 'sourceScope', 'changed',
  'transitionHint', 'primaryAnomaly', 'temporaryAnchor', 'entityBehavior', 'visualContinuity',
  'imagePromptText', 'imagePrompts', 'generationOperationId', 'imageGenerationOperationId'];

/** A quality-degraded playable story does not authorize a different image
 * story. Verify all visual inputs against the durable, exact server response.
 * The original visual pipeline independently owns pixels and certification. */
export function bindPlayableImageRequest(authority, operationId, body = {}) {
  const requested = body.currentScene;
  if (!authority && !Object.hasOwn(requested ?? {}, 'playableText')) return null;
  const scene = authority?.scene;
  const approval = scene?.playableText;
  const level = authority?.level;
  if (!approval || approval.version !== 1 || approval.mode !== 'budget-best' || approval.kind !== authority.kind
    || !operationId || approval.operationId !== operationId || scene.generationOperationId !== operationId
    || typeof level?.slug !== 'string' || !level.slug || approval.levelSlug !== level.slug || level.slug !== body.currentLevel?.slug
    || typeof scene.narrative !== 'string' || !scene.narrative.trim()
    || approval.narrativeSha256 !== createHash('sha256').update(scene.narrative).digest('hex')
    || typeof authority.runId !== 'string' || !authority.runId || body.runId !== authority.runId
    || !Number.isSafeInteger(authority.turnCount) || authority.turnCount !== body.turnCount
    || !Number.isSafeInteger(authority.levelTurn) || authority.levelTurn !== body.levelTurn
    || !isDeepStrictEqual(approval, requested?.playableText)
    || sceneFields.some(field => !isDeepStrictEqual(scene[field], requested?.[field]))
    || (body.actionText && body.actionText !== scene.actionText)) {
    throw Object.assign(new Error('image_playable_story_binding_invalid'),
      { code: 'IMAGE_PLAYABLE_STORY_BINDING_INVALID', retryable: false });
  }
  return authority;
}
