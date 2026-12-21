'use strict';

// Doc-drift guard: every CODEX_GATEWAY_* environment variable and every
// `model-gateway <subcommand>` invocation that the user-facing docs mention
// must exist in the code, so a typo or a removed name fails `npm test` with
// the exact file, line and token.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');
const { commands } = require('../lib/commands.js');

// Names that docs may mention although lib/ does not define them. Keep this
// minimal, and say why each entry is here.
const ALLOWED_UNDEFINED_ENV_VARS = new Set([]);
const ALLOWED_UNKNOWN_SUBCOMMANDS = new Set([]);

function documentedFiles() {
  const skillsDir = path.join(ROOT, 'skills');
  const skills = fs.readdirSync(skillsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(skillsDir, entry.name, 'SKILL.md')))
    .map((entry) => path.join('skills', entry.name, 'SKILL.md'))
    .sort();
  return ['README.md', ...skills, path.join('docs', 'ownership-policy.md')];
}

function libSource() {
  const libDir = path.join(ROOT, 'lib');
  return fs.readdirSync(libDir)
    .filter((name) => name.endsWith('.js'))
    .sort()
    .map((name) => fs.readFileSync(path.join(libDir, name), 'utf8'))
    .join('\n');
}

const ENV_VAR = /\bCODEX_GATEWAY_[A-Z0-9_]*[A-Z0-9]\b/g;
// Inside code, an invocation is the CLI script (optionally quoted, as in
// `node "${CLAUDE_PLUGIN_ROOT}/bin/model-gateway.js" setup`) or the bare
// `model-gateway` name, followed by a subcommand word.
const INVOCATION = /(?:^|[\s"'/`(])model-gateway(?:\.js)?["']?[ \t]+([a-z][a-z0-9-]*)/g;

// Returns the code fragments of a Markdown document with their line numbers:
// whole lines inside fenced blocks, and inline `code` spans elsewhere.
function codeFragments(text) {
  const fragments = [];
  let fenced = false;
  text.split(/\r?\n/).forEach((line, index) => {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      return;
    }
    if (fenced) {
      fragments.push({ line: index + 1, text: line });
      return;
    }
    for (const match of line.matchAll(/(`+)([^`]|[^`].*?[^`])\1(?!`)/g)) fragments.push({ line: index + 1, text: match[2] });
  });
  return fragments;
}

function findDrift(files, { readFile = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8'), source = libSource(), subcommands = new Set(Object.keys(commands)) } = {}) {
  const problems = [];
  for (const file of files) {
    const text = readFile(file);
    text.split(/\r?\n/).forEach((line, index) => {
      for (const [token] of line.matchAll(ENV_VAR)) {
        if (ALLOWED_UNDEFINED_ENV_VARS.has(token)) continue;
        if (!new RegExp(`\\b${token}\\b`).test(source)) problems.push(`${file}:${index + 1}: environment variable ${token} is not defined in lib/`);
      }
    });
    for (const fragment of codeFragments(text)) {
      for (const match of fragment.text.matchAll(INVOCATION)) {
        const subcommand = match[1];
        if (ALLOWED_UNKNOWN_SUBCOMMANDS.has(subcommand) || subcommands.has(subcommand)) continue;
        problems.push(`${file}:${fragment.line}: model-gateway subcommand "${subcommand}" is not in lib/commands.js commands`);
      }
    }
  }
  return problems;
}

test('documented CODEX_GATEWAY_* variables and model-gateway subcommands exist in the code', () => {
  const files = documentedFiles();
  assert.ok(files.includes('README.md'));
  assert.ok(files.some((file) => file.startsWith('skills')));
  const problems = findDrift(files);
  assert.deepEqual(problems, [], `documentation drift:\n${problems.join('\n')}`);
});

test('the drift scan sees the references the docs actually make', () => {
  // Guards against a scanner that silently matches nothing.
  let envVars = 0;
  let invocations = 0;
  for (const file of documentedFiles()) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    envVars += [...text.matchAll(ENV_VAR)].length;
    for (const fragment of codeFragments(text)) invocations += [...fragment.text.matchAll(INVOCATION)].length;
  }
  assert.ok(envVars > 0, 'expected documented CODEX_GATEWAY_* variables');
  assert.ok(invocations > 0, 'expected documented model-gateway invocations');
});

test('drift is reported with the exact file, line and token', () => {
  const docs = {
    'README.md': [
      'Set `CODEX_GATEWAY_PORT` to move the shim.',
      'Set `CODEX_GATEWAY_HOME` to move everything.',
      'Run `node "${CLAUDE_PLUGIN_ROOT}/bin/model-gateway.js" setup` first.',
      'Then run `model-gateway frobnicate --now`.',
      'The model-gateway offers prose that is not an invocation.',
    ].join('\n'),
    'skills/example/SKILL.md': [
      '```bash',
      'node bin/model-gateway.js doctor',
      'node bin/model-gateway.js uninstall',
      '```',
    ].join('\n'),
  };
  const problems = findDrift(Object.keys(docs), {
    readFile: (file) => docs[file],
    source: "const port = process.env.CODEX_GATEWAY_PORT; const portPath = process.env.CODEX_GATEWAY_PORT_PATH;",
    subcommands: new Set(['setup', 'doctor']),
  });
  assert.deepEqual(problems, [
    'README.md:2: environment variable CODEX_GATEWAY_HOME is not defined in lib/',
    'README.md:4: model-gateway subcommand "frobnicate" is not in lib/commands.js commands',
    'skills/example/SKILL.md:3: model-gateway subcommand "uninstall" is not in lib/commands.js commands',
  ]);
});

test('a variable is not satisfied by a longer name that merely starts with it', () => {
  const problems = findDrift(['README.md'], {
    readFile: () => 'Use `CODEX_GATEWAY_REQUEST` here.',
    source: 'process.env.CODEX_GATEWAY_REQUEST_LOG',
    subcommands: new Set(),
  });
  assert.deepEqual(problems, ['README.md:1: environment variable CODEX_GATEWAY_REQUEST is not defined in lib/']);
});
