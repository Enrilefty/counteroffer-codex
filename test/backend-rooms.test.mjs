import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoomsHandler, SupabaseRestStore } from '../netlify/functions/rooms.mjs';

const FIXED_NOW = new Date('2026-12-10T20:00:00.000Z');
const VIEWER_A = '11111111-1111-4111-8111-111111111111';
const VIEWER_B = '22222222-2222-4222-8222-222222222222';

class MemoryStore {
  rooms = new Map();
  visitors = new Map();

  async getRoom(id) {
    const row = this.rooms.get(id);
    return row ? structuredClone(row) : null;
  }

  async createRoom(id, state) {
    const row = { id, state: structuredClone(state), revision: 1 };
    this.rooms.set(id, row);
    return structuredClone(row);
  }

  async compareAndSwapRoom(id, expectedRevision, state) {
    const row = this.rooms.get(id);
    if (!row || row.revision !== expectedRevision) return null;
    const updated = { id, state: structuredClone(state), revision: row.revision + 1 };
    this.rooms.set(id, updated);
    return structuredClone(updated);
  }

  async touchViewer(roomId, viewerId, lastSeen) {
    this.visitors.set(roomId + ':' + viewerId, { roomId, viewerId, lastSeen });
  }

  async removeStaleViewers(roomId, cutoff) {
    for (const [key, row] of this.visitors) {
      if (row.roomId === roomId && row.lastSeen < cutoff) this.visitors.delete(key);
    }
  }

  async countActiveViewers(roomId, cutoff) {
    return [...this.visitors.values()].filter((row) => row.roomId === roomId && row.lastSeen >= cutoff).length;
  }
}

function makeTestServer(options = {}) {
  const store = options.store ?? new MemoryStore();
  const handler = createRoomsHandler({
    store,
    clock: () => FIXED_NOW,
    ...options,
  });
  return { store, handler };
}

async function post(handler, payload) {
  return handler(new Request('https://counteroffer.test/.netlify/functions/rooms', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  }));
}

async function get(handler, id, viewerId = VIEWER_A, token) {
  const headers = token ? { 'x-room-token': token } : {};
  return handler(new Request(
    'https://counteroffer.test/.netlify/functions/rooms?id=' + encodeURIComponent(id) +
      '&viewer=' + encodeURIComponent(viewerId),
    { method: 'GET', headers },
  ));
}

async function json(response) {
  return response.json();
}

test('AI moves change the final rate while private limits and identities stay outside the model requests', async () => {
  const calls = [];
  const moves = [
    { amount: 540, line: 'I can schedule the work this week if the scope stays focused.' },
    {
      demoA: { amount: 5600, line: 'Out of range.' },
      demoB: { amount: 620, line: 'This would go below the minimum.' },
      live: { amount: 715, line: 'Reach me at fake@example.test' },
    },
  ];
  const { handler } = makeTestServer({
    env: { OPENAI_API_KEY: 'test-model-key' },
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://api.openai.com/v1/responses');
      const body = JSON.parse(options.body);
      calls.push(body);
      const text = JSON.stringify(moves[calls.length - 1]);
      return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text }] }] });
    },
  });
  const created = await json(await post(handler, { action: 'create', title: 'Prep 12 plates for an event', name: 'Private buyer label', budget: 983 }));
  const id = created.room.id;
  const joined = await json(await post(handler, { action: 'join', id, name: 'Private seller label', floor: 613, ask: 810 }));
  assert.equal((await post(handler, { action: 'negotiate', id, token: joined.token, amount: 800 })).status, 403);
  assert.equal((await post(handler, { action: 'negotiate', id, token: created.token, amount: 986 })).status, 400);
  assert.equal(calls.length, 0);
  const result = await json(await post(handler, { action: 'negotiate', id, token: created.token, amount: 800 }));
  assert.equal(calls.length, 2);
  const publicInput = { job: 'Prep [number] plates for an event', target: 800, quotes: { demoA: 1250, demoB: 1490, demoC: 1650, live: 810 } };
  assert.deepEqual(JSON.parse(calls[0].input), publicInput);
  assert.deepEqual(JSON.parse(calls[1].input), { ...publicInput, opening: 540, profiles: {
    demoA: 'Brand design, menus, packaging and landing pages',
    demoB: 'Web development, Supabase, integrations and automation',
    demoC: 'Video editing, product demos, subtitles and motion graphics',
    live: '',
  } });
  assert.ok(calls.every((body) => body.store === false));
  assert.equal(result.room.negotiationMode, 'ai');
  assert.equal(result.room.counterAmount, 540);
  assert.equal(result.room.winner.amount, 715);
  assert.equal(result.room.winner.isDemo, false);
  assert.doesNotMatch(JSON.stringify(result.room), /fake@example|\$620|\$5,600|\b983\b|\b613\b|buyerTokenHash|tokenHash/);
  assert.equal((await post(handler, { action: 'accept', id, token: created.token })).status, 403);
  const confirmed = await json(await post(handler, { action: 'accept', id, token: joined.token }));
  assert.equal(confirmed.room.phase, 'accepted');
  assert.equal(confirmed.room.savings, 95);
});

