import { hasCurrentImageCertificates, SCENE_IMAGE_CONTRACT_VERSION } from './content-contract.js';

export function persistSceneImageUpgrade(save, images, writeSave) {
  const next = prepareSceneImageUpgrade(save, images);
  let stored = false;
  try { stored = writeSave(next) === true; } catch { /* same local failure */ }
  if (!stored) throw Object.assign(new Error('三张原图已经验收，但未能写入本机存档。原进度保留；重试保存不会重新生图。'),
    { code: 'IMAGE_UPGRADE_STORAGE_FAILED', retryable: false });
  return next;
}

/** Pure preparation for the legacy/background image path. No save mutation,
 * persistence or budget reset; the UI may commit only the returned value. */
export function prepareSceneImageUpgrade(save, images, { savedAt = new Date().toISOString() } = {}) {
  if (!save?.currentScene || !hasCurrentImageCertificates(images, save.currentScene)) {
    throw Object.assign(new Error('补图结果没有与当前正文匹配的三张新合格证，原内容已保留'), {
      code: 'IMAGE_UPGRADE_CERTIFICATE_REJECTED', retryable: false,
    });
  }
  const currentScene = { ...save.currentScene, sceneImages: [...images], imageContractVersion: SCENE_IMAGE_CONTRACT_VERSION };
  const identity = (image) => image.rawUrl || image.url || image.id;
  return { ...save, currentScene,
    logs: save.logs?.map((log) => log.type === 'scene' && log.levelSlug === save.currentLevel?.slug
      && log.scene?.narrative === save.currentScene.narrative ? { ...log, scene: currentScene } : log),
    recentImageIdentities: [...(Array.isArray(save.recentImageIdentities) ? save.recentImageIdentities : []),
      ...images.map(identity)].filter(Boolean).slice(-18), lastSavedAt: savedAt };
}
