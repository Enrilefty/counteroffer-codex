import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { CounterofferPostgresStore } from '../../server/postgres-store.mjs';
import { createNegotiator } from '../../server/negotiator.mjs';

const ROOMS_TABLE = 'codex_rooms';
const VISITORS_TABLE = 'codex_room_visitors';
const MAX_BODY_BYTES = 4096;
const MAX_TITLE_LENGTH = 180;
const MAX_NAME_LENGTH = 48;
const MAX_MONEY_DOLLARS = 1_000_000;
const VIEWER_TTL_MS = 45_000;
const NEGOTIATION_LEASE_MS = 35_000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
const URL_PATTERN = /(?:https?:\/\/|www\.)/i;
const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;
const PHONE_PATTERN = /\+?(?:\d[\s().-]?){6,}\d/;
const MARKUP_PATTERN = /<[^>]*>/;
const ABUSIVE_PATTERN = /\b(?:fuck(?:er|ing|ed|s)?|shit|bitch|cunt|asshole|motherfucker|nigger|nigga|faggot|retard)\b/i;

class ApiError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

class StoreError extends Error {
  constructor(code = 'storage_error') {
    super(code);
    this.code = code;
  }
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

function errorResponse(status, code) {
  return jsonResponse({ error: code }, status);
}

function getUuid(value, field) {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new ApiError(400, 'invalid_' + field);
  }
  return value.toLowerCase();
}

function getToken(value) {
  if (typeof value !== 'string' || !TOKEN_PATTERN.test(value)) {
    throw new ApiError(401, 'invalid_token');
  }
  return value;
}

function hashToken(token) {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function tokenMatches(token, expectedHash) {
  if (!token || typeof expectedHash !== 'string' || !/^[a-f0-9]{64}$/i.test(expectedHash)) return false;
  const actual = Buffer.from(hashToken(token), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function requireExactKeys(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApiError(400, 'invalid_body');
  }
  const allowed = new Set(keys);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new ApiError(400, 'unexpected_field');
  }
}

function getText(value, field, maxLength, { optional = false, fallback = '' } = {}) {
  if (value === undefined && optional) return fallback;
  if (typeof value !== 'string') throw new ApiError(400, 'invalid_' + field);
  const text = value.normalize('NFKC').trim().replace(/\s+/g, ' ');
  if (optional && text.length === 0) return fallback;
  if (text.length === 0 || text.length > maxLength || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new ApiError(400, 'invalid_' + field);
  }
  if (URL_PATTERN.test(text) || EMAIL_PATTERN.test(text) || PHONE_PATTERN.test(text) || MARKUP_PATTERN.test(text)) {
    throw new ApiError(400, 'contact_details_or_links_not_allowed');
  }
  if (ABUSIVE_PATTERN.test(text)) throw new ApiError(400, 'invalid_' + field);
  return text;
}

function getMoney(value, field) {
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_MONEY_DOLLARS) {
    throw new ApiError(400, 'invalid_' + field);
  }
  return value;
}

function moneyText(amount) {
  return '$' + amount.toLocaleString('en-US');
}

function makeDemoSellers() {
  return [
    { key: 'demo-a', name: 'Marigold Studio', skills: 'Brand design, menus, packaging and landing pages', ask: 1250, floor: 560, isDemo: true },
    { key: 'demo-b', name: 'Stackline', skills: 'Web development, Supabase, integrations and automation', ask: 1490, floor: 740, isDemo: true },
    { key: 'demo-c', name: 'Cutroom', skills: 'Video editing, product demos, subtitles and motion graphics', ask: 1650, floor: 740, isDemo: true },
  ];
}

function aiPending(state, now) {
  return state.phase === 'open' && state.aiStartedAt && !state.aiFinished &&
    now.getTime() < Date.parse(state.aiStartedAt) + NEGOTIATION_LEASE_MS;
}

