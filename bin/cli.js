#!/usr/bin/env node
'use strict';

const fs = require('fs');
const core = require('../src/core.js');

const VERSION = require('../package.json').version;

// ----- tiny color helpers (no dep) -----
const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const col = (c, s) => (useColor ? `\x1b[${c}m${s}\x1b[0m` : s);
const red = (s) => col('31', s), green = (s) => col('32', s);
const dim = (s) => col('2', s), bold = (s) => col('1', s);
const palette = { ok: green, bad: red, bold, dim };

const HELP = `${bold('envward')} — validate your .env against a typed schema before the app boots.

${bold('Usage')}
  envward [--env <file>] [--schema <file>]   Validate (default: .env against env.schema.json)
  envward --init [--env <file>]              Print a starter schema inferred from a .env

${bold('Options')}
  --env <file>      .env file to check (default: .env)
  --schema <file>   JSON schema file (default: env.schema.json)
  --strict          Keys present in .env but absent from the schema are problems
  --init            Emit a schema scaffold (types guessed from current values)
  --json            Machine-readable output
  --quiet           Print only the one-line summary
  -h, --help        Show this help
  -v, --version     Show version

${bold('Schema')}  { "PORT": { "type": "int", "required": true, "min": 1, "max": 65535 }, ... }
${bold('Types')}   string · int · number · bool · url · email · enum (with "values")
${bold('Exit')}    0 valid · 1 invalid · 2 error (bad/missing schema or file)
`;

function fail(msg) {
  process.stderr.write(red(`envward: ${msg}\n`));
  process.exit(2);
}

function readFile(path, what) {
  try {
    return fs.readFileSync(path, 'utf8');
  } catch (e) {
    fail(`cannot read ${what} ${path}: ${e.code === 'ENOENT' ? 'no such file' : e.message}`);
  }
}

function main() {
  const argv = process.argv.slice(2);
  let envPath = '.env', schemaPath = null, strict = false, json = false, quiet = false, init = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') break;
    else if (a === '-h' || a === '--help') { process.stdout.write(HELP); process.exit(0); }
    else if (a === '-v' || a === '--version') { process.stdout.write(VERSION + '\n'); process.exit(0); }
    else if (a === '--strict') strict = true;
    else if (a === '--json') json = true;
    else if (a === '--quiet') quiet = true;
    else if (a === '--init') init = true;
    else if (a === '--env') { envPath = argv[++i]; if (envPath === undefined) fail('--env needs a file path'); }
    else if (a === '--schema') { schemaPath = argv[++i]; if (schemaPath === undefined) fail('--schema needs a file path'); }
    else fail(`unknown option: ${a} (try --help)`);
  }

  const env = core.parseEnv(readFile(envPath, '.env'));

  if (init) {
    process.stdout.write(JSON.stringify(core.buildScaffold(env), null, 2) + '\n');
    process.exit(0);
  }

  // resolve schema: explicit path, or default env.schema.json if it exists
  if (!schemaPath) {
    if (fs.existsSync('env.schema.json')) schemaPath = 'env.schema.json';
    else fail('no schema found (looked for env.schema.json). Pass --schema <file>, or run --init to scaffold one.');
  }
  let schema;
  try { schema = JSON.parse(readFile(schemaPath, 'schema')); }
  catch (e) { fail(`schema ${schemaPath}: not valid JSON (${e.message})`); }

  const serr = core.schemaErrors(schema);
  if (serr.length) fail(`invalid schema ${schemaPath}:\n  ` + serr.join('\n  '));

  const result = core.validate(env, schema, { strict });

  if (json) {
    process.stdout.write(JSON.stringify({
      valid: result.problems.length === 0,
      problems: result.problems,
      summary: { checked: result.checked, valid: result.valid, problems: result.problems.length },
    }, null, 2) + '\n');
  } else if (quiet) {
    process.stdout.write((result.problems.length === 0
      ? `${envPath} valid (${result.checked} key(s))`
      : `${result.problems.length} problem(s) in ${envPath}`) + '\n');
  } else {
    process.stdout.write(core.renderReport(result, { palette, env: envPath, schema: schemaPath }) + '\n');
  }

  process.exit(result.problems.length === 0 ? 0 : 1);
}

main();
