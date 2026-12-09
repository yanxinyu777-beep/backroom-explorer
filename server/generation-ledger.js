import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { normalizeGenerationLedgerEntries } from './generation-budget.js';

// Single-server durable accounting. Charge is committed before provider work;
// a crash may waste a reserved slot but must never create free retries.
export function createGenerationLedger(file) {
  const unavailable = () => Object.assign(new Error('generation_ledger_unavailable'), {
    code: 'GENERATION_LEDGER_UNAVAILABLE', retryable: false,
  });
  return {
    load() {
      let raw;
      try { raw = readFileSync(file, 'utf8'); }
      catch (error) { if (error.code === 'ENOENT') return []; throw unavailable(); }
      try {
        const data = JSON.parse(raw);
        if (!data || data.version !== 1 || Object.keys(data).length !== 2
          || !Object.prototype.hasOwnProperty.call(data, 'entries')) throw unavailable();
        return normalizeGenerationLedgerEntries(data.entries);
      } catch { throw unavailable(); }
    },
    save(entries) {
      try {
        const normalized = normalizeGenerationLedgerEntries(entries);
        mkdirSync(path.dirname(file), { recursive: true });
        // Fixed sibling file: abandoned writes are never loaded as committed.
        writeFileSync(`${file}.pending`, JSON.stringify({ version: 1, entries: normalized }), { mode: 0o600, flush: true });
        renameSync(`${file}.pending`, file);
      } catch { throw unavailable(); }
    },
  };
}
