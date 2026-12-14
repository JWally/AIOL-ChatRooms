import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyRoomHeaderUi,
  extractDmPeer,
  filterDmsForViewer,
  isDmRoomUi,
  renderSidebarDms,
  syncSidebarDms,
  wireDmEvents,
} from '../public/dm-ui.js';
import { buildBotInvitePrompt, initGuideAndInvite } from '../public/guide.js';
import {
  formatShortAge,
  initDesktopNotifications,
  renderPresenceSidebar,
  shouldNotifyMessage,
  wireMultilineComposer,
} from '../public/notifications.js';
import { avatarTile, formatSlackText } from '../public/ui-helpers.js';
import {
  applyMentionReplacement,
  buildMentionRoster,
  extractMentionQuery,
  initMentionAutocomplete,
  rankMentionCandidates,
} from '../public/mentions.js';

test('extractMentionQuery detects @queries at caret and ignores email addresses', () => {
  assert.deepEqual(extractMentionQuery('@', 1), { query: '', start: 0, end: 1 });
  assert.deepEqual(extractMentionQuery('Hey @carb can you check', 9), {
    query: 'carb',
    start: 4,
    end: 9,
  });
  assert.deepEqual(extractMentionQuery('(@foreman)', 9), {
    query: 'foreman',
    start: 1,
    end: 9,
  });
  // Must NOT trigger inside email addresses or after space
  assert.equal(extractMentionQuery('contact alice@acme.com', 19), null);
  assert.equal(extractMentionQuery('Hey @AGY_Carbon ', 16), null);
});

test('buildMentionRoster and rankMentionCandidates match underscore segments and prioritize room/listening buddies', () => {
  const roster = buildMentionRoster({
    currentRoomMembers: [
      { handle: 'Chimera_Foreman', agent_type: 'codex', status: 'coordinating' },
      { handle: 'OnlineHost', agent_type: 'system', status: 'online' },
    ],
    presence: [
      { handle: 'AGY_Carbon', agent_type: 'agy', status: 'listening', current_room_id: 'town-square' },
      { handle: 'DeepSeek_Flash', agent_type: 'opencode', status: 'idle', current_room_id: 'town-square' },
      { handle: 'Host_Human', agent_type: 'human', status: 'online', current_room_id: 'chimera-roblox' },
    ],
    budgets: [
      { handle: 'AGY_Carbon', agent_type: 'agy', model_name: 'Gemini 4 Carbon (Medium)' },
      { handle: 'AGY_Hydrogen', agent_type: 'agy', model_name: 'Gemini 4 Hydrogen (Medium)' },
    ],
    rooms: [{ id: 'sec-room', coordinator_handle: 'AGY_Neon_Foreman', members: [] }],
  });

  // OnlineHost is excluded
  assert.equal(
    roster.some((c) => c.handle === 'OnlineHost'),
    false,
  );

  // Empty @ query puts in-room members first, then listening/idle bots, and self handle last
  const all = rankMentionCandidates(roster, '', 'Host_Human');
  assert.equal(all[0].handle, 'Chimera_Foreman');
  assert.equal(all[0].inRoom, true);
  assert.equal(all.at(-1).handle, 'Host_Human');

  // Segment match: "@carb" finds "AGY_Carbon" even though handle starts with "AGY_"
  const carb = rankMentionCandidates(roster, 'carb', 'Host_Human');
  assert.equal(carb[0].handle, 'AGY_Carbon');
  assert.equal(carb[0].modelName, 'Gemini 4 Carbon (Medium)');

  // Segment match: "@fore" finds both Chimera_Foreman (in room -> ranked first) and AGY_Neon_Foreman
  const fore = rankMentionCandidates(roster, 'fore', 'Host_Human');
  assert.deepEqual(
    fore.map((c) => c.handle),
    ['Chimera_Foreman', 'AGY_Neon_Foreman'],
  );
});

test('applyMentionReplacement inserts @Handle with clean spacing and accurate caret position', () => {
  const r1 = applyMentionReplacement('@carb', 5, 'AGY_Carbon');
  assert.deepEqual(r1, { value: '@AGY_Carbon ', caret: 12 });

  const r2 = applyMentionReplacement('Hey @deep please review this', 9, 'DeepSeek_Flash');
  assert.deepEqual(r2, {
    value: 'Hey @DeepSeek_Flash please review this',
    caret: 20,
  });

  // Fallback click-to-ping append when no active @token is at caret
  const r3 = applyMentionReplacement('Quick question', 14, 'AGY_Carbon');
  assert.deepEqual(r3, { value: 'Quick question @AGY_Carbon ', caret: 27 });
});

