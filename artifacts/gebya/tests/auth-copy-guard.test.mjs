// L1 — sign-in copy guard.
//
// AuthRequiredPrompt is what a phone shows when sync or sign-in fails, so its
// Amharic must never regress to the non-words that shipped before the cleanup
// wave (መዲዛ, መዲወ, ይምት, ሙያዊ, ይህልዑት). The Merkato reviewer replaces the
// English anchors listed in docs/NEW_AMHARIC_STRINGS.md §7; until then this
// test keeps the damage from coming back, in this screen and in JoinPage.
//
// Run: ./node_modules/.bin/vitest run tests/auth-copy-guard.test.mjs
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FILES = [
  'src/components/shell/AuthRequiredPrompt.jsx',
  'src/components/JoinPage.jsx',
  'src/components/AuthGate.jsx',
  'src/components/StaffJoinScreen.jsx',
];
const JUNK = ['መዲዛ', 'መዲወ', 'ይምት', 'ሙያዊ', 'ይህልዑት'];

describe('L1 sign-in copy', () => {
  for (const file of FILES) {
    it(`${file} has no catalogued non-words`, () => {
      const text = readFileSync(`${ROOT}${file}`, 'utf8');
      const hits = [];
      text.split('\n').forEach((line, i) => {
        for (const token of JUNK) {
          if (line.includes(token)) hits.push(`${file}:${i + 1}: ${token}`);
        }
      });
      expect(hits).toEqual([]);
    });
  }
});