function visibleRoom(id, state, role, viewers, now = new Date()) {
  const accepted = state.phase === 'accepted';
  const isBuyer = role === 'buyer';
  const negotiating = Boolean(aiPending(state, now));
  const liveWinner = accepted && !state.winner.isDemo ? state.liveSeller : null;
  const savings = liveWinner && !state.practice ? liveWinner.ask - state.winner.amount : 0;
  const canAccept = state.phase === 'offered' && Boolean(state.winner) && (
    (state.winner.isDemo && isBuyer) || (!state.winner.isDemo && role === 'seller')
  );
  const bidderLost = role === 'seller' && (state.phase === 'offered' || accepted) && state.winner?.key !== state.liveSeller?.key;

  return {
    id,
    title: state.title,
    buyerName: state.buyerName,
    practice: state.practice,
    phase: state.phase,
    role,
    offers: state.sellers.map((seller) => ({
      name: seller.name,
      amount: seller.ask,
      isDemo: seller.isDemo,
      skills: seller.skills || '',
    })),
    events: state.events.map(({ label, text }) => ({ label, text })),
    winner: state.winner
      ? { name: state.winner.name, amount: state.winner.amount, isDemo: state.winner.isDemo }
      : null,
    counterAmount: state.counterAmount ?? null,
    canAccept,
    canJoin: role === 'spectator' && state.phase === 'open' && !state.liveSeller && !negotiating,
    canCounter: isBuyer && state.phase === 'open' && !negotiating,
    canNegotiate: isBuyer && state.phase === 'open' && !state.aiStartedAt,
    negotiating,
    negotiationMode: state.negotiationMode ?? null,
    bidderResult: bidderLost ? (state.winner
      ? `${state.winner.name} led this round at ${moneyText(state.winner.amount)}. ${state.bidderLossReason || 'The ledger shows the competing quotes.'}`
      : 'No final offer qualified in this round. The ledger shows how it ended.') : '',
    savings,
    viewers,
  };
}

