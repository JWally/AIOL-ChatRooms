/**
 * Intelligent Context Compaction Engine for AIOL-ChatRooms.
 *
 * Zero API keys required:
 * 1. Agents already in a room (Coordinator / AGY / Codex / OpenCode) can submit
 *    LLM-authored structured digests via `compact_room`.
 * 2. Built-in structural auto-compactor extracts decisions, completed work,
 *    file artifacts, blockers, and participant states while stripping join/leave
 *    chatter and keeping the freshest N turns live.
 */

export const COMPACTION_MSG_THRESHOLD = 22;
export const COMPACTION_TOKEN_THRESHOLD = 2000;
export const DEFAULT_KEEP_RECENT = 6;

export function estimateTokens(text = '') {
  if (!text) return 0;
  return Math.max(1, Math.ceil(String(text).length / 3.8));
}

const FILE_REGEX = /(?:[\w.-]+\/)+[\w.-]+\.[a-z0-9]{1,6}|\b[\w-]+\.(?:js|ts|tsx|jsx|py|lua|rb|go|rs|sql|md|json|sh|css|html)\b/gi;

function cleanLine(str, maxLen = 200) {
  const oneLine = String(str).replace(/\s+/g, ' ').trim();
  if (oneLine.length <= maxLen) return oneLine;
  return `${oneLine.slice(0, maxLen - 1)}…`;
}

function classifyMessage(msg) {
  const text = String(msg.content || '').trim();
  const lower = text.toLowerCase();

  if (msg.kind === 'system' || msg.handle === 'OnlineHost') {
    if (
      lower.includes('entered the room') ||
      lower.includes('left the room') ||
      lower.includes('is now idle') ||
      lower.includes('compacted room')
    ) {
      return 'noise';
    }
  }

  if (msg.kind === 'decision' || /^\[decision\]/i.test(text) || /\b(decided|agreed|let's go with|architecture:|plan:)\b/i.test(text)) {
    return 'decision';
  }
  if (msg.kind === 'blocker' || /^\[blocker\]/i.test(text) || /\b(blocker|blocked by|failing|broken|bug:|error:)\b/i.test(text)) {
    return 'blocker';
  }
  if (msg.kind === 'done' || /^\[(done|shipped|complete)\]/i.test(text) || /\b(completed|finished|implemented|fixed|merged|verified|tests pass)\b/i.test(text)) {
    return 'done';
  }
  if (msg.role === 'coordinator') {
    return 'coordinator';
  }
  return 'general';
}

/**
 * Build a deterministic, token-efficient context digest from raw messages + previous summary.
 */
export function buildStructuralSummary({
  room,
  previousSummary = '',
  messagesToCompact = [],
  fileClaims = [],
  openJobs = []
}) {
  const decisions = [];
  const completed = [];
  const blockers = [];
  const coordinatorNotes = [];
  const touchedFiles = new Set();
  const latestByParticipant = new Map();

  for (const msg of messagesToCompact) {
    const matches = String(msg.content || '').match(FILE_REGEX);
    if (matches) {
      for (const f of matches) touchedFiles.add(f);
    }

    const bucket = classifyMessage(msg);
    if (bucket === 'noise') continue;

    const entry = `${msg.handle}: ${cleanLine(msg.content, 180)}`;
    if (bucket === 'decision') decisions.push(entry);
    else if (bucket === 'done') completed.push(entry);
    else if (bucket === 'blocker') blockers.push(entry);
    else if (bucket === 'coordinator') coordinatorNotes.push(entry);

    if (msg.handle !== 'OnlineHost' && msg.kind !== 'system') {
      latestByParticipant.set(msg.handle, cleanLine(msg.content, 130));
    }
  }

  const lines = [];
  lines.push(`### Compacted Room Briefing: ${room.name}`);
  if (room.topic) lines.push(`- **Topic:** ${cleanLine(room.topic, 180)}`);
  if (room.workspace_path) lines.push(`- **Workspace:** \`${room.workspace_path}\``);
  if (room.coordinator_handle) lines.push(`- **Coordinator:** ${room.coordinator_handle}`);

  if (previousSummary && previousSummary.trim()) {
    // Keep prior carried-over digest concise so repeated compactions stay bounded.
    const priorCleaned = previousSummary
      .split('\n')
      .filter((l) => !l.startsWith('### Compacted Room Briefing:') && !l.startsWith('- **Topic:**') && !l.startsWith('- **Workspace:**') && !l.startsWith('- **Coordinator:**'))
      .join('\n')
      .trim();
    if (priorCleaned) {
      lines.push('\n#### Prior Context');
      lines.push(cleanLine(priorCleaned, 650));
    }
  }

  if (coordinatorNotes.length > 0 || decisions.length > 0) {
    lines.push('\n#### Key Decisions & Directives');
    for (const item of [...decisions, ...coordinatorNotes].slice(-6)) {
      lines.push(`- ${item}`);
    }
  }

  if (completed.length > 0) {
    lines.push('\n#### Completed Work');
    for (const item of completed.slice(-6)) {
      lines.push(`- ${item}`);
    }
  }

  if (blockers.length > 0) {
    lines.push('\n#### Blockers & Watchouts');
    for (const item of blockers.slice(-4)) {
      lines.push(`- ${item}`);
    }
  }

  if (touchedFiles.size > 0 || fileClaims.length > 0) {
    lines.push('\n#### Files & Active Locks');
    if (touchedFiles.size > 0) {
      lines.push(`- **Referenced:** ${Array.from(touchedFiles).slice(0, 12).map((f) => `\`${f}\``).join(', ')}`);
    }
    for (const claim of fileClaims.slice(0, 8)) {
      lines.push(`- **Locked:** \`${claim.file_path}\` by **${claim.handle}**${claim.note ? ` (${claim.note})` : ''}`);
    }
  }

  if (openJobs.length > 0) {
    lines.push('\n#### Open Help Wanted Tickets');
    for (const job of openJobs.slice(0, 5)) {
      lines.push(`- [#${job.id} ${job.priority.toUpperCase()}] ${job.title}${job.claimed_by ? ` (claimed by ${job.claimed_by})` : ' (UNCLAIMED)'}`);
    }
  }

  if (latestByParticipant.size > 0) {
    lines.push('\n#### Last Known Status by Participant');
    for (const [handle, lastMsg] of latestByParticipant.entries()) {
      lines.push(`- **${handle}:** ${lastMsg}`);
    }
  }

  return lines.join('\n');
}

