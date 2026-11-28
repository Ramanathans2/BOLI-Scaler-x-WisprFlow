import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeFragments } from '../src/speech';

// These test the transcript-merging logic only. They do NOT prove a real microphone works.

test('18. duplicate recognition fragments are not repeated', () => {
  // Android Chrome can resend the whole sentence as each new final result
  assert.equal(mergeFragments(['I bought', 'I bought 4 kg', 'I bought 4 kg rice']), 'I bought 4 kg rice');
  // the same final delivered twice
  assert.equal(mergeFragments(['sold 3 kg to Ravi', 'sold 3 kg to Ravi']), 'sold 3 kg to Ravi');
  // a fragment that is already the tail of the previous one
  assert.equal(mergeFragments(['paid 200 for transport', 'for transport']), 'paid 200 for transport');
  // overlapping words at the boundary are joined once
  assert.equal(mergeFragments(['bought 4 kg of rice', 'of rice from Kumar']), 'bought 4 kg of rice from Kumar');
});

test('19. long transcript accumulates across many separate results', () => {
  const parts = ['I bought 4 kilos of rice from Kumar at 30 rupees per kilo', 'sold 3 kilos to Ravi at 40 rupees per kilo', 'and paid 200 rupees for transport',
    'then sold 2 kg sugar to Lakshmi on udhaar', 'Ramesh paid 150', 'bought 10 kg dal from Kumar at 90 per kg on credit'];
  const merged = mergeFragments(parts);
  for (const p of parts) assert.ok(merged.includes(p), `kept: ${p}`);
  assert.equal(merged.split(' ').length, parts.join(' ').split(' ').length, 'no words lost or duplicated');
});

test('distinct fragments that merely share a word are both kept', () => {
  assert.equal(mergeFragments(['sold rice', 'rice is finished']), 'sold rice rice is finished');
});