function showcaseRoom(state) {
  const buyerName = state.buyerName;
  const identity = buyerName && buyerName.toLowerCase() !== 'buyer'
    ? new RegExp(buyerName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
    : null;
  const redact = (text) => identity ? text.replace(identity, 'the sample buyer') : text;
  return {
    title: redact(state.title),
    practice: true,
    phase: 'accepted',
    offers: state.sellers.map(({ name, skills, ask }) => ({ name, skills: skills || '', amount: ask, isDemo: true })),
    events: state.events.map(({ label, text }) => ({
      label: redact(label),
      text: label === 'Room opened' ? 'The sample buyer opened a negotiation room.'
        : label === 'Demo acceptance' ? 'The final offer was accepted for this simulation.' : redact(text),
    })),
    winner: { name: state.winner.name, amount: state.winner.amount, isDemo: true },
  };
}

function roleForToken(state, token) {
  if (!token || !TOKEN_PATTERN.test(token)) return 'spectator';
  if (tokenMatches(token, state.buyerTokenHash)) return 'buyer';
  if (state.liveSeller && tokenMatches(token, state.liveSeller.tokenHash)) return 'seller';
  return 'spectator';
}

function appendEvent(state, label, text, now) {
  state.events.push({ label, text, at: now.toISOString() });
  if (state.events.length > 24) state.events.splice(0, state.events.length - 24);
}

function makeToken() {
  return randomBytes(32).toString('base64url');
}

function makeRestStore(env, fetchImpl) {
  return new SupabaseRestStore(env, fetchImpl);
}

export class SupabaseRestStore {
  constructor(env = process.env, fetchImpl = globalThis.fetch) {
    const rawUrl = env.SUPABASE_URL;
    const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
    if (typeof rawUrl !== 'string' || typeof serviceKey !== 'string' || serviceKey.length < 16) {
      throw new StoreError('storage_config');
    }
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new StoreError('storage_config');
    }
    const localHosts = new Set(['localhost', '127.0.0.1', '::1']);
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && localHosts.has(parsed.hostname))) {
      throw new StoreError('storage_config');
    }
    if (typeof fetchImpl !== 'function') throw new StoreError('storage_config');
    this.baseUrl = parsed.origin.replace(/\/$/, '') + '/rest/v1';
    this.serviceKey = serviceKey;
    this.fetchImpl = fetchImpl;
  }

  async request(table, params, { method = 'GET', body, prefer, range } = {}) {
    const url = new URL(this.baseUrl + '/' + table);
    for (const [key, value] of Object.entries(params ?? {})) url.searchParams.set(key, value);
    const headers = {
      apikey: this.serviceKey,
      accept: 'application/json',
    };
    if (!this.serviceKey.startsWith('sb_secret_')) {
      headers.authorization = 'Bearer ' + this.serviceKey;
    }
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (prefer) headers.prefer = prefer;
    if (range) headers.range = range;
    let response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      throw new StoreError('storage_unavailable');
    }
    if (!response.ok) throw new StoreError('storage_error');
    if (response.status === 204) return { rows: [], count: null };
    let rows;
    try {
      rows = await response.json();
    } catch {
      throw new StoreError('storage_error');
    }
    if (!Array.isArray(rows)) throw new StoreError('storage_error');
    const contentRange = response.headers.get('content-range');
    const match = typeof contentRange === 'string' ? contentRange.match(/\/(\d+|\*)$/) : null;
    return { rows, count: match && match[1] !== '*' ? Number(match[1]) : null };
  }

  async getRoom(id) {
    const { rows } = await this.request(ROOMS_TABLE, {
      id: 'eq.' + id,
      select: 'id,state,revision',
    });
    return rows[0] ?? null;
  }

  async showcaseRooms() {
    const { rows } = await this.request(ROOMS_TABLE, {
      state: 'cs.{"practice":true,"showcase":true,"phase":"accepted","liveSeller":null,"winner":{"isDemo":true}}',
      order: 'created_at.desc',
      limit: '8',
      select: 'id,state',
    });
    return rows;
  }

  async createRoom(id, state) {
    const { rows } = await this.request(ROOMS_TABLE, { select: 'id,state,revision' }, {
      method: 'POST',
      body: { id, state, revision: 1 },
      prefer: 'return=representation',
    });
    if (!rows[0]) throw new StoreError('storage_error');
    return rows[0];
  }

  async compareAndSwapRoom(id, expectedRevision, state) {
    const { rows } = await this.request(ROOMS_TABLE, {
      id: 'eq.' + id,
      revision: 'eq.' + expectedRevision,
      select: 'id,state,revision',
    }, {
      method: 'PATCH',
      body: { state, revision: expectedRevision + 1 },
      prefer: 'return=representation',
    });
    return rows[0] ?? null;
  }

  async touchViewer(roomId, viewerId, lastSeen) {
    await this.request(VISITORS_TABLE, { on_conflict: 'room_id,viewer_id' }, {
      method: 'POST',
      body: { room_id: roomId, viewer_id: viewerId, last_seen: lastSeen },
      prefer: 'resolution=merge-duplicates,return=minimal',
    });
  }

  async removeStaleViewers(roomId, cutoff) {
    await this.request(VISITORS_TABLE, {
      room_id: 'eq.' + roomId,
      last_seen: 'lt.' + cutoff,
    }, { method: 'DELETE', prefer: 'return=minimal' });
  }

  async countActiveViewers(roomId, cutoff) {
    const { rows, count } = await this.request(VISITORS_TABLE, {
      room_id: 'eq.' + roomId,
      last_seen: 'gte.' + cutoff,
      select: 'viewer_id',
    }, { prefer: 'count=exact', range: '0-0' });
    if (count !== null) return count;
    return rows.length;
  }
}

async function readBody(request) {
  const declaredLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    throw new ApiError(413, 'body_too_large');
  }
  const contentType = request.headers.get('content-type') ?? '';
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) throw new ApiError(415, 'json_required');
  let raw;
  try {
    raw = await request.text();
  } catch {
    throw new ApiError(400, 'invalid_body');
  }
  if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) throw new ApiError(413, 'body_too_large');
  try {
    return JSON.parse(raw);
  } catch {
    throw new ApiError(400, 'invalid_json');
  }
}

function storageFor({ store, env, fetchImpl }) {
  if (store) return store;
  if (env.COUNTEROFFER_DATABASE_URL) return new CounterofferPostgresStore(env.COUNTEROFFER_DATABASE_URL);
  return makeRestStore(env, fetchImpl);
}

function getNow(clock) {
  const value = clock();
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new StoreError('clock_error');
  return date;
}

function cutoffAt(now) {
  return new Date(now.getTime() - VIEWER_TTL_MS).toISOString();
}

function buyerTokenFor(state, token) {
  return tokenMatches(token, state.buyerTokenHash);
}

async function updateState(store, row, state) {
  const updated = await store.compareAndSwapRoom(row.id, row.revision, state);
  if (!updated) throw new ApiError(409, 'room_changed');
  return updated;
}

