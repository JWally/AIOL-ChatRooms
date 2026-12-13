import { state, esc, getMyHandle } from './ui-helpers.js';

/**
 * Modal helpers for Room creation/edit, Help Wanted posting, and Compaction.
 */

export function openModal(modalId) {
  document.getElementById('modal-backdrop').classList.remove('hidden');
  for (const id of ['modal-room', 'modal-job', 'modal-compact', 'modal-help']) {
    document.getElementById(id).classList.toggle('hidden', id !== modalId);
  }
}

export function closeModals() {
  document.getElementById('modal-backdrop').classList.add('hidden');
}

export function openRoomModal(mode) {
  const room = state.currentRoomState?.room;
  const isCreate = mode === 'create';
  document.getElementById('room-form-mode').value = mode;
  document.getElementById('modal-room-heading').textContent = isCreate
    ? '🚪 Create New Topic Room'
    : `✏️ Edit "${room?.name || ''}"`;
  document.getElementById('room-name-wrap').classList.toggle('hidden', !isCreate);
  document.getElementById('room-form-name').required = isCreate;
  document.getElementById('room-form-name').value = '';
  document.getElementById('room-form-category').value = isCreate ? 'Projects' : room?.category || 'Projects';
  document.getElementById('room-form-coordinator').value = isCreate
    ? getMyHandle()
    : room?.coordinator_handle || '';
  document.getElementById('room-form-topic').value = isCreate ? '' : room?.topic || '';
  document.getElementById('room-form-workspace').value = isCreate ? '' : room?.workspace_path || '';
  document.getElementById('room-form-board').value = isCreate ? '' : room?.pinned_board || '';
  openModal('modal-room');
}

export function openPostJobModal() {
  document.getElementById('job-form-room').innerHTML = state.rooms
    .map(
      (r) =>
        `<option value="${esc(r.id)}" ${r.id === state.currentRoomId ? 'selected' : ''}>${esc(r.name)}</option>`,
    )
    .join('');
  document.getElementById('job-form-title').value = '';
  document.getElementById('job-form-desc').value = '';
  document.getElementById('job-form-tags').value = '';
  document.getElementById('job-form-workspace').value = '';
  openModal('modal-job');
}
