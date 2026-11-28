import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seed, derive, reduce, type State, type Action } from '../src/store';
import { emptyCtx, handle, liveIngest, type Ctx, type Env } from '../src/assistant';
import { draftIssues, type Draft } from '../src/parser';

// Follow-up utterances that complete or correct a pending row must UPDATE that row, not add a new one.
// Each scenario is run twice: through live speech (liveIngest) and through typed/sent text (handle).

const NOW = new Date(2026, 10, 28, 10, 0).getTime();
function harness() {
  let state: State = { ...seed(), txns: [] };
  let clock = NOW;
  const env: Env = {
    get: () => ({ s: state, derived: derive(state.products, state.txns) }),
    apply: (a: Action) => { try { state = reduce(state, a); return { ok: true }; } catch (e) { return { ok: false, error: (e as Error).message }; } },
    makeFile: () => ({ ok: true, filename: 'x.xlsx' }),
    now: () => clock,
  };
  let ctx: Ctx = emptyCtx();
  const live = (t: string) => { clock += 2000; const o = liveIngest(t, ctx, env); ctx = o.ctx; return o.replies.map(r => r.say).join(' '); };
  const send = (t: string) => { clock += 6000; const o = handle(t, ctx, env); ctx = o.ctx; return o.replies.map(r => r.say).join(' '); };
  const rows = (): Draft[] => { const p = ctx.pending; return p && (p.kind === 'review' || p.kind === 'duplicate') ? p.drafts : []; };
  const issues = () => draftIssues(rows(), state, derive(state.products, state.txns));
  const name = (d: Draft) => state.products.find(p => p.id === d.productId)?.name;
  return { live, send, rows, issues, name, get state() { return state; } };
}

for (const mode of ['live', 'send'] as const) {
  test(`[${mode}] A. missing price is filled in on the same row`, () => {
    const h = harness(); const say = mode === 'live' ? h.live : h.send;
    say('I bought 3 kg of sugar.');
    assert.equal(h.rows().length, 1);
    const r = say('The price for the sugar is 90.');
    assert.equal(h.rows().length, 1, 'no new row');
    const d = h.rows()[0];
    assert.deepEqual([h.name(d), d.qty], ['Sugar', 3]);
    // "price … is 90" with 3 kg could be per kg or total — BOLI must ask, with ₹90 already on the row
    assert.equal(d.ambiguousMoney, 90);
    assert.match(r, /per kg or the total/i);
    // answering resolves it on the same row
    say('90 rupees total');
    assert.deepEqual([h.rows().length, h.rows()[0].amount, h.rows()[0].ambiguousMoney], [1, 90, undefined]);
  });

  test(`[${mode}] B. missing quantity then price, one row`, () => {
    const h = harness(); const say = mode === 'live' ? h.live : h.send;
    say('I bought sugar.');
    assert.equal(h.rows().length, 1);
    say('It is 3 kilos.');
    assert.deepEqual([h.rows().length, h.rows()[0].qty], [1, 3]);
    say('The price is 90 rupees in total.');
    assert.deepEqual([h.rows().length, h.name(h.rows()[0]), h.rows()[0].qty, h.rows()[0].amount], [1, 'Sugar', 3, 90]);
  });

  test(`[${mode}] C. correcting an existing price changes the original row`, () => {
    const h = harness(); const say = mode === 'live' ? h.live : h.send;
    say('I bought 3 kg of sugar for 100 rupees.');
    assert.equal(h.rows()[0].amount, 100);
    say('Actually, the price for the sugar is 90.');
    assert.equal(h.rows().length, 1, 'no new row');
    // the 100 was a total, so "the price is 90" replaces the total
    assert.deepEqual([h.rows()[0].qty, h.rows()[0].amount, h.rows()[0].rate], [3, 90, 30]);
  });

  test(`[${mode}] D. an explicitly separate purchase is a new row`, () => {
    const h = harness(); const say = mode === 'live' ? h.live : h.send;
    say('I bought 3 kg of sugar for 90 rupees.');
    say('I also bought 5 kg of rice for 250 rupees.');
    assert.deepEqual(h.rows().map(d => [h.name(d), d.qty, d.amount]), [['Sugar', 3, 90], ['Rice', 5, 250]]);
  });

  test(`[${mode}] E. ambiguous correction with two sugar rows asks, changes nothing`, () => {
    const h = harness(); const say = mode === 'live' ? h.live : h.send;
    say('I bought 3 kg of sugar for 100 rupees and 5 kg of sugar for 200 rupees.');
    assert.equal(h.rows().length, 2);
    const before = JSON.stringify(h.rows());
    const r = say('Change the sugar price to 90.');
    assert.match(r, /which/i);
    assert.equal(JSON.stringify(h.rows()), before, 'no row modified');
  });
}

test('follow-up values are kept by later speech and end up in the saved records', () => {
  const h = harness();
  h.live('I bought sugar.');
  h.live('It is 3 kilos.');
  h.live('The price is 90 rupees in total.');
  h.live('I also bought 5 kg of rice for 250 rupees.');
  assert.deepEqual(h.rows().map(d => [h.name(d), d.qty, d.amount]), [['Sugar', 3, 90], ['Rice', 5, 250]]);
  assert.equal(h.state.txns.length, 0, 'not saved before confirmation');
  h.send('confirm');
  assert.deepEqual(h.state.txns.map(t => [t.qty, t.amount]).sort(), [[3, 90], [5, 250]]);
});
