import test from 'node:test';
import assert from 'node:assert/strict';
import { duplicateJsonKeys, parseStrictJsonObject } from './strict-json-object.js';

test('strict JSON preserves all fields but refuses duplicate decoded keys at every depth', () => {
  assert.deepEqual(parseStrictJsonObject(' {"issues":[],"extra":{"note":"keep"}} '), { issues: [], extra: { note: 'keep' } });
  for (const source of ['{"issues":[{"reason":"bad"}],"issues":[]}', '{"issues":[],"iss\\u0075es":[]}',
    '{"issues":[{"reason":"bad","reason":""}]}']) {
    assert.ok(duplicateJsonKeys(source).length);
    assert.throws(() => parseStrictJsonObject(source), { code: 'STRICT_JSON_DUPLICATE_KEYS' });
  }
  assert.deepEqual(duplicateJsonKeys('{"a":{"b":1},"c":{"b":2}}'), []);
});

test('strict JSON does not extract optimistic objects from wrappers, tails, arrays or reasoning', () => {
  for (const source of ['{"issues":[]} trailing', '{"issues":[]} {"issues":[]}', '```json\n{"issues":[]}\n```',
    '<think>negative</think>{"issues":[]}', '<think>unclosed {"issues":[]}', '[]', 'null', '"{}"', '{"x":1e999}']) {
    assert.throws(() => parseStrictJsonObject(source));
  }
  assert.throws(() => duplicateJsonKeys('{"a":'), SyntaxError);
});

test('strict JSON bounds nesting and handles escaped keys and delimiter characters in strings', () => {
  const source = '{"a\\\"b":"x,}\\\"","items":[{"n":"[{}]"}]}';
  assert.deepEqual(duplicateJsonKeys(source), []);
  assert.equal(parseStrictJsonObject(source).items[0].n, '[{}]');
  assert.throws(() => parseStrictJsonObject('{"x":'.repeat(43) + '0' + '}'.repeat(43)));
});
