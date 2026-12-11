(function () {
  'use strict';

  const API_URL = '/.netlify/functions/rooms';
  const POLL_MS = 1800;
  const initialQuery = new URLSearchParams(window.location.search);
  const initialRoomId = initialQuery.get('room') || '';
  const app = document.getElementById('app');
  const toast = document.getElementById('toast');
  const state = {
    roomId: initialRoomId,
    stageMode: initialQuery.get('stage') === '1' && !initialRoomId,
    showcaseRooms: [],
    stageLoading: false,
    stageError: '',
    stageIndex: 0,
    stageEventIndex: 0,
    stagePlaying: false,
    stageFinished: false,
    stageTimer: null,
    room: null,
    token: '',
    viewer: getViewerId(),
    loading: false,
    busy: false,
    error: '',
    replaying: false,
    replayIndex: -1,
    replayTimer: null,
    pollTimer: null,
    toastTimer: null,
    roomSnapshot: '',
    needsRender: false,
    polling: false,
    practiceProfile: null,
    practiceProfileRoomId: '',
    practiceAuto: null,
  };

  const sampleJobs = [
    { title: 'Cafe menu and takeaway packaging', category: 'BRAND DESIGN', icon: 'M', target: 1200, budget: 1700 },
    { title: 'Supabase approval dashboard', category: 'WEB DEVELOPMENT', icon: 'S', target: 1200, budget: 1700 },
    { title: 'Launch video subtitles and edit', category: 'VIDEO PRODUCTION', icon: 'V', target: 1200, budget: 1700 },
  ];

  function getViewerId() {
    try {
      let value = sessionStorage.getItem('counteroffer.viewer');
      if (!value) {
        value = makeId();
        sessionStorage.setItem('counteroffer.viewer', value);
      }
      return value;
    } catch (_) {
      return makeId();
    }
  }

  function makeId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      const r = Math.random() * 16 | 0;
      return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    });
  }

  function tokenKey(id) { return 'counteroffer.room.' + id + '.token'; }
  function roleKey(id) { return 'counteroffer.room.' + id + '.role'; }

  function readToken(id) {
    if (!id) return '';
    try { return localStorage.getItem(tokenKey(id)) || ''; } catch (_) { return ''; }
  }

  function storeAuth(id, token, role) {
    if (!id) return;
    try {
      if (token) localStorage.setItem(tokenKey(id), token);
      if (role) localStorage.setItem(roleKey(id), role);
    } catch (_) {
      showToast('This browser could not save your room key. Keep this tab open.');
    }
    if (token) state.token = token;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function button(label, className, action, disabled) {
    const node = el('button', className, label);
    node.type = 'button';
    if (action) node.addEventListener('click', action);
    if (disabled) node.disabled = true;
    return node;
  }

  function labelForInput(labelText, input, className) {
    const wrap = el('label', 'field' + (className ? ' ' + className : ''));
    wrap.append(el('span', 'field-label', labelText), input);
    return wrap;
  }

  function inputField(type, placeholder, name, options) {
    const input = el('input', 'text-input');
    input.type = type;
    input.name = name;
    input.placeholder = placeholder || '';
    input.autocomplete = options && options.autocomplete ? options.autocomplete : 'off';
    if (options && options.min !== undefined) input.min = options.min;
    if (options && options.max !== undefined) input.max = options.max;
    if (options && options.step !== undefined) input.step = options.step;
    if (options && options.required) input.required = true;
    if (options && options.value) input.value = options.value;
    if (options && options.inputmode) input.inputMode = options.inputmode;
    return input;
  }

  function moneyField(labelText, placeholder, name) {
    const input = inputField('number', placeholder, name, { min: '1', max: '999999', step: '1', required: true, inputmode: 'numeric' });
    const wrap = el('div', 'money-wrap');
    wrap.append(el('span', 'money-sign', '$'), input);
    return { wrapper: labelForInput(labelText, wrap), input };
  }

  function fmtMoney(amount) {
    const value = Number(amount);
    if (!Number.isFinite(value)) return '—';
    return '$' + Math.round(value).toLocaleString('en-US');
  }

  function showToast(message) {
    toast.textContent = message;
    toast.classList.add('visible');
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(function () { toast.classList.remove('visible'); }, 2600);
  }

  async function request(method, params) {
    const headers = {};
    const options = { method, headers };
    let url = API_URL;
    if (method === 'GET') {
      const query = new URLSearchParams({ id: params.id, viewer: state.viewer });
      url += '?' + query.toString();
      const auth = readToken(params.id) || state.token;
      if (auth) headers['x-room-token'] = auth;
    } else {
      headers['content-type'] = 'application/json';
      options.body = JSON.stringify(params);
    }
    let response;
    const controller = new AbortController();
    const requestTimeout = window.setTimeout(function () { controller.abort(); }, params.action === 'negotiate' ? 37000 : 9000);
    options.signal = controller.signal;
    try {
      response = await fetch(url, options);
    } catch (error) {
      if (error && error.name === 'AbortError') throw new Error('The rooms service timed out. Try again in a moment.');
      throw new Error('Could not reach the rooms service. The backend may not be configured yet.');
    } finally {
      window.clearTimeout(requestTimeout);
    }
    let payload;
    try { payload = await response.json(); } catch (_) { payload = {}; }
    if (!response.ok || (payload && payload.error)) {
      const errors = {
        ai_unavailable: 'The AI round could not finish. You can send a manual counter.',
        ai_limit_reached: 'The AI demo has reached its usage limit. You can send a manual counter.',
        amount_exceeds_budget: 'Enter a rate within your private budget.',
      };
      const code = payload && typeof payload.error === 'string' ? payload.error : '';
      const message = (Object.hasOwn(errors, code) && errors[code]) || code || 'Room service returned ' + response.status + '.';
      throw new Error(message);
    }
    return payload || {};
  }

  function updateUrl(id, replace) {
    const url = new URL(window.location.href);
    if (id) {
      url.searchParams.set('room', id);
      url.searchParams.delete('stage');
    }
    else url.searchParams.delete('room');
    window.history[replace ? 'replaceState' : 'pushState']({}, '', url.toString());
  }

  function startRoom(id) {
    window.clearTimeout(state.stageTimer);
    state.stageMode = false;
    window.clearTimeout(state.replayTimer);
    state.replaying = false;
    state.replayIndex = -1;
    state.roomId = id;
    state.room = null;
    state.error = '';
    state.roomSnapshot = '';
    state.loading = true;
    state.token = readToken(id);
    updateUrl(id, false);
    render();
    window.clearInterval(state.pollTimer);
    refreshRoom(false);
    state.pollTimer = window.setInterval(function () { refreshRoom(true); }, POLL_MS);
  }

  async function refreshRoom(silent) {
    if (!state.roomId) return;
    if (state.polling) return;
    const requestedRoomId = state.roomId;
    state.polling = true;
    if (!silent) {
      state.loading = true;
      render();
    }
    try {
      const payload = await request('GET', { id: requestedRoomId });
      if (!payload.room) throw new Error('The room service returned no room data.');
      if (requestedRoomId !== state.roomId) return;
      const snapshot = JSON.stringify(payload.room);
      const changed = snapshot !== state.roomSnapshot;
      const recovered = Boolean(state.error);
      const bidderUpdate = payload.room.role === 'seller' && payload.room.bidderResult &&
        payload.room.bidderResult !== state.room?.bidderResult;
      state.room = payload.room;
      state.roomSnapshot = snapshot;
      if (payload.token) storeAuth(requestedRoomId, payload.token, payload.room.role);
      state.error = '';
      state.loading = false;
      if (state.replaying && state.replayIndex >= (Array.isArray(state.room.events) ? state.room.events.length : 0)) finishReplay();
      if (changed || recovered || !silent) renderRoomSafely();
      if (bidderUpdate) showToast(payload.room.bidderResult);
    } catch (error) {
      state.loading = false;
      state.error = error.message || 'The room could not be loaded.';
      if (state.room) renderRoomSafely();
      else renderRoomError();
    } finally {
      state.polling = false;
      if (requestedRoomId !== state.roomId && state.roomId) refreshRoom(false);
    }
  }

  function renderLoading() {
    app.replaceChildren();
    const outer = el('section', 'loading-view');
    const card = el('div', 'loading-card panel');
    const auto = currentPracticeAuto();
    card.append(el('div', 'loading-orbit'), el('h1', '', auto && auto.status === 'pending' ? 'Starting the sample round…' : 'Opening the room…'));
    card.append(el('p', '', auto && auto.status === 'pending'
      ? 'The AI is testing the public ' + fmtMoney(auto.target) + ' target. If the round cannot finish, a manual counter option will be available.'
      : 'Checking the latest offers and who is here.'));
    outer.append(card);
    app.append(outer);
  }

  function renderRoomError() {
    app.replaceChildren();
    const outer = el('section', 'loading-view');
    const card = el('div', 'error-view panel');
    card.append(el('div', 'empty-spark', '!'), el('h1', '', state.error || 'Room unavailable'), el('p', '', 'The rooms service may not be configured yet, or this room link may have expired. Your browser has not created a substitute room.'), button('Try again', 'primary-button', function () { refreshRoom(false); }));
    app.append(outer);
    outer.append(card);
  }

  function renderHome() {
    app.replaceChildren();
    const layout = el('div', 'home-layout');
    const intro = el('section', 'home-copy');
    intro.append(el('p', 'eyebrow', 'A SMALL ROOM FOR BETTER DEALS'));
    const heading = el('h1');
    heading.append(document.createTextNode('The first number is '), el('em', '', 'just a start.'), document.createTextNode(''));
    intro.append(heading, el('p', 'home-lede', 'Set your terms, invite bidders, and watch AI agents negotiate. Review the final offer before you confirm.'));
    const steps = el('ol', 'process-list');
    [['01', 'Set your terms'], ['02', 'Share the room'], ['03', 'Agree together']].forEach(function (item) {
      const li = el('li');
      li.append(el('span', 'process-number', item[0]), document.createTextNode(item[1]));
      steps.append(li);
    });
    intro.append(steps);

    const stack = el('section', 'entry-stack');
    const create = el('div', 'create-panel panel');
    const top = el('div', 'panel-top');
    const titleGroup = el('div');
    titleGroup.append(el('p', 'panel-kicker', 'FOR THE BUYER'), el('h2', 'panel-title', 'Open a negotiation room'));
    top.append(titleGroup, el('span', 'top-stamp', 'PRIVATE BY LINK'));
    create.append(top);
    const form = el('form', 'form-grid');
    const title = inputField('text', 'e.g. Monthly office cleaning', 'title', { required: true, autocomplete: 'organization-title' });
    const budget = moneyField('PRIVATE MAXIMUM', '850', 'budget');
    const name = inputField('text', 'Optional', 'name', { autocomplete: 'name' });
    form.append(labelForInput('WHAT ARE YOU PRICING?', title, 'wide'), budget.wrapper, labelForInput('YOUR NAME', name));
    const submit = button('Open my room', 'primary-button create-submit', null, false);
    submit.type = 'submit';
    submit.append(el('span', 'button-arrow', '↗'));
    form.append(submit);
    form.addEventListener('submit', async function (event) {
      event.preventDefault();
      if (state.busy) return;
      const cleanTitle = title.value.trim();
      const amount = Number(budget.input.value);
      if (!cleanTitle || !Number.isInteger(amount) || amount < 1) return;
      await createRoom({ title: cleanTitle, name: name.value.trim(), budget: amount, practice: false }, submit, 'Opening your room…');
    });
    create.append(form, el('p', 'microcopy', 'You hold the buyer key. Share the link only with people you want in the room.'));

    const divider = el('div', 'entry-divider', 'OR START WITH A SAMPLE');
    const samples = el('div', 'sample-list');
    sampleJobs.forEach(function (job) {
      const sample = button('', 'sample-card', function () { createPracticeSample(job, sample); });
      sample.setAttribute('aria-label', 'Start fictional practice: ' + job.title + ', with a ' + fmtMoney(job.target) + ' AI target.');
      sample.append(el('span', 'sample-icon', job.icon));
      const sampleCopy = el('span', 'sample-copy');
      sampleCopy.append(
        el('strong', '', job.title),
        el('span', 'sample-detail', job.category + ' · FICTIONAL PRACTICE'),
        el('span', 'sample-target', 'AI target ' + fmtMoney(job.target) + ' · Private max ' + fmtMoney(job.budget)),
      );
      sample.append(sampleCopy, el('span', 'sample-arrow', '→'));
      samples.append(sample);
    });
    stack.append(create, divider, samples);

    const stageDivider = el('div', 'entry-divider', 'OR WATCH THE STAGE DEMO');
    const stageButton = button('', 'stage-entry', enterStage);
    stageButton.append(el('span', 'stage-entry-icon', '▶'));
    const stageCopy = el('span', 'stage-entry-copy');
    stageCopy.append(el('strong', '', 'Watch AI deal replays'), el('span', '', 'THREE FICTIONAL ROOMS · NO REAL DEALS'));
    stageButton.append(stageCopy, el('span', 'sample-arrow', '→'));
    stack.append(stageDivider, stageButton);

    const join = el('div', 'join-line');
    const roomInput = inputField('text', 'Paste a room link or code', 'room', { autocomplete: 'off' });
    roomInput.setAttribute('aria-label', 'Paste a room link or room ID');
    const openButton = button('Open room', 'quiet-button', function () { openRoomFromValue(roomInput.value); });
    roomInput.addEventListener('keydown', function (event) { if (event.key === 'Enter') { event.preventDefault(); openRoomFromValue(roomInput.value); } });
    join.append(roomInput, openButton);
    stack.append(join);

    layout.append(intro, stack);
    app.append(layout);
  }

  function updateStageUrl(replace) {
    const url = new URL(window.location.href);
    url.searchParams.delete('room');
    url.searchParams.set('stage', '1');
    window.history[replace ? 'replaceState' : 'pushState']({}, '', url.toString());
  }

  function enterStage(replaceHistory) {
    window.clearInterval(state.pollTimer);
    window.clearTimeout(state.replayTimer);
    window.clearTimeout(state.stageTimer);
    state.replaying = false;
    state.roomId = '';
    state.room = null;
    state.error = '';
    state.stageMode = true;
    state.stageLoading = true;
    state.stageError = '';
    state.stageIndex = 0;
    state.stageEventIndex = 0;
    state.stagePlaying = false;
    state.stageFinished = false;
    state.showcaseRooms = [];
    updateStageUrl(Boolean(replaceHistory));
    renderStage();
    loadShowcase();
  }

  function leaveStage() {
    window.clearTimeout(state.stageTimer);
    state.stageMode = false;
    state.stageLoading = false;
    state.stagePlaying = false;
    state.stageFinished = false;
    const url = new URL(window.location.href);
    url.searchParams.delete('stage');
    url.searchParams.delete('room');
    window.history.pushState({}, '', url.toString());
    renderHome();
  }

  function normalizeShowcaseRoom(room) {
    if (!room || typeof room !== 'object' || room.practice !== true) return null;
    return {
      title: typeof room.title === 'string' ? room.title : 'Fictional room',
      practice: true,
      phase: typeof room.phase === 'string' ? room.phase : 'closed',
      offers: Array.isArray(room.offers) ? room.offers.map(function (offer) {
        if (!offer || typeof offer !== 'object') return null;
        return {
          name: typeof offer.name === 'string' ? offer.name : 'A bidder',
          amount: isNumericValue(offer.amount) ? Number(offer.amount) : null,
          isDemo: offer.isDemo === true,
          skills: typeof offer.skills === 'string' ? offer.skills : '',
        };
      }).filter(Boolean) : [],
      events: Array.isArray(room.events) ? room.events.map(function (event) {
        if (!event || typeof event !== 'object') return null;
        return {
          label: typeof event.label === 'string' ? event.label : 'ROOM UPDATE',
          text: typeof event.text === 'string' ? event.text : '',
        };
      }).filter(Boolean) : [],
      winner: room.winner && typeof room.winner === 'object' ? {
        name: typeof room.winner.name === 'string' ? room.winner.name : '',
        amount: isNumericValue(room.winner.amount) ? Number(room.winner.amount) : null,
        isDemo: room.winner.isDemo === true,
      } : null,
    };
  }

  async function loadShowcase() {
    if (!state.stageMode) return;
    state.stageLoading = true;
    state.stageError = '';
    renderStage();
    try {
      const response = await fetch(API_URL + '?showcase=1', {
        method: 'GET',
        headers: { accept: 'application/json' },
        cache: 'no-store',
        credentials: 'omit',
      });
      let payload = {};
      try { payload = await response.json(); } catch (_) { payload = {}; }
      if (!response.ok) throw new Error(payload && payload.error || 'Showcase service returned ' + response.status + '.');
      if (!payload || !Array.isArray(payload.rooms)) throw new Error('Showcase service returned no room list.');
      const rooms = payload.rooms.map(normalizeShowcaseRoom).filter(Boolean);
      if (!rooms.length) throw new Error('No curated stage rooms are available yet.');
      if (!state.stageMode) return;
      state.showcaseRooms = rooms;
      state.stageIndex = 0;
      state.stageEventIndex = 0;
      state.stageLoading = false;
      state.stagePlaying = true;
      state.stageFinished = false;
      renderStage();
      scheduleStageTick();
    } catch (error) {
      if (!state.stageMode) return;
      state.stageLoading = false;
      state.stageError = error.message || 'Could not load stage rooms.';
      renderStage();
    }
  }

  function stageRoom() {
    return state.showcaseRooms[state.stageIndex] || null;
  }

  function stageEvents() {
    const room = stageRoom();
    return room && Array.isArray(room.events) ? room.events : [];
  }

  function scheduleStageTick() {
    window.clearTimeout(state.stageTimer);
    if (!state.stageMode || !state.stagePlaying) return;
    state.stageTimer = window.setTimeout(function () {
      const events = stageEvents();
      if (state.stageEventIndex < events.length - 1) {
        state.stageEventIndex += 1;
      } else if (state.stageIndex < state.showcaseRooms.length - 1) {
        state.stageIndex += 1;
        state.stageEventIndex = 0;
      } else {
        state.stageIndex = 0;
        state.stageEventIndex = 0;
      }
      renderStage();
      scheduleStageTick();
    }, 1250);
  }

  function toggleStagePlayback() {
    if (state.stagePlaying) {
      state.stagePlaying = false;
      window.clearTimeout(state.stageTimer);
    } else {
      if (state.stageFinished) {
        state.stageIndex = 0;
        state.stageEventIndex = 0;
        state.stageFinished = false;
      }
      state.stagePlaying = true;
      scheduleStageTick();
    }
    renderStage();
  }

  function stepStageBack() {
    if (state.stageEventIndex > 0) state.stageEventIndex -= 1;
    else if (state.showcaseRooms.length) {
      state.stageIndex = (state.stageIndex - 1 + state.showcaseRooms.length) % state.showcaseRooms.length;
      state.stageEventIndex = Math.max(0, stageEvents().length - 1);
    }
    state.stageFinished = false;
    renderStage();
    scheduleStageTick();
  }

  function skipStage() {
    const events = stageEvents();
    if (state.stageEventIndex < events.length - 1) state.stageEventIndex += 1;
    else if (state.showcaseRooms.length) {
      state.stageIndex = (state.stageIndex + 1) % state.showcaseRooms.length;
      state.stageEventIndex = 0;
    }
    renderStage();
    scheduleStageTick();
  }

  function selectStageRoom(index) {
    if (index < 0 || index >= state.showcaseRooms.length) return;
    window.clearTimeout(state.stageTimer);
    state.stageIndex = index;
    state.stageEventIndex = 0;
    state.stagePlaying = false;
    state.stageFinished = false;
    renderStage();
  }

  function renderStage() {
    const active = document.activeElement;
    const focusKey = app.contains(active) && active ? active.dataset.stageFocus || '' : '';
    app.replaceChildren();
    const page = el('div', 'stage-page');
    const toolbar = el('div', 'stage-toolbar');
    const backHome = button('← Back to Counteroffer', 'back-link', leaveStage);
    toolbar.append(backHome, el('span', 'stage-mode-label', 'PROJECTOR VIEW · PUBLIC DEMOS'));
    page.append(toolbar);

    const intro = el('header', 'stage-intro');
    intro.append(el('p', 'eyebrow', 'THE STAGE'), el('h1', '', 'Watch a deal take shape.'),
      el('p', '', 'Watch AI agents bid on fictional jobs, then scan the QR to start a round on your phone.'));
    page.append(intro);

    if (state.stageLoading) {
      const loading = el('div', 'loading-card panel stage-loading');
      loading.append(el('div', 'loading-orbit'), el('h2', '', 'Loading the demo rooms…'), el('p', '', 'Fetching the curated public showcase.'));
      page.append(loading);
    } else if (state.stageError) {
      const error = el('section', 'stage-error panel');
      error.append(el('h2', '', 'The stage is taking a breath.'), el('p', '', state.stageError), button('Try again', 'primary-button', loadShowcase));
      page.append(error);
    } else if (stageRoom()) {
      const layout = el('div', 'stage-layout');
      layout.append(renderStagePlayer(stageRoom()), renderStageRail());
      page.append(layout);
    }
    app.append(page);
    if (focusKey) {
      const nextFocus = Array.from(app.querySelectorAll('[data-stage-focus]')).find(function (node) { return node.dataset.stageFocus === focusKey; });
      if (nextFocus) nextFocus.focus({ preventScroll: true });
    }
  }

  function renderStagePlayer(room) {
    const player = el('section', 'stage-player');
    const head = el('div', 'stage-room-head room-head');
    const heading = el('div', 'room-heading-wrap');
    heading.append(el('p', 'eyebrow', 'FICTIONAL ROOM · AI NEGOTIATION'));
    heading.append(el('h2', 'room-title', room.title));
    const meta = el('div', 'room-meta');
    meta.append(el('span', 'room-meta-chip practice', 'PRACTICE · SIMULATED DEAL'));
    meta.append(el('span', 'room-meta-chip', 'ROOM ' + (state.stageIndex + 1) + ' OF ' + state.showcaseRooms.length));
    heading.append(meta);
    const phase = el('div', 'room-live');
    phase.append(el('span', 'status-pip'), el('span', '', String(room.phase || 'closed').toUpperCase()));
    head.append(heading, phase);
    player.append(head);

    const result = el('div', 'stage-result-row');
    if (room.winner && isNumericValue(room.winner.amount)) {
      result.append(el('span', 'stage-result-label', 'LEADING OFFER'), el('strong', '', fmtMoney(room.winner.amount)), el('span', 'stage-result-name', room.winner.name || 'Demo bidder'));
    } else {
      result.append(el('span', 'stage-result-label', 'ROUND RESULT'), el('strong', '', 'No eligible offer'), el('span', 'stage-result-name', 'See the public ledger'));
    }
    player.append(result);

    const market = el('section', 'stage-market panel');
    const offerHead = el('div', 'section-head');
    const offerGroup = el('div');
    offerGroup.append(el('h3', '', 'The bidders'));
    offerHead.append(offerGroup, el('span', 'offer-count', room.offers.length + (room.offers.length === 1 ? ' OFFER' : ' OFFERS')));
    market.append(offerHead);
    const offers = el('div', 'offer-list');
    room.offers.forEach(function (offer) {
      const row = el('article', 'offer-row');
      const nameGroup = el('div');
      nameGroup.append(el('div', 'offer-name', offer.name), el('span', 'offer-kind', offer.isDemo ? 'DEMO BIDDER' : 'BIDDER'));
      if (offer.skills.trim()) nameGroup.append(el('span', 'offer-skills', offer.skills));
      row.append(nameGroup, el('div', 'offer-amount', isNumericValue(offer.amount) ? fmtMoney(offer.amount) : '—'));
      row.append(el('span', 'offer-demo', 'FICTIONAL'));
      offers.append(row);
    });
    market.append(offers);
    const ledger = el('section', 'stage-ledger activity-panel panel');
    const ledgerHead = el('div', 'section-head');
    const ledgerGroup = el('div');
    ledgerGroup.append(el('p', 'section-label', 'PUBLIC ROOM NOTES'), el('h3', '', 'Negotiation replay'));
    ledgerHead.append(ledgerGroup, el('span', 'offer-count', state.stagePlaying ? 'PLAYING' : (state.stageFinished ? 'COMPLETE' : 'PAUSED')));
    ledger.append(ledgerHead);
    const events = room.events;
    if (!events.length) ledger.append(el('div', 'activity-empty', 'This room has no public events to replay.'));
    else {
      const list = el('ol', 'activity-list');
      events.slice(Math.max(0, state.stageEventIndex - 2), state.stageEventIndex + 1).reverse().forEach(function (event, index) {
        const item = el('li', 'activity-item' + (index === 0 ? ' active' : ''));
        item.append(el('span', 'activity-time', event.label), el('p', 'activity-text', event.text));
        list.append(item);
      });
      ledger.append(list);
    }
    const controls = el('div', 'stage-controls');
    const back = button('← Back', 'outline-button', stepStageBack);
    back.dataset.stageFocus = 'stage-back';
    const toggle = button(state.stagePlaying ? 'Pause replay' : (state.stageFinished ? 'Replay stage' : 'Resume replay'), 'primary-button stage-play-button', toggleStagePlayback);
    toggle.dataset.stageFocus = 'stage-toggle';
    const skip = button('Skip →', 'outline-button', skipStage);
    skip.dataset.stageFocus = 'stage-skip';
    controls.append(back, toggle, skip);
    player.append(controls, ledger, market);
    return player;
  }

  function renderStageRail() {
    const rail = el('aside', 'stage-rail');
    const invite = el('section', 'stage-invite panel');
    invite.append(el('p', 'panel-kicker', 'JOIN FROM YOUR PHONE'), el('h2', 'panel-title', 'Start your own room'));
    const appUrl = window.location.origin + '/';
    try {
      const image = el('img', 'stage-invite-qr');
      image.src = roomShareQrDataUrl(appUrl);
      image.alt = 'QR code that opens Counteroffer on the app home page.';
      invite.append(image);
    } catch (_) {
      invite.append(el('p', 'stage-qr-error', 'QR code is not available in this browser.'));
    }
    invite.append(el('p', 'stage-invite-copy', 'Scan to open Counteroffer on your phone and create a private practice or live room.'));
    const share = button('Share or copy app link', 'outline-button stage-share-button', function () {
      openShareSheet({
        url: appUrl,
        title: 'Start your own room',
        description: 'Open Counteroffer on your phone to create a room of your own.',
        caption: 'APP HOME · NO ROOM KEY',
        shareTitle: 'Counteroffer',
        shareText: 'Open Counteroffer and start your own negotiation room.',
        copyLabel: 'Copy app link',
      });
    });
    share.dataset.stageFocus = 'stage-invite-share';
    invite.append(share);
    rail.append(invite);

    const shortlist = el('section', 'stage-shortlist panel');
    const head = el('div', 'section-head');
    const shortlistHead = el('div');
    shortlistHead.append(el('p', 'section-label', 'CURATED SHOWCASE'), el('h2', '', 'Room shortlist'));
    head.append(shortlistHead, el('span', 'offer-count', state.showcaseRooms.length + ' ROOMS'));
    shortlist.append(head);
    const list = el('div', 'stage-shortlist-list');
    state.showcaseRooms.forEach(function (room, index) {
      const item = button('', 'stage-shortlist-item' + (index === state.stageIndex ? ' selected' : ''), function () { selectStageRoom(index); });
      item.dataset.stageFocus = 'stage-select-' + index;
      item.setAttribute('aria-pressed', index === state.stageIndex ? 'true' : 'false');
      const copy = el('span', 'stage-shortlist-copy');
      copy.append(el('strong', '', room.title), el('span', '', room.winner && room.winner.name
        ? room.winner.name + (isNumericValue(room.winner.amount) ? ' · ' + fmtMoney(room.winner.amount) : '')
        : 'Fictional AI round'));
      item.append(copy, el('span', 'stage-shortlist-arrow', '→'));
      list.append(item);
    });
    shortlist.append(list);
    rail.append(shortlist);
    return rail;
  }

  async function createRoom(data, sourceButton, busyLabel) {
    if (state.busy) return;
    state.busy = true;
    sourceButton.disabled = true;
    sourceButton.classList.add('is-busy');
    sourceButton.setAttribute('aria-busy', 'true');
    sourceButton.setAttribute('aria-label', busyLabel);
    try {
      state.practiceAuto = null;
      const payload = await request('POST', Object.assign({ action: 'create' }, data));
      if (!payload.room || !payload.room.id) throw new Error('Room service did not return a room ID.');
      state.room = payload.room;
      storeAuth(payload.room.id, payload.token || '', payload.room.role || 'buyer');
      startRoom(payload.room.id);
      showToast(data.practice ? 'Fictional practice room ready.' : 'Your room is open.');
    } catch (error) {
      showToast(error.message || 'Could not create the room.');
      sourceButton.disabled = false;
      sourceButton.classList.remove('is-busy');
      sourceButton.removeAttribute('aria-busy');
      sourceButton.removeAttribute('aria-label');
    } finally {
      state.busy = false;
    }
  }

  async function createPracticeSample(job, sourceButton) {
    if (state.busy) return;
    state.busy = true;
    sourceButton.disabled = true;
    sourceButton.classList.add('is-busy');
    sourceButton.setAttribute('aria-busy', 'true');
    let roomId = '';
    try {
      state.practiceProfile = null;
      state.practiceProfileRoomId = '';
      const created = await request('POST', {
        action: 'create', title: job.title, budget: job.budget, practice: true,
      });
      if (!created.room || !created.room.id || !created.token) throw new Error('Practice room did not return its buyer key.');
      roomId = created.room.id;
      state.practiceAuto = { roomId, status: 'pending', target: job.target, message: '' };
      storeAuth(roomId, created.token, created.room.role || 'buyer');
      startRoom(roomId);
      showToast('Practice room opened. AI is negotiating at ' + fmtMoney(job.target) + '.');

      try {
        const result = await request('POST', { action: 'negotiate', id: roomId, token: created.token, amount: job.target });
        if (state.practiceAuto && state.practiceAuto.roomId === roomId) state.practiceAuto.status = 'complete';
        if (state.roomId === roomId) {
          useActionResult(result);
          showToast(result.room && result.room.winner ? 'Practice round ready to review.' : 'Practice round finished. See the room ledger.');
        }
      } catch (error) {
        if (state.practiceAuto && state.practiceAuto.roomId === roomId) {
          state.practiceAuto.status = 'failed';
          state.practiceAuto.message = error.message || 'The AI round could not finish.';
        }
        if (state.roomId === roomId) {
          await refreshRoom(false);
          showToast('AI could not finish this round. Check the room for a manual counter option.');
        }
      }
    } catch (error) {
      if (roomId) {
        storeAuth(roomId, readToken(roomId), 'buyer');
        startRoom(roomId);
        showToast('Practice room opened, but its AI round could not be staged.');
      } else {
        showToast(error.message || 'Could not open the practice room.');
        sourceButton.disabled = false;
        sourceButton.classList.remove('is-busy');
        sourceButton.removeAttribute('aria-busy');
      }
    } finally {
      state.busy = false;
    }
  }

  async function createPracticeWithBidder(profile, sourceButton) {
    if (state.busy) return;
    state.busy = true;
    sourceButton.disabled = true;
    sourceButton.classList.add('is-busy');
    sourceButton.setAttribute('aria-busy', 'true');
    sourceButton.setAttribute('aria-label', 'Opening practice room with your bidder profile…');
    let roomId = '';
    let buyerToken = '';
    let sellerToken = '';
    let practiceMessage = 'Practice room is open with your bidder profile.';
    try {
      const created = await request('POST', { action: 'create', title: 'Independent services project', name: 'Sample buyer', budget: 1700, practice: true });
      if (!created.room || !created.room.id || !created.token) throw new Error('Practice room did not return its buyer key.');
      roomId = created.room.id;
      buyerToken = created.token;

      const joined = await request('POST', { action: 'join', id: roomId, name: profile.name, floor: profile.floor, ask: profile.ask, skills: profile.skills || '' });
      if (!joined.room || !joined.token) throw new Error('Practice room opened, but the bidder profile could not be posted.');
      sellerToken = joined.token;

      // Keep the public target at or below the bidder's opening ask and the sample budget.
      try {
        const counter = await request('POST', { action: 'negotiate', id: roomId, token: buyerToken, amount: Math.min(1200, profile.ask) });
        if (counter.room && counter.room.winner && !counter.room.winner.isDemo) {
          practiceMessage = 'Your AI bidder has a sample offer to review.';
        } else if (counter.room && counter.room.winner) {
          practiceMessage = 'Another bidder led this practice round. Check the ledger for the offers.';
        } else if (counter.room && counter.room.phase === 'offered') {
          practiceMessage = 'No offer qualified in this practice round.';
        }
      } catch (_) {
        practiceMessage = 'Your profile was added. The sample counter could not be staged.';
      }

      state.practiceProfile = { name: profile.name, floor: profile.floor, ask: profile.ask, skills: profile.skills || '' };
      state.practiceProfileRoomId = roomId;
      storeAuth(roomId, sellerToken, joined.room.role || 'seller');
      startRoom(roomId);
      showToast(practiceMessage);
    } catch (error) {
      if (roomId && buyerToken) {
        storeAuth(roomId, sellerToken || buyerToken, sellerToken ? 'seller' : 'buyer');
        if (sellerToken) {
          state.practiceProfile = { name: profile.name, floor: profile.floor, ask: profile.ask, skills: profile.skills || '' };
          state.practiceProfileRoomId = roomId;
        }
        startRoom(roomId);
        showToast(sellerToken ? 'Practice room opened. The counter could not be staged.' : 'Practice room opened, but the bidder profile needs to be posted.');
      } else {
        showToast(error.message || 'Could not open the practice room.');
        sourceButton.disabled = false;
        sourceButton.classList.remove('is-busy');
        sourceButton.removeAttribute('aria-busy');
        sourceButton.removeAttribute('aria-label');
      }
    } finally {
      state.busy = false;
    }
  }

  function openRoomFromValue(value) {
    let id = String(value || '').trim();
    if (!id) return showToast('Paste a room link or room ID first.');
    try {
      if (/^https?:\/\//i.test(id)) id = new URL(id).searchParams.get('room') || id;
    } catch (_) { /* Keep the pasted value so the service can explain it. */ }
    id = id.replace(/^room=/, '').trim();
    if (!id) return showToast('That link does not contain a room ID.');
    startRoom(id);
  }

  function roleOf(room) { return room && (room.role === 'buyer' || room.role === 'seller') ? room.role : 'spectator'; }

  function currentPracticeAuto() {
    return state.practiceAuto && state.practiceAuto.roomId === state.roomId ? state.practiceAuto : null;
  }

  function renderRoom() {
    if (state.loading && !state.room) return renderLoading();
    if (!state.room) return renderRoomError();
    app.replaceChildren();
    const page = el('div', 'room-page');
    const toolbar = el('div', 'room-toolbar');
    const home = el('button', 'back-link', '← Back to Counteroffer');
    home.type = 'button';
    home.addEventListener('click', function () {
      window.clearInterval(state.pollTimer);
      window.clearTimeout(state.replayTimer);
      state.replaying = false;
      state.roomId = '';
      state.room = null;
      state.error = '';
      updateUrl('', false);
      renderHome();
    });
    const tools = el('div', 'room-toolbar-right');
    const roomShort = String(state.room.id || state.roomId).slice(0, 8).toUpperCase();
    tools.append(el('span', 'room-index', 'ROOM / ' + roomShort));
    tools.append(button('Share room', 'copy-button', openShareSheet));
    toolbar.append(home, tools);
    page.append(toolbar);
    if (state.error) page.append(renderErrorBanner());
    page.append(renderRoomHeader());

    const columns = el('div', 'room-columns');
    const mainCol = el('section', 'room-main-column');
    const sideCol = el('aside', 'room-side-column');
    mainCol.append(renderMarket());

    const role = roleOf(state.room);
    if (state.room.phase === 'accepted') {
      sideCol.append(renderAccepted());
      sideCol.append(renderActivity());
    } else {
      if (role === 'spectator' && state.room.phase !== 'accepted' && state.room.canJoin === true) sideCol.append(renderJoinBox());
      else if (role === 'buyer' && (state.room.canCounter === true || (currentPracticeAuto() && currentPracticeAuto().status === 'pending'))) sideCol.append(renderCounterBox());
      else sideCol.append(renderRoleNote());
      if (state.room.phase === 'offered' && role !== 'spectator' && state.room.canAccept === true) sideCol.append(renderAcceptBox());
      sideCol.append(renderActivity());
      if (state.practiceProfileRoomId === state.roomId && state.practiceProfile && !state.room.negotiating) {
        const again = button('Run bidder practice again →', 'practice-after', function () { createPracticeWithBidder(state.practiceProfile, again); });
        sideCol.append(again);
      }
      const stageSize = Array.isArray(state.room.offers) ? state.room.offers.length : 0;
      if (role !== 'buyer' && stageSize < 2) sideCol.append(renderPracticeNote());
    }
    columns.append(mainCol, sideCol);
    page.append(columns);
    app.append(page);
  }

  function renderRoomHeader() {
    const room = state.room;
    const head = el('section', 'room-head');
    const content = el('div', 'room-heading-wrap');
    content.append(el('p', 'eyebrow', room.practice ? 'FICTIONAL PRACTICE ROOM' : 'PRIVATE NEGOTIATION'));
    const heading = el('h1', 'room-title', room.title || 'Untitled room');
    content.append(heading);
    const meta = el('div', 'room-meta');
    meta.append(el('span', 'room-meta-chip', roleLabel(room)));
    if (room.practice) meta.append(el('span', 'room-meta-chip practice', 'PRACTICE · SIMULATED TERMS'));
    if (isNumericValue(room.viewers)) meta.append(el('span', 'room-meta-chip', Number(room.viewers) + ' ACTIVE TABS'));
    if (isNumericValue(room.todaySavings)) meta.append(el('span', 'room-meta-chip', fmtMoney(room.todaySavings) + ' SAVED TODAY'));
    content.append(meta);
    const live = el('div', 'room-live' + (state.error ? ' reconnecting' : ''));
    live.append(el('span', 'status-pip'), el('span', '', room.phase === 'accepted' ? 'AGREED' : (state.error ? 'RECONNECTING' : 'LIVE')));
    head.append(content, live);
    return head;
  }

  function roleLabel(room) {
    const role = roleOf(room);
    if (role === 'buyer') return 'BUYER KEY ACTIVE';
    if (role === 'seller') return 'BIDDER KEY ACTIVE';
    return 'VIEWING · JOIN TO BID';
  }

  function renderMarket() {
    const room = state.room;
    const panel = el('section', 'market-panel panel');
    const head = el('div', 'section-head');
    const group = el('div');
    group.append(el('p', 'section-label', 'THE FLOOR'), el('h2', '', room.phase === 'accepted' ? 'Agreed rate' : 'Offers on the table'));
    const offers = Array.isArray(room.offers) ? room.offers : [];
    head.append(group, el('span', 'offer-count', offers.length + (offers.length === 1 ? ' OFFER' : ' OFFERS')));
    panel.append(head);
    if (!offers.length) {
      const empty = el('div', 'empty-market');
      empty.append(el('span', 'empty-spark', '↔'), el('strong', '', 'A clear floor.'), el('p', '', room.phase === 'open' ? 'The first bidder sets the pace. Share the room link or add an opening rate.' : 'The room is waiting for its next move.'));
      panel.append(empty);
      return panel;
    }
    const list = el('div', 'offer-list');
    offers.forEach(function (offer) {
      const row = el('article', 'offer-row');
      const nameGroup = el('div');
      nameGroup.append(el('div', 'offer-name', offer.name || 'A bidder'), el('span', 'offer-kind', offer.name && offer.name === room.buyerName ? 'BUYER COUNTER' : 'OPENING ASK'));
      if (typeof offer.skills === 'string' && offer.skills.trim()) nameGroup.append(el('span', 'offer-skills', offer.skills.trim()));
      row.append(nameGroup, el('div', 'offer-amount', fmtMoney(offer.amount)));
      if (offer.isDemo) row.append(el('span', 'offer-demo', 'PRACTICE'));
      else row.append(el('span', 'offer-demo', 'RATE'));
      list.append(row);
    });
    panel.append(list);
    return panel;
  }

  function renderJoinBox() {
    const box = el('section', 'bidder-box panel');
    box.append(el('p', 'panel-kicker', 'TAKE A PLACE ON THE FLOOR'), el('h2', 'panel-title', 'Join as a bidder'));
    const form = el('form', 'compact-form');
    const name = inputField('text', 'Your name or shop', 'name', { required: true, autocomplete: 'name' });
    const floor = moneyField('YOUR FLOOR', 'Minimum rate', 'floor');
    const ask = moneyField('OPENING ASK', 'Your first rate', 'ask');
    const skills = inputField('text', 'e.g. Brand design, menus, packaging', 'skills', { autocomplete: 'off' });
    skills.maxLength = 140;
    form.append(labelForInput('BIDDER NAME', name), floor.wrapper, ask.wrapper, labelForInput('PUBLIC SKILLS SUMMARY (OPTIONAL)', skills, 'wide'));
    const actions = el('div', 'form-actions');
    const submit = button('Join and post your rate', 'primary-button', null, false);
    submit.type = 'submit';
    submit.append(el('span', 'button-arrow', '↗'));
    actions.append(submit);
    const practice = button('Practice first with this profile →', 'practice-action', function () {
      if (positiveInteger(floor.input.value) > positiveInteger(ask.input.value)) return showToast('Your floor cannot be higher than your opening ask.');
      createPracticeWithBidder({ name: name.value.trim(), floor: positiveInteger(floor.input.value), ask: positiveInteger(ask.input.value), skills: skills.value.trim() }, practice);
    }, true);
    practice.dataset.practice = 'true';
    actions.append(practice);
    form.append(actions, el('p', 'form-hint', 'Your floor stays private. Your ask and public skills are visible in the room; skills may also be used by AI.'));
    [name, floor.input, ask.input].forEach(function (input) {
      input.addEventListener('input', function () { practice.disabled = !(name.value.trim() && positiveInteger(floor.input.value) && positiveInteger(ask.input.value) && positiveInteger(floor.input.value) <= positiveInteger(ask.input.value)); });
    });
    form.addEventListener('submit', async function (event) {
      event.preventDefault();
      if (state.busy) return;
      if (!name.value.trim() || !positiveInteger(floor.input.value) || !positiveInteger(ask.input.value)) return;
      if (positiveInteger(floor.input.value) > positiveInteger(ask.input.value)) return showToast('Your floor cannot be higher than your opening ask.');
      state.busy = true;
      toggleButton(submit, true, 'Joining the room…');
      try {
        const payload = await request('POST', { action: 'join', id: state.roomId, name: name.value.trim(), floor: positiveInteger(floor.input.value), ask: positiveInteger(ask.input.value), skills: skills.value.trim() });
        useActionResult(payload);
        showToast('Your opening rate is on the floor.');
      } catch (error) {
        state.error = error.message || 'Could not join the room.';
        renderRoom();
      } finally { state.busy = false; }
    });
    box.append(form);
    return box;
  }

  function renderCounterBox() {
    const box = el('section', 'counter-box panel');
    const auto = currentPracticeAuto();
    if (auto && auto.status === 'pending') {
      box.append(el('p', 'panel-kicker', 'FICTIONAL AI ROUND'), el('h2', 'panel-title', 'Agents are negotiating'),
        el('p', 'microcopy auto-practice-copy', 'The public target is ' + fmtMoney(auto.target) + '. Your private maximum stays with the server. If AI cannot finish, a manual counter will appear here.'));
      return box;
    }
    const canUseAI = state.room.canNegotiate === true;
    box.append(el('p', 'panel-kicker', 'YOUR MOVE AS BUYER'), el('h2', 'panel-title', canUseAI ? 'Let the agents negotiate' : 'Send a manual counter'));
    const copy = canUseAI ? 'Set the most you’d authorize for this round. Agents use that figure and public asks. Your private budget and bidder minimums stay with the server.' : 'Enter the rate you would meet. Bidders can decide whether it works.';
    box.append(el('p', 'microcopy', copy));
    if (auto && auto.status === 'failed') box.append(el('p', 'practice-fallback-note', 'The AI round could not finish. This room is still available for a manual counter.'));
    const form = el('form', 'form-grid');
    const amount = moneyField(canUseAI ? 'ROUND TARGET' : 'YOUR COUNTER RATE', 'Enter a rate', 'amount');
    if (auto) amount.input.value = String(auto.target);
    else if (state.room.practice && canUseAI) amount.input.value = '850';
    form.append(amount.wrapper);
    const submit = button(canUseAI ? 'Run AI negotiation' : 'Send counter', 'primary-button');
    submit.type = 'submit';
    submit.append(el('span', 'button-arrow', '↗'));
    form.append(submit);
    const run = function (action, trigger) {
      if (state.busy || !form.reportValidity()) return;
      const isAI = action === 'negotiate';
      submitAction({ action, id: state.roomId, token: state.token || readToken(state.roomId), amount: positiveInteger(amount.input.value) },
        trigger, isAI ? 'Agents negotiating…' : 'Sending counter…', isAI ? 'AI round complete. See the ledger.' : 'Counter sent to the room.');
    };
    form.addEventListener('submit', async function (event) {
      event.preventDefault();
      run(canUseAI ? 'negotiate' : 'counter', submit);
    });
    if (canUseAI) {
      const manual = button('Send this rate manually', 'outline-button', function () { run('counter', manual); });
      form.append(manual);
    }
    box.append(form);
    return box;
  }

  function renderRoleNote() {
    const note = el('section', 'role-note panel');
    const auto = currentPracticeAuto();
    if (auto && auto.status === 'failed' && roleOf(state.room) === 'buyer') {
      note.append(el('h2', 'note-title', 'AI result needs a status check.'), el('p', '', auto.message || 'The AI round could not finish. Check whether the room is still open; a manual counter will appear when available.'), button('Check room status', 'outline-button', function () { refreshRoom(false); }));
    } else if (state.room.negotiating) {
      note.append(el('h2', 'note-title', 'Agents are negotiating.'), el('p', '', 'Their opening offer and final quotes will appear in the ledger.'));
    } else if (state.room.phase === 'offered' && !state.room.winner) {
      note.append(el('h2', 'note-title', 'No agreement this round.'), el('p', '', 'Open a new room to try different terms.'));
    } else if (roleOf(state.room) === 'seller') {
      note.append(el('h2', 'note-title', 'You are in the room.'), el('p', '', 'Your rate is visible to the buyer. Watch for a counter, then confirm the agreement if it works for you.'), el('span', 'note-tag', 'BIDDER VIEW'));
      if (typeof state.room.bidderResult === 'string' && state.room.bidderResult.trim()) {
        note.append(el('p', 'bidder-result', state.room.bidderResult.trim()));
      }
    } else if (roleOf(state.room) === 'buyer') {
      note.append(el('h2', 'note-title', 'Waiting for an opening rate.'), el('p', '', 'A bidder needs to post a rate before you can send a counter.'), el('span', 'note-tag', 'BUYER VIEW'));
    } else {
      note.append(el('h2', 'note-title', 'Room is in motion.'), el('p', '', 'You are viewing this room. Ask the buyer for an invite if you want to take part in the negotiation.'), el('span', 'note-tag', 'SPECTATOR VIEW'));
    }
    return note;
  }

  function renderAcceptBox() {
    const box = el('section', 'accept-panel panel');
    box.append(el('p', 'panel-kicker', 'AGREEMENT READY'), el('h2', 'panel-title', 'Confirm the current rate'));
    if (state.room.winner && isNumericValue(state.room.winner.amount)) {
      const counter = el('div', 'counter-current');
      counter.append(el('span', 'tiny-label', 'FINAL OFFER'), el('strong', '', fmtMoney(state.room.winner.amount)));
      box.append(counter);
    }
    box.append(el('p', '', 'If this is the number you both want, confirm it to close the room.'));
    const submit = button('Confirm this agreement', 'primary-button', async function () {
      if (state.busy) return;
      await submitAction({ action: 'accept', id: state.roomId, token: state.token || readToken(state.roomId) }, submit, 'Confirming…', 'Agreement confirmed.');
    });
    submit.append(el('span', 'button-arrow', '✓'));
    box.append(submit);
    return box;
  }

  function renderAccepted() {
    const room = state.room;
    const winner = room.winner || {};
    const panel = el('section', 'accepted-panel panel');
    panel.append(el('p', 'panel-kicker', 'AGREEMENT CONFIRMED'), el('h2', '', 'That’s a deal.'), el('div', 'accepted-rate', fmtMoney(winner.amount)));
    panel.append(el('div', 'accepted-name', winner.name ? 'WITH ' + winner.name.toUpperCase() : 'THE RATE IS LOCKED IN'));
    if (room.role === 'seller' && room.bidderResult) panel.append(el('p', 'bidder-result', room.bidderResult));
    if (!room.practice && isNumericValue(room.savings)) panel.append(el('div', 'saving-chip', fmtMoney(room.savings) + ' SAVINGS VS OPENING ASK'));
    const controls = el('div', 'replay-controls');
    if (state.replaying) {
      controls.append(button('Skip replay', 'outline-button', function () { finishReplay(); renderRoom(); }));
    } else {
      controls.append(button('Replay the room', 'outline-button', startReplay));
    }
    const practiceButton = button(state.practiceProfileRoomId === state.roomId ? 'Run the same bidder practice →' : 'Try a practice room →', 'practice-after', function () {
      if (state.practiceProfile && state.practiceProfileRoomId === state.roomId) createPracticeWithBidder(state.practiceProfile, practiceButton);
      else createPracticeSample(sampleJobs[0], practiceButton);
    });
    panel.append(controls, practiceButton);
    return panel;
  }

  function renderPracticeNote() {
    const note = el('section', 'role-note panel');
    note.append(el('h2', 'note-title', 'Room still warming up?'), el('p', '', 'Try a fictional practice room while the first rates come in. The sample is clearly marked and stays simulated.'), button('Open a practice room →', 'practice-after', function () {
      createPracticeSample(sampleJobs[0], note.lastChild);
    }));
    return note;
  }

  function renderActivity() {
    const panel = el('section', 'activity-panel panel');
    const head = el('div', 'section-head');
    const group = el('div');
    group.append(el('p', 'section-label', 'ROOM NOTES'), el('h2', '', 'Conversation ledger'));
    head.append(group, el('span', 'offer-count', state.replaying ? 'REPLAYING' : (state.room.negotiationMode === 'ai' ? 'AI ROUND' : 'LIVE')));
    panel.append(head);
    if (state.room.phase === 'offered' && state.room.negotiationMode === 'ai') {
      panel.append(state.replaying
        ? button('Skip replay', 'outline-button', function () { finishReplay(); renderRoom(); })
        : button('Replay negotiation', 'outline-button', startReplay));
    }
    const events = Array.isArray(state.room.events) ? state.room.events : [];
    if (!events.length) {
      panel.append(el('div', 'activity-empty', 'The ledger will show each room move as it happens.'));
      return panel;
    }
    const list = el('ol', 'activity-list');
    events.forEach(function (event, index) {
      if (state.replaying && index > state.replayIndex) return;
      const item = el('li', 'activity-item' + (state.replaying && index === state.replayIndex ? ' active' : ''));
      const label = event.label || 'ROOM UPDATE';
      item.append(el('span', 'activity-time', label), el('p', 'activity-text', event.text || 'An update was recorded.'));
      list.append(item);
    });
    panel.append(list);
    return panel;
  }

  function renderErrorBanner() {
    const banner = el('div', 'error-banner');
    const text = el('div');
    text.append(el('strong', '', 'ROOM UPDATE PAUSED'), document.createTextNode(state.error));
    banner.append(text, button('Retry', '', function () { refreshRoom(false); }));
    return banner;
  }

  function roomShareUrl(roomId) {
    return window.location.origin + '/?room=' + encodeURIComponent(String(roomId || ''));
  }

  function roomShareQrDataUrl(link) {
    const qr = qrcode(0, 'M');
    qr.addData(link, 'Byte');
    qr.make();
    const svg = qr.createSvgTag({ cellSize: 5, scalable: true, alt: 'QR code for a Counteroffer room link' });
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  function openShareSheet(options) {
    const settings = options || {};
    const roomId = state.room && state.room.id || state.roomId;
    if (!settings.url && !roomId) return showToast('This room does not have a share link yet.');
    const link = settings.url || roomShareUrl(roomId);
    const dialog = el('dialog', 'share-dialog');
    const card = el('div', 'share-dialog-card');
    const heading = el('h2', 'share-title', settings.title || 'Invite someone to this room');
    heading.id = 'share-room-title';
    dialog.setAttribute('aria-labelledby', heading.id);
    const close = button('×', 'share-close', function () { dialog.close(); });
    close.setAttribute('aria-label', 'Close share sheet');
    const head = el('div', 'share-head');
    head.append(heading, close);
    card.append(head, el('p', 'share-copy', settings.description || 'Scan the code or send the room link. The share link includes the room ID only; it does not include a buyer or bidder key.'));

    const body = el('div', 'share-body');
    const qrCard = el('div', 'share-qr-card');
    try {
      const image = el('img', 'share-qr-image');
      image.src = roomShareQrDataUrl(link);
      image.alt = 'QR code for the public room link';
      qrCard.append(image, el('span', 'share-qr-caption', settings.caption || 'ROOM LINK · NO ROLE KEY'));
    } catch (_) {
      qrCard.append(el('div', 'share-qr-unavailable', 'QR unavailable'), el('span', 'share-qr-caption', 'Copy or share the link instead.'));
    }
    const actions = el('div', 'share-actions');
    const urlLabel = el('label', 'field share-url-field');
    urlLabel.append(el('span', 'field-label', 'ROOM LINK'));
    const urlInput = inputField('url', '', 'room-link');
    urlInput.value = link;
    urlInput.readOnly = true;
    urlInput.setAttribute('aria-label', 'Shareable room link without a role key');
    urlLabel.append(urlInput);
    actions.append(urlLabel);
    if (typeof navigator.share === 'function') {
      actions.append(button('Share from your phone', 'primary-button share-native', async function () {
        try {
          await navigator.share({ title: settings.shareTitle || state.room && state.room.title || 'Counteroffer', text: settings.shareText || 'Join this private Counteroffer room.', url: link });
          if (dialog.open) dialog.close();
        } catch (error) {
          if (!error || error.name !== 'AbortError') showToast('Sharing could not open. Copy the room link instead.');
        }
      }));
    }
    actions.append(button(settings.copyLabel || 'Copy room link', 'outline-button share-copy-button', function () { copyRoomLink(link); }));
    body.append(qrCard, actions);
    card.append(body);
    dialog.append(card);
    dialog.addEventListener('click', function (event) { if (event.target === dialog) dialog.close(); });
    dialog.addEventListener('close', function () { dialog.remove(); }, { once: true });
    document.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    close.focus();
  }

  async function copyRoomLink(link) {
    const text = link || roomShareUrl(state.room && state.room.id || state.roomId);
    let copied = false;
    try {
      if (!navigator.clipboard || !window.isSecureContext) throw new Error('clipboard_unavailable');
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch (_) {
      const fallback = document.createElement('textarea');
      fallback.value = text;
      fallback.setAttribute('readonly', '');
      fallback.style.position = 'fixed';
      fallback.style.opacity = '0';
      document.body.append(fallback);
      fallback.select();
      copied = document.execCommand('copy');
      fallback.remove();
    }
    if (!copied) return showToast('Copy was blocked. Select the room link above.');
    showToast('Room link copied.');
  }

  async function submitAction(payload, submit, busyLabel, successMessage) {
    state.busy = true;
    toggleButton(submit, true, busyLabel);
    try {
      const result = await request('POST', payload);
      if (state.roomId !== payload.id) return;
      useActionResult(result);
      showToast(successMessage);
    } catch (error) {
      if (state.roomId !== payload.id) return;
      state.error = error.message || 'That room move did not go through.';
      showToast(state.error);
      renderRoom();
    } finally { state.busy = false; }
  }

  function toggleButton(node, disabled, label) {
    node.disabled = disabled;
    if (label) node.textContent = label;
  }

  function useActionResult(payload) {
    if (payload.token) storeAuth(state.roomId, payload.token, payload.room && payload.room.role);
    if (payload.room) {
      state.room = payload.room;
      state.error = '';
      state.loading = false;
      renderRoom();
    } else {
      refreshRoom(false);
    }
  }

  function positiveInteger(value) {
    const number = Number(value);
    return Number.isInteger(number) && number > 0 ? number : 0;
  }

  function startReplay() {
    const events = Array.isArray(state.room.events) ? state.room.events : [];
    if (!events.length) return showToast('There are no room notes to replay yet.');
    window.clearTimeout(state.replayTimer);
    state.replaying = true;
    state.replayIndex = 0;
    renderRoom();
    advanceReplay();
  }

  function advanceReplay() {
    if (!state.replaying) return;
    const events = Array.isArray(state.room.events) ? state.room.events : [];
    if (state.replayIndex >= events.length - 1) {
      state.replayTimer = window.setTimeout(finishReplay, 1600);
      return;
    }
    state.replayTimer = window.setTimeout(function () {
      state.replayIndex += 1;
      renderRoom();
      advanceReplay();
    }, 1100);
  }

  function finishReplay() {
    window.clearTimeout(state.replayTimer);
    state.replaying = false;
    state.replayIndex = -1;
    renderRoom();
  }

  function isNumericValue(value) {
    return value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
  }

  function renderRoomSafely() {
    const active = document.activeElement;
    if (app.contains(active) && active && /^(INPUT|TEXTAREA)$/.test(active.tagName)) {
      state.needsRender = true;
      return;
    }
    state.needsRender = false;
    renderRoom();
  }

  function render() {
    if (state.stageMode) renderStage();
    else if (!state.roomId) renderHome();
    else if (state.loading && !state.room) renderLoading();
    else renderRoom();
  }

  window.addEventListener('popstate', function () {
    const params = new URLSearchParams(window.location.search);
    const nextId = params.get('room') || '';
    const nextStage = params.get('stage') === '1' && !nextId;
    if (nextStage) {
      if (!state.stageMode) enterStage(true);
      return;
    }
    const wasStage = state.stageMode;
    if (wasStage) {
      window.clearTimeout(state.stageTimer);
      state.stageMode = false;
      state.stageLoading = false;
      state.stagePlaying = false;
      state.stageFinished = false;
    }
    if (nextId === state.roomId && !wasStage) return;
    window.clearInterval(state.pollTimer);
    window.clearTimeout(state.replayTimer);
    state.replaying = false;
    state.roomId = nextId;
    state.room = null;
    state.roomSnapshot = '';
    state.token = readToken(nextId);
    state.error = '';
    if (nextId) {
      state.loading = true;
      refreshRoom(false);
      state.pollTimer = window.setInterval(function () { refreshRoom(true); }, POLL_MS);
    } else {
      state.loading = false;
      renderHome();
    }
  });

  document.addEventListener('focusout', function () {
    window.setTimeout(function () {
      if (state.needsRender && state.room) renderRoomSafely();
    }, 0);
  });

  if (state.stageMode) {
    enterStage(true);
  } else if (state.roomId) {
    state.token = readToken(state.roomId);
    state.loading = true;
    renderLoading();
    refreshRoom(false);
    state.pollTimer = window.setInterval(function () { refreshRoom(true); }, POLL_MS);
  } else {
    renderHome();
  }
}());
