'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseEnv, inferType, buildScaffold, schemaErrors, validate, renderReport } = require('../src/core.js');

test('parseEnv: comments, blanks, export, quotes, empty', () => {
  const env = parseEnv([
    '# a comment',
    '',
    'PORT=8080',
    'export NAME="hello world"',
    "QUOTED='single'",
    'EMPTY=',
    '  SPACED = 7 ',
    'no_equals_line',
  ].join('\n'));
  assert.deepEqual(env, { PORT: '8080', NAME: 'hello world', QUOTED: 'single', EMPTY: '', SPACED: '7' });
});

test('inferType guesses from a value', () => {
  assert.equal(inferType('8080'), 'int');
  assert.equal(inferType('3.14'), 'number');
  assert.equal(inferType('true'), 'bool');
  assert.equal(inferType('https://x.io/y'), 'url');
  assert.equal(inferType('a@b.co'), 'email');
  assert.equal(inferType('hunter2'), 'string');
});

test('buildScaffold marks every key required with an inferred type', () => {
  const s = buildScaffold({ PORT: '80', URL: 'https://a.b' });
  assert.deepEqual(s, { PORT: { type: 'int', required: true }, URL: { type: 'url', required: true } });
});

test('schemaErrors flags unknown type and enum without values', () => {
  assert.deepEqual(schemaErrors({ A: { type: 'int' } }), []);
  assert.match(schemaErrors({ A: { type: 'frobnicate' } })[0], /unknown type/);
  assert.match(schemaErrors({ A: { type: 'enum' } })[0], /enum needs/);
});

test('schemaErrors rejects bad constraints (non-numeric min, bad regex, non-string type)', () => {
  assert.match(schemaErrors({ P: { type: 'int', min: '100' } })[0], /min must be a number/);
  assert.match(schemaErrors({ C: { type: 'string', pattern: '(' } })[0], /invalid pattern/);
  assert.match(schemaErrors({ T: { type: true } })[0], /unknown type/);
  assert.match(schemaErrors({ L: { type: 'string', maxLength: 'x' } })[0], /maxLength must be a number/);
});

test('pattern \\d is ASCII-only (parity with Python re.ASCII)', () => {
  // fullwidth digits must NOT satisfy ^\d+$ — both builds treat \d as [0-9]
  const r = validate({ CODE: '１２３' }, { CODE: { type: 'string', pattern: '^\\d+$' } });
  assert.equal(r.problems.length, 1);
});

test('validate: required-missing, type, range, enum, url', () => {
  const schema = {
    PORT: { type: 'int', required: true, min: 1, max: 65535 },
    NODE_ENV: { type: 'enum', values: ['dev', 'prod'] },
    DATABASE_URL: { type: 'url', required: true },
    DEBUG: { type: 'bool' },
  };
  const env = { NODE_ENV: 'prodd', DATABASE_URL: 'localhost:5432', DEBUG: 'true' };
  const r = validate(env, schema);
  const byKey = Object.fromEntries(r.problems.map((p) => [p.key, p.message]));
  assert.match(byKey.PORT, /missing — required int/);
  assert.match(byKey.NODE_ENV, /not one of: dev, prod/);
  assert.match(byKey.DATABASE_URL, /not a valid url/);
  assert.equal(byKey.DEBUG, undefined); // 'true' is a valid bool
  assert.equal(r.problems.length, 3);
});

test('validate: int range and ok cases', () => {
  const schema = { PORT: { type: 'int', required: true, min: 1024, max: 65535 } };
  assert.equal(validate({ PORT: '80' }, schema).problems[0].message, '80 is below min 1024');
  assert.equal(validate({ PORT: '8080' }, schema).problems.length, 0);
  assert.equal(validate({ PORT: 'abc' }, schema).problems[0].message, '"abc" is not an integer');
});

test('validate: empty value fails required (treated as missing)', () => {
  const r = validate({ TOKEN: '' }, { TOKEN: { type: 'string', required: true } });
  assert.match(r.problems[0].message, /missing/);
});

test('validate: optional-absent is fine; counts as valid', () => {
  const r = validate({}, { MAYBE: { type: 'string' } });
  assert.equal(r.problems.length, 0);
  assert.equal(r.valid, 1);
});

test('validate: string length + pattern', () => {
  const schema = { KEY: { type: 'string', minLength: 8 }, CODE: { type: 'string', pattern: '^[A-Z]{3}$' } };
  const r = validate({ KEY: 'short', CODE: 'ab' }, schema);
  const byKey = Object.fromEntries(r.problems.map((p) => [p.key, p.message]));
  assert.match(byKey.KEY, /too short/);
  assert.match(byKey.CODE, /does not match pattern/);
});

test('validate: --strict flags undeclared keys', () => {
  const r = validate({ DECLARED: 'x', EXTRA: 'y' }, { DECLARED: { type: 'string' } }, { strict: true });
  assert.equal(r.problems.length, 1);
  assert.equal(r.problems[0].key, 'EXTRA');
  assert.match(r.problems[0].message, /not declared/);
});

test('validate: problems sorted by key', () => {
  const schema = { ZED: { type: 'int', required: true }, ABE: { type: 'int', required: true } };
  const r = validate({}, schema);
  assert.deepEqual(r.problems.map((p) => p.key), ['ABE', 'ZED']);
});

test('renderReport: valid and invalid', () => {
  assert.match(renderReport(validate({ A: '1' }, { A: { type: 'int' } }), { env: '.env', schema: 's.json' }),
    /✓ \.env valid — 1 key\(s\) checked against s\.json/);
  const bad = renderReport(validate({}, { A: { type: 'int', required: true } }), { env: '.env', schema: 's.json' });
  assert.match(bad, /✗ A\s+missing — required int/);
  assert.match(bad, /1 problem\(s\), 0 key\(s\) valid/);
});