test('best skill match gets a final counter using public terms and still cannot undercut its private floor', async () => {
  for (const floor of [677, 721]) {
    let shortlistTerms;
    let lastLookTerms;
    const { handler } = makeTestServer({ negotiate: async (terms) => {
      shortlistTerms = terms;
      return {
        buyer: { amount: 620, line: 'Could we trim the scope?' },
        sellers: { demoA: { amount: 700, fit: 1 }, demoB: { amount: 850, fit: 1 }, demoC: { amount: 830, fit: 2 }, live: { amount: 790, fit: 3 } },
        lastChance: async (terms) => { lastLookTerms = terms; return { amount: 700, line: 'I can work within the buyer budget.' }; },
      };
    } });
    const { room, token } = await json(await post(handler, { action: 'create', title: 'Add captions to a product walkthrough', budget: 1267 }));
    const seller = await json(await post(handler, { action: 'join', id: room.id, name: 'Clip studio', skills: 'Subtitles and product video', ask: 900, floor }));
    const result = await json(await post(handler, { action: 'negotiate', id: room.id, token, amount: 850 }));
    // The live bidder has a seat and the two highest-fit demos get the other spots.
    assert.equal(shortlistTerms.profiles.live, 'Subtitles and product video');
    assert.deepEqual(lastLookTerms, { job: 'Add captions to a product walkthrough', skills: 'Subtitles and product video', opening: 620, competingOffer: 700, publicAsk: 900 });
    assert.equal(result.room.winner.amount, 700);
    assert.equal(result.room.winner.isDemo, floor > 700);
    assert.ok(result.room.events.some((item) => item.label === 'Last look'));
    assert.doesNotMatch(JSON.stringify(result.room), /\b677\b|\b721\b|\b1267\b|"floor"|"budget"/);
    const { room: sellerRoom } = await json(await get(handler, room.id, VIEWER_A, seller.token));
    assert.equal(Boolean(sellerRoom.bidderResult), floor > 700);
    const { room: spectator } = await json(await get(handler, room.id, VIEWER_B));
    assert.equal(spectator.bidderResult, '');
  }
});

test('stage feed serializes only curated fictional accepted demo rooms and never role secrets', async () => {
  const { handler, store } = makeTestServer();
  const create = (title, practice, name) => post(handler, { action: 'create', title, budget: 1900, practice, name }).then(json);
  const fixture = await create('Curated sample for Real Participant Name', true, 'Real Participant Name');
  const privateRoom = await create('Ordinary room', false);
  const unlisted = await create('Unlisted practice', true);
  const humanPractice = await create('Invited bidder practice', true);
  await post(handler, { action: 'counter', id: fixture.room.id, token: fixture.token, amount: 900 });
  await post(handler, { action: 'accept', id: fixture.room.id, token: fixture.token });
  store.rooms.get(fixture.room.id).state.showcase = true;
  await post(handler, { action: 'join', id: humanPractice.room.id, name: 'Human bidder test', floor: 940, ask: 1110 });
  await post(handler, { action: 'counter', id: humanPractice.room.id, token: humanPractice.token, amount: 900 });
  await post(handler, { action: 'accept', id: humanPractice.room.id, token: humanPractice.token });
  store.rooms.get(humanPractice.room.id).state.showcase = true;
  store.showcaseRooms = async () => [...store.rooms.values()];
  const data = await json(await handler(new Request('https://counteroffer.test/.netlify/functions/rooms?showcase=1')));
  assert.deepEqual(data.rooms.map((room) => room.title), ['Curated sample for the sample buyer']);
  assert.deepEqual(Object.keys(data.rooms[0]), ['title', 'practice', 'phase', 'offers', 'events', 'winner']);
  assert.equal(data.rooms[0].events.at(-1).text, 'The final offer was accepted for this simulation.');
  assert.doesNotMatch(JSON.stringify(data), /budget|floor|TokenHash|Real Participant Name|Ordinary room|Unlisted practice|Human bidder test/);
  assert.ok([fixture, privateRoom, unlisted].every(({ room, token }) => !JSON.stringify(data).includes(token) && !JSON.stringify(data).includes(room.id)));
});