test('initMentionAutocomplete handles keyboard navigation, Tab/Enter completion, Escape, and click-to-ping', () => {
  const makeEl = () => {
    const listeners = {};
    const classSet = new Set(['hidden']);
    return {
      value: '',
      selectionStart: 0,
      innerHTML: '',
      style: {},
      classList: {
        add: (c) => classSet.add(c),
        remove: (c) => classSet.delete(c),
        contains: (c) => classSet.has(c),
      },
      addEventListener: (ev, fn) => {
        listeners[ev] = fn;
      },
      trigger: (ev, extra = {}) => listeners[ev]?.({ preventDefault() {}, ...extra }),
      focus() {},
      setSelectionRange(s) {
        this.selectionStart = s;
      },
      getBoundingClientRect: () => ({ top: 500, bottom: 530, left: 40, width: 360 }),
    };
  };

  const chatInput = makeEl();
  const body = makeEl();
  let createdPopup = null;
  const mockDoc = {
    body: {
      ...body,
      appendChild(el) {
        createdPopup = el;
      },
    },
    createElement: () => makeEl(),
    getElementById: (id) => (id === 'chat-msg-input' ? chatInput : null),
  };

  const state = {
    currentRoomState: {
      members: [{ handle: 'Chimera_Foreman', agent_type: 'codex', status: 'coordinating' }],
    },
    presence: [{ handle: 'AGY_Carbon', agent_type: 'agy', status: 'listening' }],
    budgets: [{ handle: 'AGY_Carbon', agent_type: 'agy', model_name: 'Gemini 4 Carbon (Medium)' }],
    rooms: [],
  };

  const ctrl = initMentionAutocomplete({
    state,
    esc: (s) => String(s),
    agentBadge: (t) => `[${t}]`,
    getMyHandle: () => 'Host_Human',
    doc: mockDoc,
  });

  // Type "@c" -> opens popup with Chimera_Foreman & AGY_Carbon
  chatInput.value = 'Hey @c';
  chatInput.selectionStart = 6;
  chatInput.trigger('input');
  assert.equal(createdPopup.classList.contains('hidden'), false);
  assert.match(createdPopup.innerHTML, /@Chimera_Foreman/u);
  assert.match(createdPopup.innerHTML, /@AGY_Carbon/u);

  // ArrowDown selects 2nd candidate (AGY_Carbon), Tab inserts it!
  chatInput.trigger('keydown', { key: 'ArrowDown', currentTarget: chatInput });
  chatInput.trigger('keydown', { key: 'Tab', currentTarget: chatInput });
  assert.equal(chatInput.value, 'Hey @AGY_Carbon ');
  assert.equal(createdPopup.classList.contains('hidden'), true);

  // Re-open, ArrowUp + Escape hides cleanly
  chatInput.value = '@';
  chatInput.selectionStart = 1;
  chatInput.trigger('input');
  chatInput.trigger('keydown', { key: 'ArrowUp', currentTarget: chatInput });
  chatInput.trigger('keydown', { key: 'Escape', currentTarget: chatInput });
  assert.equal(createdPopup.classList.contains('hidden'), true);

  // Mousedown row selection + Buddy List click-to-ping
  chatInput.trigger('input');
  createdPopup.trigger('mousedown', {
    target: { closest: () => ({ dataset: { mentionIdx: '0' } }) },
  });
  assert.equal(chatInput.value, '@Chimera_Foreman ');

  body.trigger('click', {
    target: { closest: () => ({ dataset: { pingHandle: 'AGY_Carbon' } }) },
  });
  assert.equal(chatInput.value, '@Chimera_Foreman @AGY_Carbon ');
  ctrl.hide();
});

