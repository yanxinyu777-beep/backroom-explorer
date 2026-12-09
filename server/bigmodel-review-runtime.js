import { createProviderQueue } from './provider-queue.js';
import { createProviderCooldown } from './images/provider-cooldown.js';

// One account/model reviewer admission lane for both existing visual review
// and explicitly selected text-critic diagnostics. Transport charging stays
// with each caller; the queue never creates or renews a generation allowance.
export function createBigModelReviewRuntime({ cooldown = createProviderCooldown() } = {}) {
  return Object.freeze({ queue: createProviderQueue(1), cooldown });
}
export const bigModelReviewRuntime = createBigModelReviewRuntime();
