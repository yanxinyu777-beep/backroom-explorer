import { currentGenerationBudget, spendGenerationBudget, usesWebBestDraft } from './generation-budget.js';
import { inspectSparkResponseCompletion } from './spark-response-completion.js';
const DEFAULT_SPARK_HTTP_URL = 'https://spark-api-open.xf-yun.com/v1/chat/completions';
const DEFAULT_SPARK_MODEL = '4.0Ultra';

function readNumber(name, fallback, { min, max }) {
  const parsed = Number(process.env[name]);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function getRuntimeSettings() {
  const apiPassword = String(process.env.SPARK_API_PASSWORD || '').trim();
  if (!apiPassword) {
    throw new Error('SPARK_API_PASSWORD is missing.');
  }

  const httpUrl = String(process.env.SPARK_HTTP_URL || DEFAULT_SPARK_HTTP_URL).trim();
  const model = String(process.env.SPARK_MODEL || DEFAULT_SPARK_MODEL).trim();
  if (httpUrl !== DEFAULT_SPARK_HTTP_URL) {
    throw new Error(`SPARK_HTTP_URL must be ${DEFAULT_SPARK_HTTP_URL}.`);
  }
  if (model !== DEFAULT_SPARK_MODEL) {
    throw new Error(`SPARK_MODEL must be ${DEFAULT_SPARK_MODEL}.`);
  }

  return {
    apiPassword,
    httpUrl,
    model,
    timeoutMs: readNumber('SPARK_CHAT_TIMEOUT_MS', 60000, { min: 250, max: 600000 }),
    retryMax: Math.trunc(readNumber('SPARK_RETRY_MAX', 1, { min: 0, max: 5 })),
    retryBaseMs: readNumber('SPARK_RETRY_BASE_MS', 800, { min: 100, max: 30000 }),
  };
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted?.();
    const timer = setTimeout(finish, ms);
    function finish() {
      signal?.removeEventListener?.('abort', abort);
      resolve();
    }
    function abort() {
      clearTimeout(timer);
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    }
    signal?.addEventListener?.('abort', abort, { once: true });
  });
}

export function isRetryableSparkError(error) {
  const message = error instanceof Error ? error.message : String(error ?? '');
  if (!message) return false;
  // HTTP status takes precedence over payload parsing: an HTML 401 page is
  // an authentication failure, not a transient malformed-model response.
  const statusMatch = message.match(/status=(\d+)/i);
  if (statusMatch) {
    const status = Number(statusMatch[1]);
    return status === 408 || status === 409 || status === 429 || status >= 500;
  }

  if (/timed out|empty content|non-JSON content|non-JSON response|ECONNRESET|ETIMEDOUT|ENETUNREACH|EAI_AGAIN|socket hang up/i.test(message)) {
    return true;
  }
  if (/^(?:ECONNRESET|ETIMEDOUT|ENETUNREACH|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET)$/u.test(error?.cause?.code || '')) return true;

  const codeMatch = message.match(/code=(\d+)/i);
  if (!codeMatch) return false;
  const code = Number(codeMatch[1]);
  return ![10013, 10014, 10907, 11200, 11201, 11202, 11203].includes(code);
}

