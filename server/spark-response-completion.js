// Spark's native non-streaming HTTP response does not require finish_reason:
// https://www.xfyun.cn/doc/spark/HTTP调用文档.html (section 4.1).
// This evidence records the actual transport/shape checks, not an invented
// OpenAI-style stop. It is an internal contract, not a signed provider receipt.
export const SPARK_RESPONSE_COMPLETION_VERSION = 'spark-native-http-completion-v1';

const OFFICIAL_URL = 'https://spark-api-open.xf-yun.com/v1/chat/completions';
const REASONS = new Set(['stop', 'length', 'content_filter', 'tool_calls']);
const BASES = new Set(['explicit-stop', 'official-native-nonstream', 'incomplete']);
const FLAG_KEYS = Object.freeze(['httpSuccess', 'nonStreaming', 'officialEndpoint',
  'singleAssistant', 'noErrorOrTool', 'providerStatusSafe', 'nativeSuccessStatus',
  'absentFinishReason', 'usageConsistent', 'outputBelowLimit', 'reasonUnambiguous']);
const COUNT_KEYS = Object.freeze(['promptTokens', 'completionTokens', 'totalTokens', 'requestedMaxTokens']);
const EVIDENCE_KEYS = Object.freeze(['version', 'complete', 'basis', 'finishReason', 'reasonCode', 'flags', 'counts']);
const REASON_CODES = new Set(['complete-explicit-stop', 'complete-native-nonstream',
  'http-not-success', 'request-not-nonstream', 'invalid-response-shape', 'provider-status-error',
  'response-error-or-tool', 'explicit-termination-not-stop', 'native-request-not-official',
  'native-provider-status-incomplete', 'native-usage-incomplete', 'native-token-limit-reached']);
const UNSAFE_FIELDS = Object.freeze(['error', 'delta', 'tool_calls', 'function_call', 'refusal']);