test('a room claims at most one AI round and recovers to a manual counter if the model fails', async () => {
  let calls = 0;
  let start;
  const started = new Promise((resolve) => { start = resolve; });
  let fail;
  const model = new Promise((resolve, reject) => { fail = reject; });
  const { handler } = makeTestServer({ negotiate: () => { calls += 1; start(); return model; } });
  const created = await json(await post(handler, { action: 'create', title: 'Prep food', budget: 970 }));
  const id = created.room.id;
  const token = created.token;
  const payload = { action: 'negotiate', id, token, amount: 700 };
  const pending = post(handler, payload);
  await started;
  const view = await json(await get(handler, id, VIEWER_A, token));
  assert.equal(view.room.negotiating, true);
  assert.equal(view.room.canCounter, false);
  assert.equal((await post(handler, payload)).status, 409);
  const manual = { action: 'counter', id, token, amount: 700 };
  assert.equal((await post(handler, manual)).status, 409);
  fail(new Error('Synthetic provider failure'));
  assert.deepEqual(await json(await pending), { error: 'ai_unavailable' });
  assert.equal((await post(handler, payload)).status, 409);
  assert.equal(calls, 1);
  assert.equal((await post(handler, manual)).status, 200);
});

test('a site-wide quota rejection leaves the room open without calling the model', async () => {
  const store = new MemoryStore();
  store.claimNegotiation = async () => ({ limited: true });
  const { handler } = makeTestServer({ store, negotiate: async () => assert.fail('Unexpected model call') });
  const { room, token } = await json(await post(handler, { action: 'create', title: 'Design a book cover', budget: 1000 }));
  const blocked = await post(handler, { action: 'negotiate', id: room.id, token, amount: 850 });
  assert.equal(blocked.status, 429);
  assert.deepEqual(await json(blocked), { error: 'ai_limit_reached' });
  const current = await json(await get(handler, room.id, VIEWER_A, token));
  assert.equal(current.room.canCounter, true);
});

test('live seller can win and confirm, while public reads hide private amounts and tokens', async () => {
  const { handler } = makeTestServer();
  const createdResponse = await post(handler, {
    action: 'create',
    title: 'Replace a water heater',
    name: 'Maya',
    budget: 1087,
  });
  assert.equal(createdResponse.status, 201);
  const created = await json(createdResponse);
  const id = created.room.id;
  const buyerToken = created.token;

  const joinedResponse = await post(handler, {
    action: 'join',
    id,
    name: 'Northside Plumbing',
    floor: 537,
    ask: 947,
  });
  assert.equal(joinedResponse.status, 200);
  const joined = await json(joinedResponse);
  const sellerToken = joined.token;

  const anotherBudget = await json(await post(handler, { action: 'create', title: 'Budget privacy check', budget: 4800 }));
  assert.deepEqual(anotherBudget.room.offers, created.room.offers);
  const sellerView = await json(await get(handler, id, VIEWER_A, sellerToken));
  assert.equal(sellerView.room.role, 'seller');
  assert.equal(sellerView.room.offers.find((offer) => offer.name === 'Northside Plumbing').amount, 947);
  assert.equal(JSON.stringify(sellerView).includes('537'), false);
  assert.equal(JSON.stringify(sellerView).includes('1087'), false);
  assert.equal(JSON.stringify(sellerView).includes(sellerToken), false);
  assert.equal(sellerView.room.viewers, 1);
  const spectatorView = await json(await get(handler, id, VIEWER_B));
  assert.equal(spectatorView.room.viewers, 2);
  assert.equal(spectatorView.room.role, 'spectator');

  const counterResponse = await post(handler, { action: 'counter', id, token: buyerToken, amount: 800 });
  assert.equal(counterResponse.status, 200);
  const counter = await json(counterResponse);
  assert.equal(counter.room.phase, 'offered');
  assert.deepEqual(counter.room.winner, { name: 'Northside Plumbing', amount: 800, isDemo: false });

  const buyerAcceptResponse = await post(handler, { action: 'accept', id, token: buyerToken });
  assert.equal(buyerAcceptResponse.status, 403);
  assert.deepEqual(await json(buyerAcceptResponse), { error: 'winner_token_required' });

  const sellerAcceptResponse = await post(handler, { action: 'accept', id, token: sellerToken });
  assert.equal(sellerAcceptResponse.status, 200);
  const sellerAccepted = await json(sellerAcceptResponse);
  assert.equal(sellerAccepted.room.phase, 'accepted');
  assert.equal(sellerAccepted.room.savings, 147);
  const buyerAccepted = await json(await get(handler, id, VIEWER_A, buyerToken));
  assert.equal(buyerAccepted.room.savings, 147);
  assert.equal(JSON.stringify(buyerAccepted).includes('537'), false);
});