function stripCodeFence(content = '') {
  return content
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

function escapeRawControlsInsideJsonStrings(value = '') {
  let repaired = '';
  let insideString = false;
  let escaped = false;
  for (const char of String(value)) {
    if (!insideString) {
      repaired += char;
      if (char === '"') insideString = true;
      continue;
    }
    if (escaped) {
      // Spark 偶尔输出“反斜杠 + 原始换行”。反斜杠已写入结果，
      // 此处补成合法的 JSON 转义字母，不能把控制字符原样保留。
      if (char === '\n') repaired += 'n';
      else if (char === '\r') repaired += 'r';
      else if (char === '\t') repaired += 't';
      else repaired += char;
      escaped = false;
      continue;
    }
    if (char === '\\') {
      repaired += char;
      escaped = true;
      continue;
    }
    if (char === '"') {
      repaired += char;
      insideString = false;
      continue;
    }
    if (char === '\n') {
      repaired += '\\n';
      continue;
    }
    if (char === '\r') {
      repaired += '\\r';
      continue;
    }
    if (char === '\t') {
      repaired += '\\t';
      continue;
    }
    repaired += char;
  }
  return repaired;
}

function decodeLooseJsonString(value = '') {
  return String(value)
    .replace(/\\\r?\n/gu, '\n')
    .replace(/\\n/gu, '\n')
    .replace(/\\r/gu, '\r')
    .replace(/\\t/gu, '\t')
    .replace(/\\"/gu, '"')
    .replace(/\\\\/gu, '\\')
    .trim();
}

function extractKnownSceneFields(value = '') {
  const text = String(value);
  const narrativeStart = text.search(/"narrative"\s*:\s*"/iu);
  if (narrativeStart < 0) return null;
  const narrativeHead = text.slice(narrativeStart).match(/^"narrative"\s*:\s*"/iu)?.[0] || '';
  const contentStart = narrativeStart + narrativeHead.length;
  const tail = text.slice(contentStart);
  const divider = /"\s*,\s*"situation"\s*:\s*"/iu.exec(tail);
  if (!divider) return null;
  const narrative = tail.slice(0, divider.index);
  const situationStart = contentStart + divider.index + divider[0].length;
  const closing = text.slice(situationStart).match(/"\s*\}\s*$/u);
  if (!closing || closing.index == null) return null;
  const situation = text.slice(situationStart, situationStart + closing.index);
  const result = {
    narrative: decodeLooseJsonString(narrative),
    situation: decodeLooseJsonString(situation),
  };
  return result.narrative && result.situation ? result : null;
}

function findBalancedJsonArray(text, start) {
  let depth = 0;
  let insideString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (insideString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') insideString = false;
      continue;
    }
    if (char === '"') insideString = true;
    else if (char === '[') depth += 1;
    else if (char === ']' && --depth === 0) return index;
  }
  return -1;
}

function extractKnownParagraphFields(value = '') {
  const text = String(value);
  const head = /"paragraphs"\s*:\s*\[/iu.exec(text);
  if (!head || head.index == null) return null;
  const arrayStart = head.index + head[0].lastIndexOf('[');
  const arrayEnd = findBalancedJsonArray(text, arrayStart);
  if (arrayEnd < 0) return null;
  const rawArray = text.slice(arrayStart, arrayEnd + 1);
  let paragraphs;
  for (const version of [rawArray, escapeRawControlsInsideJsonStrings(rawArray)]) {
    try { paragraphs = JSON.parse(version); break; } catch { /* try the control-character repair */ }
  }
  // Spark occasionally uses straight quotation marks inside a paragraph
  // without escaping them. Paragraph boundaries are still unambiguous in
  // the requested array (`","`). Recover only that exact array shape; never
  // guess a truncated paragraph.
  if (!Array.isArray(paragraphs)) {
    const body = rawArray.slice(1, -1).trim();
    if (body.startsWith('"') && body.endsWith('"')) {
      paragraphs = body
        .slice(1, -1)
        .split(/(?<!\\)"\s*,\s*"/u)
        .map((paragraph) => decodeLooseJsonString(paragraph));
    }
  }
  if (!Array.isArray(paragraphs) || !paragraphs.length
    || !paragraphs.every((paragraph) => typeof paragraph === 'string' && paragraph.trim())) return null;

  const tail = text.slice(arrayEnd + 1);
  const situationHead = /"(?:situation|summary)"\s*:\s*"/iu.exec(tail);
  if (!situationHead || situationHead.index == null) return { paragraphs: paragraphs.map((paragraph) => paragraph.trim()) };
  const contentStart = arrayEnd + 1 + situationHead.index + situationHead[0].length;
  const situationTail = text.slice(contentStart);
  const closing = /"\s*,?\s*\}\s*$/u.exec(situationTail);
  // A complete paragraph array is valuable even when the small model runs
  // out of output while writing the disposable summary. The scene layer can
  // derive a three-sentence summary from the preserved prose.
  if (!closing || closing.index == null) return { paragraphs: paragraphs.map((paragraph) => paragraph.trim()) };
  const rawSituation = situationTail.slice(0, closing.index).replace(/"\s*\}\s*,?\s*$/u, '');
  let situation;
  try { situation = JSON.parse(`"${escapeRawControlsInsideJsonStrings(rawSituation)}"`); }
  catch { situation = decodeLooseJsonString(rawSituation); }
  situation = String(situation || '').trim();
  return situation ? { paragraphs: paragraphs.map((paragraph) => paragraph.trim()), situation } : null;
}

export function parseJsonContent(content = '', provider = 'Spark Ultra') {
  const cleaned = stripCodeFence(content);
  const candidates = [cleaned];
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start >= 0 && end > start) candidates.push(cleaned.slice(start, end + 1));

  for (const candidate of candidates) {
    for (const version of [candidate, escapeRawControlsInsideJsonStrings(candidate)]) {
      try {
        return JSON.parse(version);
      } catch {
        // Only repair illegal raw control characters inside quoted JSON strings.
      }
    }
  }

  // Spark occasionally closes only the final paragraph with a typographic
  // quote. Repair that delimiter only when the array AND object are closed;
  // never complete a truncated paragraph or change quotes inside the prose.
  for (const candidate of candidates) {
    if (!/^\s*\{\s*"paragraphs"\s*:\s*\[/u.test(candidate) || !/”\s*\]\s*\}\s*$/u.test(candidate)) continue;
    try {
      const repaired = candidate.replace(/”(?=\s*\]\s*\}\s*$)/u, '"');
      const parsed = JSON.parse(escapeRawControlsInsideJsonStrings(repaired));
      if (Array.isArray(parsed.paragraphs) && parsed.paragraphs.every((part) => typeof part === 'string')) return parsed;
    } catch { /* Other invalid structure is not guessed. */ }
  }

  // 最后只恢复本游戏明确要求的两个字符串字段。分隔符必须完整存在，
  // 因此不会猜测被截断的正文，也不会接受任意伪 JSON 对象。
  for (const candidate of candidates) {
    const recoveredParagraphs = extractKnownParagraphFields(candidate);
    if (recoveredParagraphs) return recoveredParagraphs;
    const recovered = extractKnownSceneFields(candidate);
    if (recovered) return recovered;
  }

  const tail = cleaned.length > 240 ? cleaned.slice(-80) : '';
  throw new Error(
    `${provider} returned non-JSON content length=${cleaned.length}`
    + ` head=${cleaned.slice(0, 160)}`
    + (tail ? ` tail=${tail}` : ''),
  );
}

function clampTemperature(value, fallback) {
  const parsed = Number(value);
  return Math.max(0.01, Math.min(1, Number.isFinite(parsed) ? parsed : fallback));
}

function clampMaxTokens(value, fallback) {
  const parsed = Number(value);
  return Math.trunc(Math.max(64, Math.min(32768, Number.isFinite(parsed) ? parsed : fallback)));
}

export function buildHttpPayload({ model, system, user, maxTokens, temperature, frequencyPenalty, parseJson = false }) {
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: user });

  return {
    model,
    messages,
    stream: false,
    temperature: clampTemperature(temperature, 0.8),
    max_tokens: clampMaxTokens(maxTokens, 1400),
    ...(Number.isFinite(frequencyPenalty) ? { frequency_penalty: Math.max(0, Math.min(1, frequencyPenalty)) } : {}),
    // Source retrieval belongs to the game, not to an opaque provider plugin.
    // Official HTTP docs default web_search to true for Ultra. Disable it
    // explicitly so the writer cannot replace our grounded facts mid-turn.
    tools: [{ type: 'web_search', web_search: { enable: false } }],
    ...(parseJson ? { response_format: { type: 'json_object' } } : {}),
  };
}

function extractHttpContent(frame) {
  const choice = Array.isArray(frame?.choices) ? frame.choices[0] : null;
  const content = choice?.message?.content ?? choice?.delta?.content ?? '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((item) => (typeof item === 'string' ? item : item?.text ?? item?.content ?? ''))
      .join('');
  }
  return '';
}

