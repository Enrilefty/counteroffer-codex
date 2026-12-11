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
  assert.equal(created.room.offers.length, 2);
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