function selectWinner(state, amount) {
  const matches = state.sellers
    .filter((seller) => amount >= seller.floor && amount <= seller.ask)
    .sort((a, b) => a.ask - b.ask || Number(a.isDemo) - Number(b.isDemo) || a.key.localeCompare(b.key));
  return matches[0] ?? null;
}

async function handleGet(request, store, clock) {
  const url = new URL(request.url);
  if (url.searchParams.get('showcase') === '1') {
    const entries = typeof store.showcaseRooms === 'function' ? await store.showcaseRooms() : [];
    return jsonResponse({ rooms: entries
      .filter(({ state }) => state.practice === true && state.showcase === true && state.phase === 'accepted' &&
        state.liveSeller === null && state.winner?.isDemo === true && state.sellers.every((seller) => seller.isDemo === true))
      .map(({ state }) => showcaseRoom(state)) });
  }
  const id = getUuid(url.searchParams.get('id'), 'id');
  const viewerId = getUuid(url.searchParams.get('viewer'), 'viewer');
  const row = await store.getRoom(id);
  if (!row) throw new ApiError(404, 'room_not_found');

  const now = getNow(clock);
  const cutoff = cutoffAt(now);
  await store.touchViewer(id, viewerId, now.toISOString());
  await store.removeStaleViewers(id, cutoff);
  const viewers = await store.countActiveViewers(id, cutoff);
  const token = request.headers.get('x-room-token');
  const room = visibleRoom(id, row.state, roleForToken(row.state, token), viewers, now);
  if (typeof store.todaySavings === 'function') room.todaySavings = await store.todaySavings();
  return jsonResponse({ room });
}

async function handleCreate(body, store, deps) {
  requireExactKeys(body, ['action', 'title', 'name', 'budget', 'practice']);
  if (body.action !== 'create') throw new ApiError(400, 'invalid_action');
  const title = getText(body.title, 'title', MAX_TITLE_LENGTH);
  const buyerName = getText(body.name, 'name', MAX_NAME_LENGTH, { optional: true, fallback: 'Buyer' });
  const budget = getMoney(body.budget, 'budget');
  if (body.practice !== undefined && typeof body.practice !== 'boolean') {
    throw new ApiError(400, 'invalid_practice');
  }
  const practice = body.practice ?? false;
  const buyerToken = deps.tokenFactory();
  const now = getNow(deps.clock);
  const id = deps.idFactory().toLowerCase();
  const state = {
    title,
    buyerName,
    practice,
    budget,
    phase: 'open',
    counterUsed: false,
    buyerTokenHash: hashToken(buyerToken),
    liveSeller: null,
    sellers: makeDemoSellers(),
    events: [],
    winner: null,
  };
  appendEvent(state, 'Room opened', buyerName + ' opened a negotiation room. The demo bidders are ready.', now);
  const row = await store.createRoom(id, state);
  return jsonResponse({ room: visibleRoom(row.id, row.state, 'buyer', 0), token: buyerToken }, 201);
}

async function handleJoin(body, store, deps) {
  requireExactKeys(body, ['action', 'id', 'name', 'floor', 'ask', 'skills']);
  if (body.action !== 'join') throw new ApiError(400, 'invalid_action');
  const id = getUuid(body.id, 'id');
  const name = getText(body.name, 'name', MAX_NAME_LENGTH, { optional: true, fallback: 'Seller' });
  const floor = getMoney(body.floor, 'floor');
  const ask = getMoney(body.ask, 'ask');
  const skills = getText(body.skills, 'skills', 160, { optional: true });
  if (floor > ask) throw new ApiError(400, 'floor_above_ask');

  const row = await store.getRoom(id);
  if (!row) throw new ApiError(404, 'room_not_found');
  const state = structuredClone(row.state);
  if (state.phase !== 'open' || state.counterUsed || aiPending(state, getNow(deps.clock))) {
    throw new ApiError(409, 'room_not_open');
  }
  if (state.liveSeller) throw new ApiError(409, 'seller_slot_taken');

  const sellerToken = deps.tokenFactory();
  state.liveSeller = { key: 'live', name, ask, floor, tokenHash: hashToken(sellerToken) };
  state.sellers.push({ key: 'live', name, ask, floor, skills, isDemo: false });
  appendEvent(state, 'Seller joined', name + ' joined with a private minimum and a public ask.', getNow(deps.clock));
  const updated = await updateState(store, row, state);
  const viewers = await store.countActiveViewers(updated.id, cutoffAt(getNow(deps.clock)));
  return jsonResponse({ room: visibleRoom(updated.id, updated.state, 'seller', viewers), token: sellerToken }, 200);
}

