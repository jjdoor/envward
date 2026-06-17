'use strict';

/**
 * envward core — pure .env parsing + typed validation. No fs, no env, no color.
 *
 * The CLI reads the .env file and the JSON schema; this module holds the
 * testable logic: parsing dotenv text, inferring types (for `--init`),
 * validating values against a schema, and rendering the report. Color is
 * injected via a palette so the module stays pure and the Node/Python builds
 * behave identically.
 */

const RE = {
  int: /^[+-]?[0-9]+$/,
  number: /^[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/,
  url: /^[a-zA-Z][a-zA-Z0-9+.\-]*:\/\/\S+$/,
  email: /^[^@\s]+@[^@\s]+\.[^@\s]+$/,
};
const BOOLS = new Set(['true', 'false', '1', '0']);
const TYPES = new Set(['string', 'int', 'number', 'bool', 'url', 'email', 'enum']);

/** Compare strings by Unicode code point (matches Python; JS default sort is by UTF-16 unit). */
function cmpCodePoint(a, b) {
  if (a === b) return 0;
  const aa = Array.from(a), bb = Array.from(b);
  const n = Math.min(aa.length, bb.length);
  for (let i = 0; i < n; i++) {
    const ca = aa[i].codePointAt(0), cb = bb[i].codePointAt(0);
    if (ca !== cb) return ca < cb ? -1 : 1;
  }
  return aa.length === bb.length ? 0 : aa.length < bb.length ? -1 : 1;
}
const cpLen = (s) => Array.from(s).length;
function pad(s, w) { const d = w - cpLen(s); return d > 0 ? s + ' '.repeat(d) : s; }

// Trim ASCII whitespace only — the native trim()/strip() of JS and Python differ
// on Unicode whitespace (BOM, NEL, U+001C-1F), which would desync the two builds.
const _WS = /^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$/g;
function trimAscii(s) { return s.replace(_WS, ''); }

/**
 * Parse dotenv text into an ordered { key: value } object.
 *
 * Lines: blank and `#` comments are skipped; an optional `export ` prefix is
 * stripped; the value is everything after the first `=`, trimmed, with a single
 * pair of matching surrounding quotes removed. (Inline comments after a value
 * are NOT stripped — keep values quoted if they contain `#`.)
 *
 * @param {string} text
 * @returns {Object<string,string>}
 */
function parseEnv(text) {
  const out = {};
  let s = String(text);
  if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1); // strip a leading UTF-8 BOM
  for (const raw of s.split(/\r?\n/)) {
    const line = trimAscii(raw);
    if (line === '' || line[0] === '#') continue;
    const body = line.startsWith('export ') ? trimAscii(line.slice(7)) : line;
    const eq = body.indexOf('=');
    if (eq === -1) continue;
    const key = trimAscii(body.slice(0, eq));
    if (key === '') continue;
    let value = trimAscii(body.slice(eq + 1));
    if (value.length >= 2 && ((value[0] === '"' && value[value.length - 1] === '"') ||
                              (value[0] === "'" && value[value.length - 1] === "'"))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

/** Best-effort type guess for `--init` scaffolding. */
function inferType(value) {
  if (RE.int.test(value)) return 'int';
  if (RE.number.test(value)) return 'number';
  const lo = value.toLowerCase();
  if (lo === 'true' || lo === 'false') return 'bool';
  if (RE.url.test(value)) return 'url';
  if (RE.email.test(value)) return 'email';
  return 'string';
}

/** Build a starter schema (each key required, type inferred) from a parsed .env. */
function buildScaffold(env) {
  const schema = {};
  for (const key of Object.keys(env)) schema[key] = { type: inferType(env[key]), required: true };
  return schema;
}

/**
 * Validate a schema document itself. Returns a list of human messages for
 * structural problems (unknown type, enum without values, …); empty = ok.
 */
function schemaErrors(schema) {
  const errs = [];
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return ['schema must be a JSON object of { KEY: rule }'];
  for (const key of Object.keys(schema)) {
    const rule = schema[key];
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) { errs.push(`${key}: rule must be an object`); continue; }
    const t = rule.type === undefined ? 'string' : rule.type;
    if (typeof t !== 'string' || !TYPES.has(t)) { errs.push(`${key}: unknown type ${JSON.stringify(t)}`); continue; }
    if (t === 'enum' && !(Array.isArray(rule.values) && rule.values.length)) errs.push(`${key}: enum needs a non-empty "values" array`);
    if (t === 'int' || t === 'number') {
      for (const b of ['min', 'max']) if (rule[b] !== undefined && typeof rule[b] !== 'number') errs.push(`${key}: ${b} must be a number`);
    }
    if (t === 'string') {
      for (const b of ['minLength', 'maxLength']) if (rule[b] !== undefined && typeof rule[b] !== 'number') errs.push(`${key}: ${b} must be a number`);
      if (rule.pattern !== undefined) {
        if (typeof rule.pattern !== 'string') errs.push(`${key}: pattern must be a string`);
        else { try { new RegExp(rule.pattern); } catch (e) { errs.push(`${key}: invalid pattern (${e.message})`); } }
      }
    }
  }
  return errs;
}

function typeLabel(rule) {
  if ((rule.type || 'string') === 'enum') return `one of: ${(rule.values || []).join(', ')}`;
  return rule.type || 'string';
}

/** Validate one value against a rule. Returns an error message, or null if ok. */
function validateValue(value, rule) {
  const t = rule.type || 'string';
  if (t === 'int') {
    if (!RE.int.test(value)) return `"${value}" is not an integer`;
    const n = Number(value);
    if (rule.min != null && n < rule.min) return `${value} is below min ${rule.min}`;
    if (rule.max != null && n > rule.max) return `${value} is above max ${rule.max}`;
    return null;
  }
  if (t === 'number') {
    if (!RE.number.test(value)) return `"${value}" is not a number`;
    const n = Number(value);
    if (rule.min != null && n < rule.min) return `${value} is below min ${rule.min}`;
    if (rule.max != null && n > rule.max) return `${value} is above max ${rule.max}`;
    return null;
  }
  if (t === 'bool') return BOOLS.has(value.toLowerCase()) ? null : `"${value}" is not a boolean (true/false/1/0)`;
  if (t === 'url') return RE.url.test(value) ? null : `"${value}" is not a valid url`;
  if (t === 'email') return RE.email.test(value) ? null : `"${value}" is not a valid email`;
  if (t === 'enum') {
    const vals = rule.values || [];
    return vals.includes(value) ? null : `"${value}" is not one of: ${vals.join(', ')}`;
  }
  // string
  if (rule.minLength != null && cpLen(value) < rule.minLength) return `too short (min length ${rule.minLength})`;
  if (rule.maxLength != null && cpLen(value) > rule.maxLength) return `too long (max length ${rule.maxLength})`;
  if (rule.pattern != null && !new RegExp(rule.pattern).test(value)) return `does not match pattern /${rule.pattern}/`;
  return null;
}

/**
 * Validate a parsed env against a schema.
 *
 * @param {Object<string,string>} env
 * @param {Object<string,object>} schema
 * @param {{strict?:boolean}} [opts]  strict: keys present in env but absent from schema are problems
 * @returns {{problems:Array<{key,message}>, checked:number, valid:number}}
 */
function validate(env, schema, opts = {}) {
  const problems = [];
  let valid = 0;
  const keys = Object.keys(schema);
  for (const key of keys) {
    const rule = schema[key] || {};
    const present = Object.prototype.hasOwnProperty.call(env, key) && env[key] !== '';
    if (!present) {
      if (rule.required) problems.push({ key, message: `missing — required ${typeLabel(rule)}` });
      else valid++;
      continue;
    }
    const err = validateValue(env[key], rule);
    if (err) problems.push({ key, message: err });
    else valid++;
  }
  if (opts.strict) {
    for (const key of Object.keys(env)) {
      if (!Object.prototype.hasOwnProperty.call(schema, key)) problems.push({ key, message: 'not declared in schema (strict)' });
    }
  }
  problems.sort((a, b) => cmpCodePoint(a.key, b.key));
  return { problems, checked: keys.length, valid };
}

const _id = (s) => s;
const NO_PALETTE = { ok: _id, bad: _id, bold: _id, dim: _id };

function renderReport(result, opts = {}) {
  const p = { ...NO_PALETTE, ...(opts.palette || {}) };
  const env = opts.env || '.env', schema = opts.schema || 'schema';
  if (result.problems.length === 0) {
    return p.ok(`✓ ${env} valid`) + p.dim(` — ${result.checked} key(s) checked against ${schema}`);
  }
  const w = Math.min(Math.max(result.problems.reduce((m, pr) => Math.max(m, cpLen(pr.key)), 0), 6), 30);
  const lines = [p.bold(env) + p.dim(` — checked against ${schema}`), ''];
  for (const pr of result.problems) lines.push('  ' + p.bad('✗ ' + pad(pr.key, w)) + '  ' + pr.message);
  lines.push('');
  lines.push(p.bad(`${result.problems.length} problem(s)`) + p.dim(`, ${result.valid} key(s) valid`));
  return lines.join('\n');
}

module.exports = { parseEnv, inferType, buildScaffold, schemaErrors, validateValue, validate, renderReport, cmpCodePoint };
