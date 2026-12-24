import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ENGINE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src/engine');

const FORBIDDEN_TOKEN_RE =
  /\b(react|React|window|document|localStorage|sessionStorage|navigator|AudioContext|HTMLCanvasElement)\b/;
const FORBIDDEN_IMPORT_RE =
  /from\s+['"](?:react|react-dom|\.\.\/(?:game|components|styles|ui|audio|storage))/;
const SELF_RE = /\bself\b/;

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

function getEngineSourceFiles(): string[] {
  return readdirSync(ENGINE_DIR)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .sort();
}

describe('A4: src/engine/ purity', () => {
  it('contains all expected core engine modules', () => {
    const files = getEngineSourceFiles();
    expect(files).toEqual([
      'ai.ts',
      'aiWorker.ts',
      'evaluator.ts',
      'renju.ts',
      'rules.ts',
      'types.ts',
    ]);
  });

  it('has zero forbidden framework, DOM, storage, or audio references in raw and stripped source', () => {
    for (const file of getEngineSourceFiles()) {
      const fullPath = path.join(ENGINE_DIR, file);
      const raw = readFileSync(fullPath, 'utf8');
      const stripped = stripComments(raw);

      expect(raw, `${file} raw forbidden token`).not.toMatch(FORBIDDEN_TOKEN_RE);
      expect(stripped, `${file} stripped forbidden token`).not.toMatch(FORBIDDEN_TOKEN_RE);
      expect(raw, `${file} raw forbidden import`).not.toMatch(FORBIDDEN_IMPORT_RE);
      expect(stripped, `${file} stripped forbidden import`).not.toMatch(FORBIDDEN_IMPORT_RE);

      if (file !== 'aiWorker.ts') {
        expect(raw, `${file} raw self reference`).not.toMatch(SELF_RE);
        expect(stripped, `${file} stripped self reference`).not.toMatch(SELF_RE);
      }
    }
  });

  it('keeps Traditional Chinese labels free of Simplified Chinese variants', () => {
    const typesSource = readFileSync(path.join(ENGINE_DIR, 'types.ts'), 'utf8');
    expect(typesSource).toContain('入門');
    expect(typesSource).toContain('輕鬆');
    expect(typesSource).toContain('進階');
    expect(typesSource).toContain('高手');
    expect(typesSource).toContain('三三禁手');
    expect(typesSource).toContain('四四禁手');
    expect(typesSource).toContain('長連禁手');
    expect(typesSource).not.toMatch(/[门轻松进阶长连]/);
  });
});
