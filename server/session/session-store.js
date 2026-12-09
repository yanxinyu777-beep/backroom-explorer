import crypto from 'node:crypto';

import { cloneWorldState, createWorldState, normaliseWorldState, resolveTurn } from '../engine/index.js';

function clone(value) {
  return structuredClone(value);
}

function requiredId(value, label) {
  const id = String(value ?? '').trim();
  if (!id) throw new TypeError(`${label} is required`);
  return id;
}

function fingerprint(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(fingerprint).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${fingerprint(value[key])}`).join(',')}}`;
}

export class RevisionConflictError extends Error {
  constructor(expectedRevision, actualRevision) {
    super(`revision conflict: expected ${expectedRevision}, current ${actualRevision}`);
    this.name = 'RevisionConflictError';
    this.code = 'revision_conflict';
    this.status = 409;
    this.expectedRevision = expectedRevision;
    this.actualRevision = actualRevision;
  }
}

export class IdempotencyConflictError extends Error {
  constructor(requestId) {
    super(`requestId ${requestId} was reused with different input`);
    this.name = 'IdempotencyConflictError';
    this.code = 'idempotency_conflict';
    this.status = 409;
  }
}

export class SessionNotFoundError extends Error {
  constructor(sessionId) {
    super(`session ${sessionId} was not found`);
    this.name = 'SessionNotFoundError';
    this.code = 'session_not_found';
    this.status = 404;
  }
}

export class SessionStore {
  #sessions = new Map();

  constructor({ maxRequestHistory = 256, now = () => Date.now() } = {}) {
    this.maxRequestHistory = Math.max(1, Number(maxRequestHistory) || 256);
    this.now = now;
  }

  createSession({ sessionId = crypto.randomUUID(), levelBlueprint, worldState } = {}) {
    const id = requiredId(sessionId, 'sessionId');
    if (this.#sessions.has(id)) throw new Error(`session ${id} already exists`);
    const state = worldState ? normaliseWorldState(levelBlueprint, worldState) : createWorldState(levelBlueprint);
    this.#sessions.set(id, {
      levelBlueprint: clone(levelBlueprint),
      requestHistory: new Map(),
      state,
      createdAt: this.now(),
      updatedAt: this.now(),
    });
    return this.getSession(id);
  }

  getSession(sessionId) {
    const record = this.#sessions.get(requiredId(sessionId, 'sessionId'));
    if (!record) throw new SessionNotFoundError(sessionId);
    return {
      sessionId: String(sessionId),
      worldState: cloneWorldState(record.state),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  hasSession(sessionId) {
    return this.#sessions.has(String(sessionId));
  }

  deleteSession(sessionId) {
    return this.#sessions.delete(String(sessionId));
  }

  resolveTurn({ sessionId, requestId, revision, action } = {}) {
    const id = requiredId(sessionId, 'sessionId');
    const idempotencyKey = requiredId(requestId, 'requestId');
    const record = this.#sessions.get(id);
    if (!record) throw new SessionNotFoundError(id);
    const inputFingerprint = fingerprint({ revision, action });
    const prior = record.requestHistory.get(idempotencyKey);
    if (prior) {
      if (prior.inputFingerprint !== inputFingerprint) throw new IdempotencyConflictError(idempotencyKey);
      return { ...clone(prior.response), idempotent: true };
    }
    const numericRevision = Number(revision);
    if (!Number.isInteger(numericRevision) || numericRevision !== record.state.revision) {
      throw new RevisionConflictError(numericRevision, record.state.revision);
    }

    const resolution = resolveTurn(record.levelBlueprint, record.state, action);
    record.state = cloneWorldState(resolution.worldState);
    record.updatedAt = this.now();
    const response = { ...resolution, sessionId: id, requestId: idempotencyKey, idempotent: false };
    record.requestHistory.set(idempotencyKey, { inputFingerprint, response: clone(response) });
    while (record.requestHistory.size > this.maxRequestHistory) {
      record.requestHistory.delete(record.requestHistory.keys().next().value);
    }
    return clone(response);
  }
}

export function createSessionStore(options) {
  return new SessionStore(options);
}