function plain(value) {
  if (!value || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

// Read only own data properties. No provider-shaped getter is executed while
// assessing whether a response is complete or while copying public metadata.
function own(value, key) {
  if (!value || typeof value !== 'object') return { exists: false, valid: true, value: undefined };
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor ? { exists: true, valid: Object.hasOwn(descriptor, 'value'), value: descriptor.value }
    : { exists: false, valid: true, value: undefined };
}

const safeCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const safeLimit = value => Number.isSafeInteger(value) && value > 0 && value <= 32768 ? value : null;
const missingReason = item => item.valid && (!item.exists || item.value === undefined || item.value === null || item.value === '');

function usageIsConsistent(counts) {
  return Number.isSafeInteger(counts.promptTokens) && counts.promptTokens >= 0
    && Number.isSafeInteger(counts.completionTokens) && counts.completionTokens > 0
    && Number.isSafeInteger(counts.totalTokens)
    && counts.totalTokens === counts.promptTokens + counts.completionTokens;
}

function belowLimit(counts) {
  return usageIsConsistent(counts) && safeLimit(counts.requestedMaxTokens) !== null
    && counts.completionTokens < counts.requestedMaxTokens;
}

function frozenEvidence({ complete, basis, finishReason, reasonCode, flags, counts }) {
  return Object.freeze({ version: SPARK_RESPONSE_COMPLETION_VERSION, complete, basis, finishReason, reasonCode,
    flags: Object.freeze({ ...flags }), counts: Object.freeze({ ...counts }) });
}

export function inspectSparkResponseCompletion(frame, context = {}) {
  const framePlain = plain(frame);
  const choicesField = own(frame, 'choices');
  const choices = choicesField.valid && choicesField.value;
  const denseSingle = Array.isArray(choices) && choices.length === 1
    && Reflect.ownKeys(choices).length === 2 && own(choices, '0').valid && own(choices, '0').exists;
  const choice = denseSingle ? own(choices, '0').value : null;
  const messageField = own(choice, 'message');
  const message = messageField.valid ? messageField.value : null;
  const role = own(message, 'role');
  const text = own(message, 'content');
  const index = own(choice, 'index');
  const singleAssistant = Boolean(framePlain && choicesField.valid && denseSingle && plain(choice)
    && messageField.valid && plain(message) && index.valid && index.value === 0
    && role.valid && role.value === 'assistant' && text.valid && typeof text.value === 'string' && text.value.trim());
  const noErrorOrTool = [frame, choice, message].every(value => value && UNSAFE_FIELDS.every(key => !own(value, key).exists));
  const code = own(frame, 'code');
  const statusMessage = own(frame, 'message');
  const providerStatusSafe = Boolean(framePlain && code.valid && (!code.exists || code.value === 0));
  const nativeSuccessStatus = Boolean(providerStatusSafe && code.exists && code.value === 0
    && statusMessage.valid && typeof statusMessage.value === 'string' && statusMessage.value.trim());
  const choiceReason = own(choice, 'finish_reason');
  const reasonFields = [own(frame, 'finish_reason'), choiceReason, own(message, 'finish_reason')];
  const nonemptyReasons = reasonFields.filter(item => !missingReason(item));
  const absentFinishReason = nonemptyReasons.length === 0;
  const reasonUnambiguous = reasonFields.every(item => item.valid)
    && nonemptyReasons.every(item => typeof item.value === 'string' && item.value === choiceReason.value);
  const finishReason = choiceReason.valid && REASONS.has(choiceReason.value) ? choiceReason.value : 'unknown';
  const usageField = own(frame, 'usage');
  const usage = usageField.valid && plain(usageField.value) ? usageField.value : null;
  const getCount = key => { const field = own(usage, key); return field.valid ? safeCount(field.value) : null; };
  const counts = { promptTokens: getCount('prompt_tokens'), completionTokens: getCount('completion_tokens'),
    totalTokens: getCount('total_tokens'), requestedMaxTokens: safeLimit(context.maxTokens) };
  const flags = { httpSuccess: context.httpOk === true && Number.isInteger(context.httpStatus)
      && context.httpStatus >= 200 && context.httpStatus < 300,
    nonStreaming: context.stream === false, officialEndpoint: context.url === OFFICIAL_URL,
    singleAssistant, noErrorOrTool, providerStatusSafe, nativeSuccessStatus,
    absentFinishReason, usageConsistent: usageIsConsistent(counts), outputBelowLimit: belowLimit(counts), reasonUnambiguous };
  let reasonCode;
  let basis = 'incomplete';
  if (!flags.httpSuccess) reasonCode = 'http-not-success';
  else if (!flags.nonStreaming) reasonCode = 'request-not-nonstream';
  else if (!singleAssistant) reasonCode = 'invalid-response-shape';
  else if (!providerStatusSafe) reasonCode = 'provider-status-error';
  else if (!noErrorOrTool) reasonCode = 'response-error-or-tool';
  else if (!reasonUnambiguous || (!absentFinishReason && finishReason !== 'stop')) reasonCode = 'explicit-termination-not-stop';
  else if (finishReason === 'stop') { basis = 'explicit-stop'; reasonCode = 'complete-explicit-stop'; }
  else if (!flags.officialEndpoint) reasonCode = 'native-request-not-official';
  else if (!nativeSuccessStatus) reasonCode = 'native-provider-status-incomplete';
  else if (!flags.usageConsistent || counts.requestedMaxTokens === null) reasonCode = 'native-usage-incomplete';
  else if (!flags.outputBelowLimit) reasonCode = 'native-token-limit-reached';
  else { basis = 'official-native-nonstream'; reasonCode = 'complete-native-nonstream'; }
  return frozenEvidence({ complete: basis !== 'incomplete', basis, finishReason, reasonCode, flags, counts });
}

function exactDataRecord(value, keys) {
  if (!plain(value)) return false;
  const ownKeys = Reflect.ownKeys(value);
  return ownKeys.length === keys.length && keys.every(key => own(value, key).exists && own(value, key).valid);
}

// Safe diagnostic snapshot, including incomplete evidence. It never upgrades
// a response, retains arbitrary provider fields, or proves factual quality.
export function copySparkResponseCompletionEvidence(value) {
  try {
    if (!exactDataRecord(value, EVIDENCE_KEYS)) return null;
    const data = Object.fromEntries(EVIDENCE_KEYS.map(key => [key, own(value, key).value]));
    if (data.version !== SPARK_RESPONSE_COMPLETION_VERSION || typeof data.complete !== 'boolean'
      || !BASES.has(data.basis) || ![...REASONS, 'unknown'].includes(data.finishReason) || !REASON_CODES.has(data.reasonCode)
      || !exactDataRecord(data.flags, FLAG_KEYS) || !exactDataRecord(data.counts, COUNT_KEYS)) return null;
    const flags = Object.fromEntries(FLAG_KEYS.map(key => [key, own(data.flags, key).value]));
    const counts = Object.fromEntries(COUNT_KEYS.map(key => [key, own(data.counts, key).value]));
    if (Object.values(flags).some(flag => typeof flag !== 'boolean')
      || Object.values(counts).some(count => count !== null && safeCount(count) === null)
      || (counts.requestedMaxTokens !== null && safeLimit(counts.requestedMaxTokens) === null)) return null;
    return frozenEvidence({ ...data, flags, counts });
  } catch { return null; }
}

export function isCompleteSparkResponseCompletion(value) {
  const evidence = copySparkResponseCompletionEvidence(value);
  if (!evidence?.complete) return false;
  const { flags, counts, basis, finishReason, reasonCode } = evidence;
  if (!flags.httpSuccess || !flags.nonStreaming || !flags.singleAssistant || !flags.noErrorOrTool
    || !flags.providerStatusSafe || !flags.reasonUnambiguous
    || flags.usageConsistent !== usageIsConsistent(counts) || flags.outputBelowLimit !== belowLimit(counts)) return false;
  if (basis === 'explicit-stop') return finishReason === 'stop' && !flags.absentFinishReason && reasonCode === 'complete-explicit-stop';
  return basis === 'official-native-nonstream' && finishReason === 'unknown' && flags.absentFinishReason
    && flags.officialEndpoint && flags.nativeSuccessStatus && flags.usageConsistent && flags.outputBelowLimit
    && reasonCode === 'complete-native-nonstream';
}
