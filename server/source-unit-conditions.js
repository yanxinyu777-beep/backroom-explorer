/** A lack of activation prerequisites, not proof that an event was settled.
 * A structured/unknown value stays qualified even when it says satisfied.
 * This narrow read does not execute accessors or normalize away metadata. */
export function hasNoActivationPrerequisites(unit) {
  if (!unit || typeof unit !== 'object' || Array.isArray(unit)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(unit))) return false;
  const descriptor = Object.getOwnPropertyDescriptor(unit, 'activationRefs');
  if (!descriptor) return true;
  if (!Object.hasOwn(descriptor, 'value')) return false;
  const value = descriptor.value;
  if (value === undefined || value === null) return true;
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return false;
  const keys = Reflect.ownKeys(value);
  const length = Object.getOwnPropertyDescriptor(value, 'length');
  return keys.length === 1 && keys[0] === 'length' && length?.value === 0;
}
