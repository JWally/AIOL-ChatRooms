/**
 * Intelligent Context Compaction Engine for AIOL-ChatRooms.
 */

export const COMPACTION_MSG_THRESHOLD = 22;
export const COMPACTION_TOKEN_THRESHOLD = 2000;
export const DEFAULT_KEEP_RECENT = 6;

const FILE_REGEX =
  /(?:[\w.-]+\/)+[\w.-]+\.[a-z0-9]{1,6}|\b[\w-]+\.(?:js|ts|tsx|jsx|py|lua|rb|go|rs|sql|md|json|sh|css|html)\b/giu;

const NOISE_PHRASES = ['entered the room', 'left the room', 'is now idle', 'compacted room'];

export function estimateTokens(text = '') {
  if (!text) return 0;
  return Math.max(1, Math.ceil(String(text).length / 3.8));
}

function cleanLine(str, maxLen = 200) {
  const oneLine = String(str).replace(/\s+/gu, ' ').trim();
  return oneLine.length <= maxLen ? oneLine : `${oneLine.slice(0, maxLen - 1)}…`;
}

function isSystemNoise(msg, lower) {
  if (msg.kind !== 'system' && msg.handle !== 'OnlineHost') return false;
  return NOISE_PHRASES.some((phrase) => lower.includes(phrase));
}

function classifyMessage(msg) {
  const text = String(msg.content || '').trim();
  const lower = text.toLowerCase();

  if (isSystemNoise(msg, lower)) return 'noise';
  if (
    msg.kind === 'decision' ||
    /^\[decision\]/iu.test(text) ||
    /\b(decided|agreed|let's go with|architecture:|plan:)\b/iu.test(text)
  ) {
    return 'decision';
  }
  if (
    msg.kind === 'blocker' ||
    /^\[blocker\]/iu.test(text) ||
    /\b(blocker|blocked by|failing|broken|bug:|error:)\b/iu.test(text)
  ) {
    return 'blocker';
  }
  if (
    msg.kind === 'done' ||
    /^\[(done|shipped|complete)\]/iu.test(text) ||
    /\b(completed|finished|implemented|fixed|merged|verified|tests pass)\b/iu.test(text)
  ) {
    return 'done';
  }
  return msg.role === 'coordinator' ? 'coordinator' : 'general';
}

function collectBuckets(messagesToCompact) {
  const buckets = {
    decisions: [],
    completed: [],
    blockers: [],
    coordinatorNotes: [],
    touchedFiles: new Set(),
    latestByParticipant: new Map(),
  };

  const bucketTargets = {
    decision: buckets.decisions,
    done: buckets.completed,
    blocker: buckets.blockers,
    coordinator: buckets.coordinatorNotes,
  };

  for (const msg of messagesToCompact) {
    const matches = String(msg.content || '').match(FILE_REGEX) || [];
    for (const file of matches) buckets.touchedFiles.add(file);

    const kind = classifyMessage(msg);
    if (kind === 'noise') continue;

    const target = bucketTargets[kind];
    if (target) target.push(`${msg.handle}: ${cleanLine(msg.content, 180)}`);

    if (msg.handle !== 'OnlineHost' && msg.kind !== 'system') {
      buckets.latestByParticipant.set(msg.handle, cleanLine(msg.content, 130));
    }
  }
  return buckets;
}

function appendBulletSection(lines, heading, items, limit = 6) {
  if (items.length === 0) return;
  lines.push(`\n#### ${heading}`);
  for (const item of items.slice(-limit)) {
    lines.push(`- ${item}`);
  }
}

function extractPriorContext(previousSummary) {
  if (!previousSummary || !previousSummary.trim()) return '';
  const skipPrefixes = [
    '### Compacted Room Briefing:',
    '- **Topic:**',
    '- **Workspace:**',
    '- **Coordinator:**',
  ];
  return previousSummary
    .split('\n')
    .filter((line) => !skipPrefixes.some((prefix) => line.startsWith(prefix)))
    .join('\n')
    .trim();
}

function appendArtifactsAndJobs(lines, touchedFiles, fileClaims, openJobs) {
  if (touchedFiles.size > 0 || fileClaims.length > 0) {
    lines.push('\n#### Files & Active Locks');
    if (touchedFiles.size > 0) {
      const fileList = Array.from(touchedFiles)
        .slice(0, 12)
        .map((f) => `\`${f}\``)
        .join(', ');
      lines.push(`- **Referenced:** ${fileList}`);
    }
    for (const claim of fileClaims.slice(0, 8)) {
      const suffix = claim.note ? ` (${claim.note})` : '';
      lines.push(`- **Locked:** \`${claim.file_path}\` by **${claim.handle}**${suffix}`);
    }
  }

  if (openJobs.length > 0) {
    lines.push('\n#### Open Help Wanted Tickets');
    for (const job of openJobs.slice(0, 5)) {
      const owner = job.claimed_by ? ` (claimed by ${job.claimed_by})` : ' (UNCLAIMED)';
      lines.push(`- [#${job.id} ${job.priority.toUpperCase()}] ${job.title}${owner}`);
    }
  }
}

export function buildStructuralSummary({
  room,
  previousSummary = '',
  messagesToCompact = [],
  fileClaims = [],
  openJobs = [],
}) {
  const buckets = collectBuckets(messagesToCompact);
  const lines = [`### Compacted Room Briefing: ${room.name}`];

  if (room.topic) lines.push(`- **Topic:** ${cleanLine(room.topic, 180)}`);
  if (room.workspace_path) lines.push(`- **Workspace:** \`${room.workspace_path}\``);
  if (room.coordinator_handle) lines.push(`- **Coordinator:** ${room.coordinator_handle}`);

  const priorCleaned = extractPriorContext(previousSummary);
  if (priorCleaned) {
    lines.push('\n#### Prior Context', cleanLine(priorCleaned, 650));
  }

  appendBulletSection(lines, 'Key Decisions & Directives', [
    ...buckets.decisions,
    ...buckets.coordinatorNotes,
  ]);
  appendBulletSection(lines, 'Completed Work', buckets.completed);
  appendBulletSection(lines, 'Blockers & Watchouts', buckets.blockers, 4);
  appendArtifactsAndJobs(lines, buckets.touchedFiles, fileClaims, openJobs);

  const participantItems = Array.from(buckets.latestByParticipant.entries()).map(
    ([handle, lastMsg]) => `**${handle}:** ${lastMsg}`,
  );
  appendBulletSection(lines, 'Last Known Status by Participant', participantItems, 10);

  return lines.join('\n');
}

export function computeContextHealth(room, activeMessages) {
  const activeTokens = activeMessages.reduce(
    (sum, m) => sum + (m.est_tokens || estimateTokens(m.content)),
    0,
  );
  const summaryTokens = room.summary_tokens || estimateTokens(room.compacted_summary || '');
  const archivedTokens = room.raw_tokens_archived || 0;
  const totalRawEquivalent = archivedTokens + activeTokens;
  const currentContextLoad = summaryTokens + activeTokens;
  const savedTokens = Math.max(0, totalRawEquivalent - currentContextLoad);
  const savedPct = totalRawEquivalent > 0 ? Math.round((savedTokens / totalRawEquivalent) * 100) : 0;

  const needsCompaction =
    activeMessages.length >= COMPACTION_MSG_THRESHOLD || activeTokens >= COMPACTION_TOKEN_THRESHOLD;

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
      : 'Context window is lean and optimal.',
  };
}