export function sparkResponseMetrics(frame, content = '', request = {}) {
  const numeric = (value) => Number.isFinite(value) && value >= 0 ? value : null;
  const reason = frame?.choices?.[0]?.finish_reason;
  const metrics = { finishReason: ['stop', 'length', 'content_filter', 'tool_calls'].includes(reason) ? reason : 'unknown',
    promptTokens: numeric(frame?.usage?.prompt_tokens), completionTokens: numeric(frame?.usage?.completion_tokens),
    returnedHan: String(content).match(/\p{Script=Han}/gu)?.length || 0 };
  // Record the effective request limit, not a guess based on the draft's
  // length. Missing provider finish_reason remains unknown. No prompt,
  // provider response, identifiers or credentials enter progress events.
  if (request.maxTokens !== undefined) {
    metrics.requestedMaxTokens = clampMaxTokens(request.maxTokens, 1400);
    metrics.tokenLimitReached = metrics.finishReason === 'length' ? true
      : metrics.completionTokens === null ? null
        : metrics.completionTokens >= metrics.requestedMaxTokens;
  }
  return metrics;
}

async function callSparkUltraOnce({ settings, system, user, maxTokens, temperature, frequencyPenalty, parseJson, onResponseMetadata, onResponseEvidence, signal: externalSignal }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), settings.timeoutMs);
  const signal = externalSignal
    ? AbortSignal.any([externalSignal, controller.signal])
    : controller.signal;

  try {
    const payload = buildHttpPayload({ model: settings.model, system, user, maxTokens,
      temperature, frequencyPenalty, parseJson });
    const response = await fetch(settings.httpUrl, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.apiPassword}`,
      },
      body: JSON.stringify(payload),
    });
    const raw = await response.text();
    let frame;
    try {
      frame = JSON.parse(raw);
    } catch {
      throw new Error(`Spark Ultra returned non-JSON response status=${response.status}.`);
    }

    const code = frame?.code;
    if (!response.ok || (code !== 0 && code !== undefined)) {
      const message = frame?.message ?? frame?.error?.message ?? 'unknown';
      throw new Error(
        `Spark Ultra error status=${response.status} code=${code ?? 'unknown'}`
        + ` message="${String(message).slice(0, 160)}" sid=${frame?.sid ?? frame?.id ?? ''}`,
      );
    }

    const content = extractHttpContent(frame);
    if (!content) throw new Error('Spark Ultra returned empty content.');
    const metrics = { ...sparkResponseMetrics(frame, content, { maxTokens: payload.max_tokens }),
      completionEvidence: inspectSparkResponseCompletion(frame, { url: settings.httpUrl, stream: payload.stream,
        httpOk: response.ok, httpStatus: response.status, maxTokens: payload.max_tokens }) };
    // Private diagnostic callback, separate from public progress metadata.
    // Preserve model content BEFORE JSON parsing can fail or normalize it;
    // no headers, credentials, provider frame or model options are included.
    onResponseEvidence?.({ content, metrics: { ...metrics } });
    onResponseMetadata?.(metrics);
    return content;
  } catch (error) {
    if (externalSignal?.aborted) throw externalSignal.reason ?? error;
    if (error?.name === 'AbortError') {
      throw new Error(`Spark Ultra timed out after ${settings.timeoutMs}ms.`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function complete({ system, user, maxTokens, temperature, frequencyPenalty, signal, parseJson,
  onResponseMetadata, onResponseEvidence, reserveFinalReviewHttp }) {
  signal?.throwIfAborted?.();
  const settings = getRuntimeSettings();
  const budget = currentGenerationBudget();
  const protectFinalReview = reserveFinalReviewHttp === true && usesWebBestDraft(budget);
  const availableToEdit = () => budget.limits.textHttp - budget.used.textHttp - 1;
  if (protectFinalReview && availableToEdit() < 1) throw budget.fail('textHttp_reserved_for_final_review');
  const retryMax = protectFinalReview ? Math.min(settings.retryMax, availableToEdit() - 1) : settings.retryMax;
  signal = spendGenerationBudget('textCalls', signal);
  let lastError;

  for (let attempt = 0; attempt <= retryMax; attempt += 1) {
    if (protectFinalReview && availableToEdit() < 1) throw lastError ?? budget.fail('textHttp_reserved_for_final_review');
    let content;
    try {
      const attemptSignal = spendGenerationBudget('textHttp', signal);
      content = await callSparkUltraOnce({
        settings,
        system,
        user,
        maxTokens,
        temperature,
        frequencyPenalty,
        parseJson,
        onResponseMetadata,
        onResponseEvidence,
        signal: attemptSignal,
      });
    } catch (error) {
      lastError = error;
      if (attempt >= retryMax || (protectFinalReview && availableToEdit() < 1)
        || !isRetryableSparkError(error)) throw error;
      const backoff = settings.retryBaseMs * (2 ** attempt) + Math.floor(Math.random() * 250);
      console.warn(
        `[spark-ultra] attempt ${attempt + 1}/${retryMax + 1} failed; retrying same model in ${backoff}ms`,
      );
      await sleep(backoff, signal);
      continue;
    }
    // A returned draft is a creative result, not a transport failure.
    // Malformed JSON must never secretly generate another draft in this loop.
    return parseJson ? parseJsonContent(content) : content;
  }

  throw lastError ?? new Error('Spark Ultra request failed.');
}

export function completeJson({ system, user, maxTokens = 1400, temperature = 0.8, frequencyPenalty, signal,
  onResponseMetadata, onResponseEvidence, reserveFinalReviewHttp }) {
  return complete({ system, user, maxTokens, temperature, frequencyPenalty, signal, onResponseMetadata,
    onResponseEvidence, reserveFinalReviewHttp, parseJson: true });
}

export function completeText({ system, user, maxTokens = 2000, temperature = 0.3, frequencyPenalty, signal,
  onResponseMetadata, onResponseEvidence, reserveFinalReviewHttp }) {
  return complete({ system, user, maxTokens, temperature, frequencyPenalty, signal, onResponseMetadata,
    onResponseEvidence, reserveFinalReviewHttp, parseJson: false });
}
