import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const { outputFiles: [bundle] } = await build({
  entryPoints: ['src/lib/talentPrompt.ts'], format: 'esm', bundle: true, write: false,
});
const { parseTalentPrompt } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`);

test('extracts recruiting keywords and location from a natural-language sourcing prompt', () => {
  assert.deepEqual(parseTalentPrompt('Find a VP Sales in Mumbai fintech who has built a team and closed enterprise deals.'), {
    terms: ['vp', 'sales', 'fintech', 'built', 'team', 'closed', 'enterprise', 'deals'],
    location: 'Mumbai', minYears: null, maxYears: null, engagement: '', immediate: false,
  });
});

test('extracts range, engagement, immediate availability and compound technology names', () => {
  const result = parseTalentPrompt('Find C# and .NET developers in Bangalore with 5–8 years, full-time and available immediately.');
  assert.deepEqual(result, {
    terms: ['csharp', 'dotnet', 'developers'],
    location: 'Bengaluru', minYears: 5, maxYears: 8, engagement: 'FTE', immediate: true,
  });
});

test('recognizes an unlisted city and a maximum experience constraint', () => {
  const result = parseTalentPrompt('Find Java developers in Toronto with up to 7 years.');
  assert.equal(result.location, 'Toronto');
  assert.equal(result.minYears, null);
  assert.equal(result.maxYears, 7);
});
