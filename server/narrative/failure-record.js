import { mkdir, writeFile, rename, rm, readdir } from 'node:fs/promises';
import crypto from 'node:crypto';
import { copySparkResponseCompletionEvidence } from '../spark-response-completion.js';
const directory = new URL('../../artifacts/text-validation/', import.meta.url);
const MAX_REPLAY_RECORDS = 64;
const pendingWrites = new Map();

export function narrativeFailureRecord({ levelSlug, actionText, sceneCard, scene, revisions, quality, drafts, reviewResponses }) {
  return { slug: levelSlug, actionText, recordedAt: new Date().toISOString(), passed: false,
    rejectedNarrative: scene?.narrative, quality, revisions, inputFacts: sceneCard?.levelFacts,
    developmentFacts: sceneCard?.developmentFacts,
    writingFacts: sceneCard?.writingFacts,
    memoryCue: sceneCard?.protagonist?.memoryCue,
    actionAuthority: sceneCard?.narrativeActionAuthority,
    drafts: (drafts ?? []).slice(0, 4).map((draft) => ({
      ...(typeof draft?.narrative === 'string' ? { narrative: draft.narrative } : {}),
      ...(Array.isArray(draft?.paragraphs) ? { paragraphs: draft.paragraphs } : {}),
      ...(typeof draft?.situation === 'string' ? { situation: draft.situation } : {}),
      ...(Array.isArray(draft?.replacements) ? { replacements: draft.replacements } : {}),
      ...(Array.isArray(draft?.additions) ? { additions: draft.additions } : {}),
    })),
    // At most eight actual model calls in the explicit prospective profile.
    // Preserve review OUTPUT, including unknown fields that caused a hold;
    // no model options, headers, prompts or credentials enter this envelope.
    // Keeping them separate prevents reviews taking the four prose slots.
    reviewResponses: (reviewResponses ?? []).slice(0, 8).map(({ attempt, reviewStage, response, termination, rawContent, parseStatus }) => ({
      attempt, reviewStage, response: JSON.parse(JSON.stringify(response ?? null)),
      ...(typeof rawContent === 'string' ? { rawContent } : {}),
      ...(['parsed', 'unparsed'].includes(parseStatus) ? { parseStatus } : {}),
      ...(termination ? { termination: {
        finishReason: ['stop', 'length', 'content_filter', 'tool_calls'].includes(termination.finishReason) ? termination.finishReason : 'unknown',
        ...(typeof termination.tokenLimitReached === 'boolean' ? { tokenLimitReached: termination.tokenLimitReached } : {}),
        ...(copySparkResponseCompletionEvidence(termination.completionEvidence)
          ? { completionEvidence: copySparkResponseCompletionEvidence(termination.completionEvidence) } : {}),
      } } : {}),
    })),
  };
}

/** Keep a bounded immutable replay as well as the latest pointer. No old
 * diagnostics are overwritten/deleted to make room. The caller may supply a
 * temporary directory in tests; no request-controlled paths are accepted. */
export async function persistNarrativeDiagnostic(record, { targetDirectory = directory,
  maximumArchives = MAX_REPLAY_RECORDS } = {}) {
  const key = targetDirectory.href;
  const previous = pendingWrites.get(key) ?? Promise.resolve();
  const job = previous.catch(() => {}).then(() => persistDiagnosticRecord(record, targetDirectory, maximumArchives));
  pendingWrites.set(key, job);
  try { return await job; }
  finally { if (pendingWrites.get(key) === job) pendingWrites.delete(key); }
}

async function persistDiagnosticRecord(record, targetDirectory, maximumArchives) {
  const temporary = new URL(`diagnostic-${crypto.randomUUID()}.tmp`, targetDirectory);
  try {
    await mkdir(targetDirectory, { recursive: true });
    const content = JSON.stringify(record, null, 2);
    const existing = (await readdir(targetDirectory)).filter((name) => /^replay-[\w.-]+\.json$/u.test(name));
    let archiveName = null;
    if (existing.length < maximumArchives) {
      const timestamp = String(record.recordedAt || new Date().toISOString()).replace(/[^\dTZ-]/gu, '-');
      const slug = String(record.slug || 'unknown').replace(/[^a-z\d._-]/giu, '-').slice(0, 72);
      archiveName = `replay-${timestamp}-${slug}-${crypto.randomUUID()}.json`;
      await writeFile(new URL(archiveName, targetDirectory), content, { flag: 'wx' });
    }
    await writeFile(temporary, content, { flag: 'wx' });
    await rename(temporary, new URL(record.passed ? 'latest-runtime-acceptance.json' : 'latest-runtime-failure.json', targetDirectory));
    return { archiveName, archiveLimitReached: archiveName === null };
  } catch {
    console.warn('[scene-gen] could not persist local narrative diagnostic');
    return { archiveName: null, diagnosticUnavailable: true };
  }
  finally { await rm(temporary, { force: true }).catch(() => {}); }
}

// Only the explicitly selected diagnostic fields are recorded, outside
// public/dist. No request headers, credentials or model options.
export async function recordNarrativeFailure(data) {
  return persistNarrativeDiagnostic(narrativeFailureRecord(data));
}

// Opt-in acceptance audit records actual drafts and edits, not a quality claim.
// Kept outside public/dist and never includes model options or credentials.
export async function recordNarrativeAcceptance(data) {
  if (process.env.TEXT_DIAGNOSTICS !== 'true') return;
  const record = narrativeFailureRecord(data);
  delete record.rejectedNarrative;
  return persistNarrativeDiagnostic({ ...record, passed: true, acceptedNarrative: data.scene?.narrative });
}