async function handleCounter(body, store, deps) {
  requireExactKeys(body, ['action', 'id', 'token', 'amount']);
  if (body.action !== 'counter') throw new ApiError(400, 'invalid_action');
  const id = getUuid(body.id, 'id');
  const token = getToken(body.token);
  const amount = getMoney(body.amount, 'amount');
  const row = await store.getRoom(id);
  if (!row) throw new ApiError(404, 'room_not_found');
  if (!buyerTokenFor(row.state, token)) throw new ApiError(403, 'buyer_token_required');
  if (row.state.counterUsed) throw new ApiError(409, 'counter_already_submitted');
  if (row.state.phase !== 'open' || aiPending(row.state, getNow(deps.clock))) {
    throw new ApiError(409, 'room_not_open');
  }
  if (amount > row.state.budget) throw new ApiError(400, 'amount_exceeds_budget');

  const state = structuredClone(row.state);
  state.counterUsed = true;
  state.counterAmount = amount;
  state.phase = 'offered';
  const selected = selectWinner(state, amount);
  state.winner = selected
    ? { key: selected.key, name: selected.name, amount, isDemo: selected.isDemo }
    : null;
  if (selected) {
    appendEvent(
      state,
      'Buyer counter',
      'The buyer proposed ' + moneyText(amount) + '. Only ' + selected.name + ' can confirm these terms.',
      getNow(deps.clock),
    );
  } else {
    appendEvent(
      state,
      'No match',
      'The buyer proposed ' + moneyText(amount) + ', but no bidder matched the terms. This room has no further counter attempts.',
      getNow(deps.clock),
    );
  }
  const updated = await updateState(store, row, state);
  const viewers = await store.countActiveViewers(updated.id, cutoffAt(getNow(deps.clock)));
  return jsonResponse({ room: visibleRoom(updated.id, updated.state, 'buyer', viewers) });
}