test('a demo winner is visibly simulated and the room cannot be probed with repeated counters', async () => {
  const { handler } = makeTestServer();
  const created = await json(await post(handler, {
    action: 'create', title: 'Practice quote', name: 'Buyer', budget: 1000, practice: true,
  }));
  assert.equal(created.room.offers.length, 3);
  assert.equal(created.room.offers.every((offer) => offer.isDemo), true);

  const noMatchResponse = await post(handler, {
    action: 'counter', id: created.room.id, token: created.token, amount: 500,
  });
  assert.equal(noMatchResponse.status, 200);
  const noMatch = await json(noMatchResponse);
  assert.equal(noMatch.room.phase, 'offered');
  assert.equal(noMatch.room.winner, null);
  assert.match(noMatch.room.events.at(-1).text, /no further counter attempts/);

  const repeated = await post(handler, {
    action: 'counter', id: created.room.id, token: created.token, amount: 900,
  });
  assert.equal(repeated.status, 409);
  assert.deepEqual(await json(repeated), { error: 'counter_already_submitted' });

  const demoRoom = await json(await post(handler, {
    action: 'create', title: 'Demo acceptance', budget: 1000, practice: true,
  }));
  const matched = await json(await post(handler, {
    action: 'counter', id: demoRoom.room.id, token: demoRoom.token, amount: 850,
  }));
  assert.equal(matched.room.winner.isDemo, true);
  const accepted = await json(await post(handler, {
    action: 'accept', id: demoRoom.room.id, token: demoRoom.token,
  }));
  assert.equal(accepted.room.phase, 'accepted');
  assert.equal(accepted.room.savings, 0);
  assert.match(accepted.room.events.at(-1).text, /no real seller confirmed/);
});

test('budget bounds, text filtering, and unknown fields are enforced before writes', async () => {
  const { handler, store } = makeTestServer();
  const badText = await post(handler, {
    action: 'create', title: 'Call me at 555-123-4567', budget: 1000,
  });
  assert.equal(badText.status, 400);
  assert.equal(store.rooms.size, 0);

  const extraField = await post(handler, {
    action: 'create', title: 'Window repair', budget: 1000, privateContact: 'a@example.com',
  });
  assert.equal(extraField.status, 400);
  assert.equal(store.rooms.size, 0);

  const created = await json(await post(handler, { action: 'create', title: 'Window repair', budget: 250 }));
  const overBudget = await post(handler, {
    action: 'counter', id: created.room.id, token: created.token, amount: 251,
  });
  assert.equal(overBudget.status, 400);
  assert.deepEqual(await json(overBudget), { error: 'amount_exceeds_budget' });
  const stillOpen = await json(await post(handler, {
    action: 'counter', id: created.room.id, token: created.token, amount: 200,
  }));
  assert.equal(stillOpen.room.phase, 'offered');
});

test('only one concurrent seller can claim the live slot', async () => {
  const { handler } = makeTestServer();
  const created = await json(await post(handler, { action: 'create', title: 'Roof repair', budget: 5000 }));
  const [first, second] = await Promise.all([
    post(handler, { action: 'join', id: created.room.id, name: 'Seller One', floor: 1000, ask: 4000 }),
    post(handler, { action: 'join', id: created.room.id, name: 'Seller Two', floor: 1200, ask: 4200 }),
  ]);
  assert.deepEqual([first.status, second.status].sort(), [200, 409]);
  const room = await json(await get(handler, created.room.id));
  assert.equal(room.room.offers.filter((offer) => !offer.isDemo).length, 1);
});

test('REST adapter uses atomic revision filters and keeps modern secret keys out of Authorization', async () => {
  const calls = [];
  const fetchImpl = async (input, init) => {
    calls.push({ url: new URL(input), init });
    return new Response(JSON.stringify([{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', state: {}, revision: 8 }]), {
      status: 200,
      headers: { 'content-type': 'application/json', 'content-range': '0-0/1' },
    });
  };
  const store = new SupabaseRestStore({
    SUPABASE_URL: 'http://127.0.0.1:54321',
    SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test_key_value_1234567890',
  }, fetchImpl);
  const updated = await store.compareAndSwapRoom('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 7, { phase: 'open' });
  assert.equal(updated.revision, 8);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.pathname, '/rest/v1/codex_rooms');
  assert.equal(calls[0].url.searchParams.get('revision'), 'eq.7');
  assert.equal(calls[0].init.method, 'PATCH');
  assert.equal(calls[0].init.headers.apikey, 'sb_secret_test_key_value_1234567890');
  assert.equal(calls[0].init.headers.authorization, undefined);
  assert.equal(calls[0].init.headers.prefer, 'return=representation');
  assert.equal(JSON.parse(calls[0].init.body).revision, 8);
});
