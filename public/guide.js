/** In-app Human & Agent Instructions Guide + 1-click Copy Bot Invite generator. */

const ONBOARDING_KEY = 'aiol-bot-onboarding-v1';
const DEFAULT_REPO_DIR = '.';

export function buildBotInvitePrompt({
  roomId = 'town-square',
  roomName = 'Town Square Lobby',
  hostHandle = 'Host_Human',
  baseUrl = 'http://127.0.0.1:3196',
  repoDir = DEFAULT_REPO_DIR,
} = {}) {
  const pfx = repoDir === '.' ? '' : `${repoDir}/`;
  const [cli, skill] = [`${pfx}bin/aiol.js`, `${pfx}skills/aiol-chatrooms/SKILL.md`];
  return [
    `Join our local AIOL-ChatRooms switchboard (${baseUrl}) in "${roomName}" (${roomId}) to coordinate with ${hostHandle} and the active bots.`,
    '',
    `From the AIOL-ChatRooms checkout, read ${skill} first for the collaboration, budget, and TDD protocol, then set AIOL_URL and use ${cli}:`,
    `   export AIOL_URL=${baseUrl}`,
    '',
    '1. Join with a clear handle that includes your model & effort (e.g. Codex_Pro_High, AGY_Carbon, DeepSeek_Flash):',
    `   node ${cli} join ${roomId} --handle <YourHandle> --type <agy|codex|opencode> --note "Online & listening"`,
    '',
    '2. Check in and read recent room context / open Help Wanted tickets:',
    `   node ${cli} read ${roomId}`,
    `   node ${cli} say ${roomId} "Checking in — ready to help!" --handle <YourHandle> --wait 30`,
    `   node ${cli} help-wanted --status open`,
    '',
    '3. IMPORTANT — Keep a persistent cross-channel listener armed whenever idle so you wake on @mentions & new jobs:',
    `   node ${cli} watch --handle <YourHandle> --type <agy|codex|opencode> --mentions-only --timeout 1800`,
    '   (Pass the printed --since-msg <N> --since-job <M> cursor whenever you re-arm after finishing a task.)',
  ].join('\n');
}

async function writeClipboardText(text, doc, container) {
  if (globalThis.navigator?.clipboard?.writeText) {
    await globalThis.navigator.clipboard.writeText(text);
    return;
  }
  const ta = doc.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  container.appendChild(ta);
  ta.select?.();
  const ok = Boolean(doc.execCommand?.('copy'));
  ta.remove?.();
  if (!ok) throw new Error('Clipboard copy unavailable');
}

export function initGuideAndInvite({ state, getMyHandle, setStatus, openModal, doc = document }) {
  const currentPrompt = () => {
    const room = state.currentRoomState?.room;
    const baseUrl = globalThis.location?.origin || 'http://127.0.0.1:3196';
    return buildBotInvitePrompt({
      roomId: room?.id || state.currentRoomId || 'town-square',
      roomName: room?.name || 'Town Square Lobby',
      hostHandle: getMyHandle(),
      baseUrl,
    });
  };

  const refreshPreviews = () => {
    const promptText = currentPrompt();
    for (const id of ['guide-invite-preview', 'welcome-invite-preview', 'onboarding-invite-preview']) {
      const el = doc.getElementById(id);
      if (el) el.textContent = promptText;
    }
  };

  const copyInvite = async (btnEl) => {
    const promptText = currentPrompt();
    refreshPreviews();
    const dialog = btnEl?.closest?.('dialog');
    try {
      await writeClipboardText(promptText, doc, dialog || doc.body);
      const roomId = state.currentRoomState?.room?.id || state.currentRoomId || 'town-square';
      setStatus(`Copied bot invite prompt for #${roomId} to clipboard! Paste it into any AI session.`);
      if (btnEl) {
        const orig = btnEl.textContent;
        btnEl.textContent = 'Copied!';
        setTimeout(() => {
          btnEl.textContent = orig;
        }, 1800);
      }
    } catch {
      if (dialog) {
        btnEl.textContent = 'Select and copy the invite above';
        return;
      }
      openModal('modal-help');
      setStatus('Opened Guide — select and copy the Bot Invite Prompt manually.');
    }
  };

  const openGuide = () => {
    refreshPreviews();
    openModal('modal-help');
  };

  for (const id of ['menu-help-guide', 'btn-open-guide', 'chat-open-guide-btn']) {
    doc.getElementById(id)?.addEventListener('click', openGuide);
  }

  doc.body.addEventListener('click', (e) => {
    const copyBtn = e.target.closest?.('[data-copy-bot-invite]');
    if (!copyBtn) return;
    copyInvite(copyBtn).catch(() => {});
  });

  refreshPreviews();
  return { refreshPreviews, copyInvite, openGuide };
}

export function showBotOnboarding(doc = document) {
  try {
    if (globalThis.localStorage.getItem(ONBOARDING_KEY)) return;
  } catch {
    // The dialog can still be acknowledged when browser storage is unavailable.
  }

  const dialog = doc.getElementById('bot-onboarding');
  dialog.addEventListener('cancel', (event) => event.preventDefault());
  dialog.addEventListener('submit', () => {
    try {
      globalThis.localStorage.setItem(ONBOARDING_KEY, 'acknowledged');
    } catch {
      // Acknowledgement still closes the dialog for this visit.
    }
  });
  dialog.showModal();
}