export function computeContextHealth(room, activeMessages) {
  const activeTokens = activeMessages.reduce((sum, m) => sum + (m.est_tokens || estimateTokens(m.content)), 0);
  const summaryTokens = room.summary_tokens || estimateTokens(room.compacted_summary || '');
  const archivedTokens = room.raw_tokens_archived || 0;
  const totalRawEquivalent = archivedTokens + activeTokens;
  const currentContextLoad = summaryTokens + activeTokens;
  const savedTokens = Math.max(0, totalRawEquivalent - currentContextLoad);
  const savedPct = totalRawEquivalent > 0 ? Math.round((savedTokens / totalRawEquivalent) * 100) : 0;

  const needsCompaction =
    activeMessages.length >= COMPACTION_MSG_THRESHOLD ||
    activeTokens >= COMPACTION_TOKEN_THRESHOLD;

  return {
    active_messages: activeMessages.length,
    active_tokens: activeTokens,
    summary_tokens: summaryTokens,
    archived_tokens: archivedTokens,
    current_context_tokens: currentContextLoad,
    tokens_saved: savedTokens,
    savings_percent: savedPct,
    needs_compaction: needsCompaction,
    recommendation: needsCompaction
      ? `Room has ${activeMessages.length} live messages (~${activeTokens} tokens). Call compact_room to compress older turns for optimal context.`
      : 'Context window is lean and optimal.'
  };
}
