import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULTS = {
  SPARK_HTTP_URL: 'https://spark-api-open.xf-yun.com/v1/chat/completions',
  SPARK_MODEL: '4.0Ultra',
};

const TIMEOUT_NAMES = [
  'STORY_ROUTE_TIMEOUT_MS',
  'IMAGE_PROXY_TIMEOUT_MS',
  'SSE_HEARTBEAT_MS',
  'SHUTDOWN_TIMEOUT_MS',
  'SPARK_CHAT_TIMEOUT_MS',
  'COGVIEW_SLOT_TIMEOUT_MS',
  'COGVIEW_HTTP_TIMEOUT_MS',
  'SCENE_GENERATION_TIMEOUT_MS',
  'STREAM_IMAGE_TIMEOUT_MS',
  'WIKI_FETCH_TIMEOUT_MS',
  'FAST_INDEX_FETCH_TIMEOUT_MS',
  'FAST_RANDOM_LEVEL_TIMEOUT_MS',
  'FAST_LEVEL_FETCH_TIMEOUT_MS',
];

const envFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.env');

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
    this.code = 'CONFIG_INVALID';
  }
}

export function loadEnvironment() {
  if (typeof process.loadEnvFile !== 'function') return;

  try {
    process.loadEnvFile(envFile);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

function readInteger(env, name, fallback, { min, max }) {
  const raw = env[name];
  if (raw === undefined || String(raw).trim() === '') return fallback;
  if (!/^\d+$/.test(String(raw).trim())) {
    throw new ConfigError(`${name} must be an integer.`);
  }

  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new ConfigError(`${name} must be between ${min} and ${max}.`);
  }
  return value;
}

function readUrl(env, name, fallback, protocols) {
  const raw = String(env[name] || fallback).trim();
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ConfigError(`${name} must be a valid URL.`);
  }

  if (!protocols.includes(parsed.protocol)) {
    throw new ConfigError(`${name} must use ${protocols.join(' or ')}.`);
  }
  return parsed.toString();
}

function readTrustProxy(env) {
  const raw = String(env.TRUST_PROXY ?? '').trim().toLowerCase();
  if (!raw || raw === 'false' || raw === '0') return false;
  if (raw === 'true') return true;
  if (/^\d+$/.test(raw)) {
    const hops = Number(raw);
    if (hops >= 1 && hops <= 10) return hops;
  }
  if (['loopback', 'linklocal', 'uniquelocal'].includes(raw)) return raw;
  throw new ConfigError('TRUST_PROXY must be false, true, a hop count from 1 to 10, or a named private range.');
}

function validateKnownTimeouts(env) {
  for (const name of TIMEOUT_NAMES) {
    const raw = env[name];
    if (raw === undefined || String(raw).trim() === '') continue;
    readInteger(env, name, 0, { min: 250, max: 600000 });
  }
}

export function loadConfig(env = process.env) {
  validateKnownTimeouts(env);

  const llmProvider = String(env.LLM_PROVIDER || 'spark-ultra').trim().toLowerCase();
  if (llmProvider !== 'spark-ultra') {
    throw new ConfigError('LLM_PROVIDER must be spark-ultra. Backup text providers are disabled.');
  }
  const llmModel = String(env.SPARK_MODEL || DEFAULTS.SPARK_MODEL).trim();
  if (llmModel !== DEFAULTS.SPARK_MODEL) {
    throw new ConfigError(`SPARK_MODEL must be ${DEFAULTS.SPARK_MODEL}.`);
  }

  const port = readInteger(env, 'PORT', 3001, { min: 1, max: 65535 });
  const urls = {
    sparkHttp: readUrl(env, 'SPARK_HTTP_URL', DEFAULTS.SPARK_HTTP_URL, ['http:', 'https:']),
  };
  if (urls.sparkHttp !== DEFAULTS.SPARK_HTTP_URL) {
    throw new ConfigError(`SPARK_HTTP_URL must be ${DEFAULTS.SPARK_HTTP_URL}.`);
  }
  const timeouts = {
    storyRouteMs: readInteger(env, 'STORY_ROUTE_TIMEOUT_MS', 435000, { min: 1000, max: 600000 }),
    imageProxyMs: readInteger(env, 'IMAGE_PROXY_TIMEOUT_MS', 20000, { min: 1000, max: 120000 }),
    sseHeartbeatMs: readInteger(env, 'SSE_HEARTBEAT_MS', 15000, { min: 1000, max: 60000 }),
    shutdownMs: readInteger(env, 'SHUTDOWN_TIMEOUT_MS', 10000, { min: 1000, max: 60000 }),
  };
  const rateLimit = {
    max: readInteger(env, 'STORY_RATE_LIMIT_MAX', 20, { min: 1, max: 1000 }),
    windowMs: readInteger(env, 'STORY_RATE_LIMIT_WINDOW_MS', 60000, { min: 1000, max: 3600000 }),
    maxKeys: readInteger(env, 'STORY_RATE_LIMIT_MAX_KEYS', 5000, { min: 10, max: 100000 }),
  };
  const credentialsReady = Boolean(String(env.SPARK_API_PASSWORD || '').trim());

  return {
    port,
    llmProvider,
    llmModel,
    trustProxy: readTrustProxy(env),
    urls,
    timeouts,
    rateLimit,
    ready: credentialsReady,
    health: {
      ready: credentialsReady,
      provider: llmProvider,
      checks: {
        llmProvider: true,
        port: true,
        urls: true,
        timeouts: true,
        credentials: credentialsReady,
      },
    },
  };
}

loadEnvironment();

export const config = loadConfig();