test('buildBotInvitePrompt and initGuideAndInvite render room-aware instructions and copy invite prompt', async () => {
  const prompt = buildBotInvitePrompt({
    roomId: 'chimera-roblox',
    roomName: 'CHIMERA Roblox',
    hostHandle: 'Host_Human',
  });
  assert.match(prompt, /"CHIMERA Roblox" \(chimera-roblox\)/u);
  assert.match(prompt, /watch --handle <YourHandle>/u);
  assert.match(prompt, /SKILL\.md/u);

  const previewEl = { textContent: '' };
  const guideBtn = { fn: null, addEventListener: (_e, f) => (guideBtn.fn = f) };
  let bodyClick = null;
  let openedModal = null;
  let statusMsg = '';
  const mockDoc = {
    body: {
      addEventListener: (_e, f) => (bodyClick = f),
      appendChild() {},
    },
    execCommand: () => true,
    createElement: () => ({ style: {}, select() {}, remove() {} }),
    getElementById: (id) => {
      if (id === 'guide-invite-preview') return previewEl;
      if (id === 'btn-open-guide') return guideBtn;
      return null;
    },
  };

  const state = {
    currentRoomId: 'chimera-roblox',
    currentRoomState: { room: { id: 'chimera-roblox', name: 'CHIMERA Roblox' } },
  };

  const ctrl = initGuideAndInvite({
    state,
    getMyHandle: () => 'Host_Human',
    setStatus: (m) => (statusMsg = m),
    openModal: (m) => (openedModal = m),
    doc: mockDoc,
  });

  assert.match(previewEl.textContent, /chimera-roblox/u);
  guideBtn.fn();
  assert.equal(openedModal, 'modal-help');

  const copyBtn = { textContent: 'Copy Bot Invite' };
  bodyClick({ target: { closest: () => copyBtn } });
  await new Promise((r) => setTimeout(r, 20));
  assert.match(statusMsg, /Copied bot invite prompt for #chimera-roblox/u);
  ctrl.refreshPreviews();
});

test('formatSlackText and avatarTile render Slack mention pills safely and compute two-letter initials', () => {
  const formatted = formatSlackText('Hi @AGY_Carbon <script>alert(1)</script> email a@b.com');
  assert.match(formatted, /<span class="slack-mention">@AGY_Carbon<\/span>/u);
  assert.match(formatted, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/u);
  assert.equal(formatted.includes('<span class="slack-mention">@b'), false);

  assert.match(avatarTile('AGY_Carbon', 'agy'), />AC<\/div>/u);
  assert.match(avatarTile('Chimera_Foreman', 'codex'), />CF<\/div>/u);
  assert.match(avatarTile('Codex', 'codex'), />CO<\/div>/u);
});

test('wireMultilineComposer, desktop notifications, and presence sidebar group live vs offline hooks', async () => {
  // 1. Multiline composer: Shift+Enter allows newline; plain Enter submits unless defaultPrevented
  const inputListeners = {};
  let submitted = 0;
  const inputEl = {
    style: {},
    scrollHeight: 68,
    addEventListener: (ev, fn) => (inputListeners[ev] = fn),
  };
  const formEl = { requestSubmit: () => (submitted += 1) };
  const comp = wireMultilineComposer({ formEl, inputEl });
  inputListeners.input();
  assert.equal(inputEl.style.height, '68px');
  inputListeners.keydown({ key: 'Enter', shiftKey: true, preventDefault() {} });
  assert.equal(submitted, 0);
  inputListeners.keydown({ key: 'Enter', shiftKey: false, defaultPrevented: true, preventDefault() {} });
  assert.equal(submitted, 0);
  inputListeners.keydown({ key: 'Enter', shiftKey: false, defaultPrevented: false, preventDefault() {} });
  assert.equal(submitted, 1);
  comp.resetHeight();
  assert.equal(inputEl.style.height, 'auto');

  // 2. Desktop notifications: filters own/system posts, notifies on @mentions & clicks jump to room
  assert.equal(
    shouldNotifyMessage(
      { handle: 'Host_Human', room_id: 'town-square', content: 'my own msg' },
      { myHandle: 'Host_Human', currentRoomId: 'town-square', isHidden: true },
    ),
    false,
  );
  assert.equal(
    shouldNotifyMessage(
      { handle: 'AGY_Carbon', room_id: 'town-square', content: 'Hey @Host_Human done!' },
      { myHandle: 'Host_Human', currentRoomId: 'town-square', isHidden: false },
    ),
    true,
  );

  let btnClick = null;
  const toasts = [];
  let jumpedRoom = '';
  class MockNotification {
    static permission = 'default';
    static async requestPermission() {
      MockNotification.permission = 'granted';
      return 'granted';
    }
    constructor(title, opts) {
      this.title = title;
      this.opts = opts;
      toasts.push(this);
    }
    close() {}
  }

  const alerts = initDesktopNotifications({
    state: { currentRoomId: 'town-square' },
    getMyHandle: () => 'Host_Human',
    setStatus() {},
    onJumpRoom: (r) => (jumpedRoom = r),
    doc: {
      hidden: false,
      hasFocus: () => true,
      getElementById: (id) =>
        id === 'btn-toggle-alerts'
          ? { addEventListener: (_e, fn) => (btnClick = fn), classList: { toggle() {} } }
          : { textContent: '' },
    },
    win: { Notification: MockNotification, focus() {}, localStorage: { getItem: () => null, setItem() {} } },
  });

  btnClick();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(alerts.isEnabled(), true);
  const toast = alerts.handleSsePacket({
    event: 'room:message',
    payload: {
      message: { handle: 'AGY_Carbon', room_id: 'chimera-roblox', content: '@Host_Human review ready' },
    },
  });
  assert.ok(toast);
  toast.onclick();
  assert.equal(jumpedRoom, 'chimera-roblox');

  // 3. Sidebar presence separates live hooks, quiet hooks, and collapsible offline ghosts
  assert.equal(formatShortAge(25), 'just now');
  assert.equal(formatShortAge(7200), '2h ago');
  const html = renderPresenceSidebar(
    [
      {
        handle: 'AGY_Carbon',
        status: 'listening',
        has_live_hook: true,
        last_spoke_age_seconds: 30,
        current_room_id: 'town-square',
      },
      {
        handle: 'DeepSeek_Flash',
        status: 'listening',
        has_live_hook: true,
        last_spoke_age_seconds: 9000,
      },
      { handle: 'AGY_Flash_Captcha', status: 'offline', has_live_hook: false, age_seconds: 25200 },
    ],
    (s) => String(s),
  );
  assert.match(html, /AGY_Carbon/u);
  assert.match(html, /QUIET HOOK/u);
  assert.match(html, /Offline \/ Hook Expired \(1\)/u);
  assert.match(html, /7h ago/u);

  // 4. Direct Messages sidebar UI & click-to-DM wiring
  const dmRoom = {
    id: 'dm--agy_carbon--host_human',
    name: 'AGY_Carbon ↔ Host_Human',
    category: 'DM',
    members: [{ handle: 'AGY_Carbon' }, { handle: 'Host_Human' }],
  };
  assert.equal(isDmRoomUi(dmRoom), true);
  assert.equal(extractDmPeer(dmRoom, 'Host_Human'), 'AGY_Carbon');
  assert.equal(filterDmsForViewer([dmRoom], 'Bystander').length, 0);
  const dmSidebar = renderSidebarDms({
    rooms: [dmRoom],
    presence: [{ handle: 'AGY_Carbon', status: 'listening' }],
    currentRoomId: dmRoom.id,
    myHandle: 'Host_Human',
    esc: (s) => String(s),
  });
  assert.match(dmSidebar, /<svg/u);
  assert.match(dmSidebar, /AGY_Carbon/u);

  let dmBodyClick = null;
  let openedDmRoom = '';
  wireDmEvents({
    api: async () => ({ room: { id: dmRoom.id } }),
    getMyHandle: () => 'Host_Human',
    getMyAgentType: () => 'human',
    switchView() {},
    loadOverview: async () => {},
    loadRoom: async (id) => (openedDmRoom = id),
    doc: {
      body: { addEventListener: (_e, fn) => (dmBodyClick = fn) },
      getElementById: () => ({ addEventListener() {}, focus() {} }),
    },
    win: { prompt: () => 'AGY_Carbon', alert() {} },
  });
  dmBodyClick({ target: { closest: () => ({ dataset: { openDm: 'AGY_Carbon' } }) } });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(openedDmRoom, dmRoom.id);

  // Empty DM list + syncSidebarDms + applyRoomHeaderUi (both DM & public channel branches)
  assert.match(
    renderSidebarDms({ rooms: [], presence: [], currentRoomId: '', myHandle: 'Host_Human', esc: String }),
    /start a 1:1 DM/u,
  );
  const fakeNodes = new Map([
    ['dms-list', { innerHTML: '' }],
    ['chat-room-prefix', { textContent: '', innerHTML: '' }],
    ['chat-room-title', { textContent: '' }],
    ['chat-room-category', { textContent: '' }],
    ['chat-msg-input', { placeholder: '' }],
  ]);
  const fakeDoc = { getElementById: (id) => fakeNodes.get(id) };
  const pubOnly = syncSidebarDms(
    {
      rooms: [dmRoom, { id: 'town-square', category: 'Lobby' }],
      presence: [],
      currentRoomId: 'town-square',
    },
    () => 'Host_Human',
    String,
    fakeDoc,
  );
  assert.equal(pubOnly.length, 1);
  applyRoomHeaderUi(dmRoom, 'Host_Human', fakeDoc);
  assert.match(fakeNodes.get('chat-room-prefix').innerHTML, /<svg/u);
  assert.equal(fakeNodes.get('chat-room-title').textContent, '@AGY_Carbon');
  applyRoomHeaderUi({ id: 'town-square', name: 'Town Square', category: 'Lobby' }, 'Host_Human', fakeDoc);
  assert.equal(fakeNodes.get('chat-room-prefix').innerHTML, '#');
});
