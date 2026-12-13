/**
 * Fuzzy room & topic discovery for AIOL-ChatRooms.
 * Lets agents match queries like "robxlox project" -> "roblox dam work 2027-01-01".
 */

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'to', 'in', 'on', 'for', 'with', 'of',
  'project', 'room', 'chat', 'chatroom', 'topic', 'work', 'help', 'out', 'go',
  'hey', 'hi', 'hello', 'please', 'check', 'join', 'about', 'look', 'find'
]);

export function normalize(str = '') {
  return String(str)
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]/g, ' ')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenize(str = '', dropStopWords = false) {
  const tokens = normalize(str).split(' ').filter(Boolean);
  if (!dropStopWords) return tokens;
  const filtered = tokens.filter((t) => !STOP_WORDS.has(t));
  return filtered.length > 0 ? filtered : tokens;
}

/**
 * Damerau-Levenshtein distance (handles typos, extra letters like "robxlox", transpositions).
 */
export function editDistance(a, b) {
  if (a === b) return 0;
  const alen = a.length;
  const blen = b.length;
  if (alen === 0) return blen;
  if (blen === 0) return alen;

  const dp = Array.from({ length: alen + 1 }, () => new Array(blen + 1).fill(0));
  for (let i = 0; i <= alen; i++) dp[i][0] = i;
  for (let j = 0; j <= blen; j++) dp[0][j] = j;

  for (let i = 1; i <= alen; i++) {
    for (let j = 1; j <= blen; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + cost);
      }
    }
  }
  return dp[alen][blen];
}

export function wordSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (b.startsWith(a) || a.startsWith(b)) {
    return 0.88 + 0.12 * (Math.min(a.length, b.length) / Math.max(a.length, b.length));
  }
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  const dist = editDistance(a, b);
  return Math.max(0, 1 - dist / maxLen);
}

export function bigramDice(a, b) {
  const s1 = normalize(a).replace(/\s+/g, '');
  const s2 = normalize(b).replace(/\s+/g, '');
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;
  if (s1.length < 2 || s2.length < 2) return s1 === s2 ? 1 : 0;

  const bg1 = new Map();
  for (let i = 0; i < s1.length - 1; i++) {
    const bg = s1.slice(i, i + 2);
    bg1.set(bg, (bg1.get(bg) || 0) + 1);
  }
  let intersection = 0;
  for (let i = 0; i < s2.length - 1; i++) {
    const bg = s2.slice(i, i + 2);
    const count = bg1.get(bg) || 0;
    if (count > 0) {
      intersection++;
      bg1.set(bg, count - 1);
    }
  }
  return (2 * intersection) / (s1.length - 1 + (s2.length - 1));
}

/**
 * Score a room object against a fuzzy query string (0..1).
 */
export function scoreRoomMatch(query, room) {
  const qNorm = normalize(query);
  if (!qNorm) return 1;

  const haystackPrimary = `${room.name || ''} ${room.id || ''}`;
  const haystackSecondary = `${room.topic || ''} ${room.category || ''} ${room.workspace_path || ''} ${room.pinned_board || ''}`;
  const primaryNorm = normalize(haystackPrimary);
  const fullNorm = normalize(`${haystackPrimary} ${haystackSecondary}`);

  if (primaryNorm === qNorm || room.id === query) return 1.0;
  if (primaryNorm.includes(qNorm)) return 0.96;
  if (fullNorm.includes(qNorm)) return 0.88;

  const qTokens = tokenize(query, true);
  const primaryTokens = tokenize(haystackPrimary, false);
  const allTokens = tokenize(`${haystackPrimary} ${haystackSecondary}`, false);

  if (qTokens.length === 0 || allTokens.length === 0) return 0;

  let tokenScoreSum = 0;
  for (const qt of qTokens) {
    let bestPrimary = 0;
    for (const pt of primaryTokens) {
      bestPrimary = Math.max(bestPrimary, wordSimilarity(qt, pt));
    }
    let bestSecondary = 0;
    for (const st of allTokens) {
      bestSecondary = Math.max(bestSecondary, wordSimilarity(qt, st));
    }
    const best = Math.max(bestPrimary, bestSecondary * 0.88);
    tokenScoreSum += best;
  }

  const avgTokenSim = tokenScoreSum / qTokens.length;
  const dicePrimary = bigramDice(qNorm, primaryNorm);
  const score = Math.max(avgTokenSim * 0.85 + dicePrimary * 0.15, dicePrimary * 0.9);

  return Number(Math.min(1, score).toFixed(3));
}

export function rankRooms(query, rooms, threshold = 0.42) {
  if (!query || !String(query).trim()) {
    return rooms.map((r) => ({ ...r, match_score: 1 }));
  }
  return rooms
    .map((room) => ({
      ...room,
      match_score: scoreRoomMatch(query, room)
    }))
    .filter((r) => r.match_score >= threshold)
    .sort((a, b) => b.match_score - a.match_score);
}
