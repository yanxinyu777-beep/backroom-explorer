// Authorial latitude, not a source of world facts. Keep this separate from
// sourceRefs, inventory, settlements and the layer introduction. A changed
// policy must invalidate a source-aware verdict, never replenish its budget.
export const NEUTRAL_APPEARANCE_POLICY_VERSION = 'visible-neutral-appearance-v1';

export const NEUTRAL_APPEARANCE_POLICY = Object.freeze({
  version: NEUTRAL_APPEARANCE_POLICY_VERSION,
  maxDetails: 3,
  scope: 'existing-current-visible-objects-only',
  kind: 'static-non-mechanical-appearance',
  grantsPresence: false,
  grantsMaterial: false,
  grantsContact: false,
  grantsOutcome: false,
  grantsSourceAuthority: false,
  grantsPersistence: false,
});

// One short common boundary for creation and criticism. No prewritten scene
// or mandatory detail list: a writer can use none of this optional latitude.
export const NEUTRAL_APPEARANCE_RULE = '既有可见物件可补至多三处中性静态外观；不改来源、材质、功能安全或规则结果。';

// Image comparison follows the *final* authored view, not a blanket license
// to decorate an illustration. Pixel-only inspections stay source-free.
export const NEUTRAL_APPEARANCE_IMAGE_RULE = '正文对既有可见物件的中性静态外观可作画面依据，不算来源记载；仍须与最终正文一致，不授权新增物件、材质、规则、功能或安全结论。';