function validatedLine(value, fallback) {
  if (typeof value !== 'string' || /[\p{N}\p{Cf}$]/u.test(value) ||
      /\b(?:budget|floor|ceiling|private limit|(?:buyer|seller)['’]?s?\s+(?:maximum|minimum))\b/i.test(value)) return fallback;
  try {
    return getText(value, 'agent_line', 220);
  } catch {
    return fallback;
  }
}

function modelText(value) {
  return value.replace(/\p{N}+/gu, '[number]');
}

function eligibleAmount(amount, seller, opening, target, budget) {
  return Number.isSafeInteger(amount) && amount >= opening && amount >= seller.floor && amount <= seller.ask &&
    amount <= target && amount <= budget;
}

const priceOrder = (a, b) => a.amount - b.amount || b.fit - a.fit || Number(a.isDemo) - Number(b.isDemo) || a.key.localeCompare(b.key);

async function handleNegotiate(body, store, deps) {
  requireExactKeys(body, ['action', 'id', 'token', 'amount']);
  const id = getUuid(body.id, 'id');
  const token = getToken(body.token);
  const target = getMoney(body.amount, 'amount');
  const row = await store.getRoom(id);
  if (!row) throw new ApiError(404, 'room_not_found');
  if (!buyerTokenFor(row.state, token)) throw new ApiError(403, 'buyer_token_required');
  if (row.state.phase !== 'open' || row.state.aiStartedAt) throw new ApiError(409, 'negotiation_already_started');
  if (target > row.state.budget) throw new ApiError(400, 'amount_exceeds_budget');
  if (!deps.negotiate) throw new ApiError(503, 'ai_unavailable');

  const state = structuredClone(row.state);
  const now = getNow(deps.clock);
  state.aiStartedAt = now.toISOString();
  const claimed = store.claimNegotiation
    ? await store.claimNegotiation(id, row.revision, state)
    : { row: await store.compareAndSwapRoom(id, row.revision, state) };
  if (claimed.limited) throw new ApiError(429, 'ai_limit_reached');
  if (!claimed.row) throw new ApiError(409, 'room_changed');

  const bidderSlots = { 'demo-a': 'demoA', 'demo-b': 'demoB', 'demo-c': 'demoC', live: 'live' };
  const quotes = Object.fromEntries(state.sellers.map((seller) => [bidderSlots[seller.key], seller.ask]));
  const profiles = Object.fromEntries(state.sellers.map((seller) => [bidderSlots[seller.key], modelText(seller.skills || '')]));
  let round;
  try {
    // Project public negotiation terms explicitly, excluding names and private limits.
    round = await deps.negotiate({ title: modelText(state.title), target, quotes, profiles });
    if (!Number.isSafeInteger(round?.buyer?.amount) || round.buyer.amount < 1 || round.buyer.amount > target || !round.sellers) {
      throw new Error('invalid_round');
    }
  } catch {
    state.aiFinished = true;
    await updateState(store, claimed.row, state);
    throw new ApiError(503, 'ai_unavailable');
  }

  const opening = round.buyer.amount;
  state.aiFinished = true;
  state.negotiationMode = 'ai';
  state.counterUsed = true;
  state.counterAmount = opening;
  state.phase = 'offered';
  const roundAt = getNow(deps.clock);
  appendEvent(state, 'Buyer AI', moneyText(opening) + ' opening offer. ' +
    validatedLine(round.buyer.line, 'I’m opening the bidding for this scope.'), roundAt);

  const candidates = state.sellers.map((seller) => {
    const reply = round.sellers[bidderSlots[seller.key]];
    const fit = seller.skills && [1, 2, 3].includes(reply?.fit) ? reply.fit : 0;
    return { seller, reply, fit };
  });
  const byFit = (a, b) => b.fit - a.fit || Number(a.seller.isDemo) - Number(b.seller.isDemo) || a.seller.ask - b.seller.ask;
  const live = candidates.find(({ seller }) => !seller.isDemo);
  const demoSpots = live ? 2 : 3;
  const shortlist = candidates.filter(({ seller }) => seller.isDemo).sort(byFit).slice(0, demoSpots);
  if (live) shortlist.push(live);
  shortlist.sort(byFit);
  const bestFit = shortlist[0];
  if (bestFit?.fit >= 2) {
    appendEvent(state, 'Skill match', bestFit.seller.name + ' was the lead skill match for this job.', roundAt);
  }
  const ranked = shortlist.flatMap(({ seller, reply, fit }) => {
    const amount = reply?.amount;
    if (!eligibleAmount(amount, seller, opening, target, state.budget)) {
      appendEvent(state, seller.name + ' AI', 'Did not put forward an eligible offer.', roundAt);
      return [];
    }
    appendEvent(state, seller.name + ' AI', moneyText(amount) + ' final offer. ' +
      validatedLine(reply.line, 'I can offer this rate for the stated scope.'), roundAt);
    return [{ key: seller.key, name: seller.name, amount, isDemo: seller.isDemo, fit }];
  }).sort(priceOrder);

  const leader = ranked[0];
  let wonOnLastLook = false;
  if (leader && bestFit.fit >= 2 && bestFit.fit > leader.fit && typeof round.lastChance === 'function') {
    const seller = bestFit.seller;
    appendEvent(state, 'Last look', `${seller.name} gets one chance to match the leading offer of ${moneyText(leader.amount)}.`, roundAt);
    const reply = await round.lastChance({ job: modelText(state.title), skills: modelText(seller.skills),
      opening, competingOffer: leader.amount, publicAsk: seller.ask }).catch(() => null);
    const amount = reply?.amount;
    if (eligibleAmount(amount, seller, opening, leader.amount, state.budget)) {
      ranked.unshift({ key: seller.key, name: seller.name, amount, isDemo: seller.isDemo, fit: bestFit.fit });
      wonOnLastLook = true;
      appendEvent(state, seller.name + ' AI', moneyText(amount) + ' revised offer. ' +
        validatedLine(reply.line, 'I can revise the quote for the stated scope.'), getNow(deps.clock));
    } else {
      appendEvent(state, 'Last look result', 'The leading offer stayed on the table.', getNow(deps.clock));
    }
  }

  state.winner = ranked[0] ?? null;
  if (live && state.winner && state.winner.key !== live.seller.key) {
    const liveQuote = ranked.find(({ key }) => key === live.seller.key);
    state.bidderLossReason = liveQuote
      ? (state.winner.amount < liveQuote.amount ? 'The selected bid was lower.' : 'The selected bidder had stronger skill fit at the same rate.')
      : 'Your bidder did not put forward an eligible quote.';
  }
  const finishedAt = getNow(deps.clock);
  const reason = wonOnLastLook ? ' The strongest skill match met or beat the leading rate.' : '';
  appendEvent(state, 'Round result', state.winner
    ? state.winner.name + ' led with ' + moneyText(state.winner.amount) + '.' + reason + ' Confirmation is required.'
    : 'No final offer qualified for this round.', finishedAt);
  const updated = await updateState(store, claimed.row, state);
  const viewers = await store.countActiveViewers(id, cutoffAt(finishedAt));
  return jsonResponse({ room: visibleRoom(id, updated.state, 'buyer', viewers, finishedAt) });
}

async function handleAccept(body, store, deps) {
  requireExactKeys(body, ['action', 'id', 'token']);
  if (body.action !== 'accept') throw new ApiError(400, 'invalid_action');
  const id = getUuid(body.id, 'id');
  const token = getToken(body.token);
  const row = await store.getRoom(id);
  if (!row) throw new ApiError(404, 'room_not_found');
  const current = row.state;
  if (current.phase !== 'offered' || !current.winner) throw new ApiError(409, 'no_winner');
  const bidder = current.sellers.find((seller) => seller.key === current.winner.key);
  if (!bidder || current.winner.amount < bidder.floor || current.winner.amount > bidder.ask || current.winner.amount > current.budget) {
    throw new ApiError(409, 'no_winner');
  }

  const authorized = current.winner.isDemo
    ? buyerTokenFor(current, token)
    : Boolean(current.liveSeller && current.liveSeller.key === current.winner.key &&
      tokenMatches(token, current.liveSeller.tokenHash));
  if (!authorized) throw new ApiError(403, 'winner_token_required');

  const state = structuredClone(current);
  state.phase = 'accepted';
  state.acceptedAt = getNow(deps.clock).toISOString();
  if (state.winner.isDemo) {
    appendEvent(
      state,
      'Demo acceptance',
      state.winner.name + ' was marked accepted by ' + state.buyerName + ' for this simulation; no real seller confirmed.',
      new Date(state.acceptedAt),
    );
  } else {
    appendEvent(
      state,
      'Seller accepted',
      state.winner.name + ' accepted at ' + moneyText(state.winner.amount) + '.',
      new Date(state.acceptedAt),
    );
  }
  const updated = await updateState(store, row, state);
  const role = state.winner.isDemo ? 'buyer' : 'seller';
  const viewers = await store.countActiveViewers(updated.id, cutoffAt(getNow(deps.clock)));
  return jsonResponse({ room: visibleRoom(updated.id, updated.state, role, viewers) });
}

export function createRoomsHandler({ store, env = process.env, fetchImpl = globalThis.fetch, negotiate = createNegotiator(env.OPENAI_API_KEY, fetchImpl), idFactory = randomUUID, tokenFactory = makeToken, clock = () => new Date() } = {}) {
  let storage;
  return async function roomsHandler(request, _context) {
    if (!(request instanceof Request)) return errorResponse(400, 'invalid_request');
    const method = request.method.toUpperCase();
    if (method === 'OPTIONS') return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
    if (method !== 'GET' && method !== 'POST') return errorResponse(405, 'method_not_allowed');

    try {
      const activeStore = storage ??= storageFor({ store, env, fetchImpl });
      if (method === 'GET') return await handleGet(request, activeStore, clock);
      const body = await readBody(request);
      if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.action !== 'string') {
        throw new ApiError(400, 'invalid_body');
      }
      const deps = { idFactory, tokenFactory, clock, negotiate };
      if (body.action === 'create') return await handleCreate(body, activeStore, deps);
      if (body.action === 'join') return await handleJoin(body, activeStore, deps);
      if (body.action === 'counter') return await handleCounter(body, activeStore, deps);
      if (body.action === 'negotiate') return await handleNegotiate(body, activeStore, deps);
      if (body.action === 'accept') return await handleAccept(body, activeStore, deps);
      throw new ApiError(400, 'invalid_action');
    } catch (error) {
      if (error instanceof ApiError) return errorResponse(error.status, error.code);
      if (error instanceof StoreError) return errorResponse(503, 'storage_unavailable');
      return errorResponse(500, 'internal_error');
    }
  };
}

export default createRoomsHandler();
