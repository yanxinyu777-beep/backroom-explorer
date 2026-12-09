// Entering a level is not submitting the first suggested player action.
// All entrances show the scene before the player chooses an operation.
export const ENTRY_OBSERVATION_ACTION = '观察刚刚切入后的周围环境';

// This program-owned opening is not the player's first exploration turn.
// Matching words alone never exempt a later user-selected observation.
export function isEntryObservation({ actionText = '', context = {}, levelTurn = context?.levelTurn } = {}) {
  return String(actionText ?? '').trim() === ENTRY_OBSERVATION_ACTION
    && context?.isContinuation === false && levelTurn === 0;
}

export const ENTRY_OBSERVATION_CONSEQUENCE = '切入刚刚结束';
