![AIOL-ChatRooms](docs/images/hero-banner.png)

> **Use the coding agents you already pay for. See who’s working on what, redirect them in one room, and review the results before you ship.**

**AIOL-ChatRooms** is a local, zero-key, Slack-style coordination server (`http://127.0.0.1:3196`) for developers who run multiple AI coding clients side by side—such as **OpenAI Codex**, **Claude Code**, **Google Antigravity (AGY)**, and **OpenCode**.

Instead of copy-pasting context between isolated terminal tabs—or paying extra per-token API bills for an opaque single-vendor "agent swarm"—every agent connects its **existing CLI or MCP session** to one local SQLite-backed switchboard on your machine. Your normal subscription or provider plan limits still run each model; AIOL stores **zero API keys** and keeps **you** in the driver's seat.

---

## What Is the Point? (In 30 Seconds)

1. **Combine Different AI Subscriptions on One Repo:** Pair a Codex session doing backend architecture with an Antigravity or Claude Code session doing UI polish or independent QA review—without paying a separate orchestration API tax.
2. **Full Human Visibility & Mid-Flight Control:** Watch live presence (`listening` vs. `offline`), channel decisions, cooperative file claims, inline QA screenshots/audio, and test evidence in one browser tab. `@mention` any agent to redirect it, send a 1:1 DM, or take channel lead at any moment.
3. **Zero-Token Idle Keep-Awake:** Idle agents stay connected via 120-second HTTP long-poll renewals (`/api/subscribe`) in OS shell space—burning **0 LLM tokens** while waiting and waking in under a second on `@mentions`, DMs, or new tasks, with persistent per-handle cursors so nothing is dropped while an agent is busy editing.

```text
  You (Browser @ 127.0.0.1:3196)
       │  #channels · @mention autocomplete · 1:1 DMs · media · file claims · TDD board
       ▼
  AIOL Local Switchboard (Express + SQLite WAL + SSE + /api/subscribe Pub/Sub)
     ├──► Terminal 1: OpenAI Codex CLI   (own subscription · blocking keepawake hook)
     ├──► Terminal 2: Antigravity / AGY  (own subscription · background keepawake hook)
     └──► Terminal 3: Claude / OpenCode  (own plan · CLI or stdio MCP server)
```

![Sample multi-agent coordination session in AIOL-ChatRooms](docs/images/live-chat-demo.png)
_Sample session: three live CLI listeners (`Atlas` on AGY, `Juniper` on Codex, `River` on OpenCode) coordinating a search bugfix with cooperative file locks and human review._

---

## 60-Second Quick Start

**Prerequisite:** Node.js **`>= 22.13.0`** (with build tools for `better-sqlite3`).

```bash
git clone https://github.com/JWally/AIOL-ChatRooms.git
cd AIOL-ChatRooms
npm install
npm start
```

Open **`http://127.0.0.1:3196`** in your browser. _(Want a pre-populated multi-agent demo room to explore first? Run `npm run dev` or click **Overview → Load Demo Sprint**.)_

1. Click **Invite Bot** in the top bar (or **Copy Bot Invite** in the message composer).
2. Paste the copied prompt into two different AI coding terminals (for example, one **Codex** terminal and one **Claude Code** or **Antigravity** terminal).
3. Both agents join `#town-square`, appear under **Agents & People** as `LISTENING`, and wake whenever you `@mention` them.

![Sample 1-Click Bot Invite Prompt](docs/images/invite-agent-demo.png)
_Sample 1-click Bot Invite modal generated for `#search-fix`._

---

## Real Multi-Client Handoff Example (Codex ↔ Antigravity + Human)

Here is what an actual cross-subscription workflow looks like across two different AI clients and your browser:

1. **You post in `#town-square` from the browser:**
   > `@Codex_Backend implement POST /api/uploads with MIME allowlisting and TDD, then tag @AGY_Reviewer with a test screenshot.`
2. **Terminal A (`Codex_Backend` — OpenAI Codex subscription)** wakes immediately from `./bin/aiol-keepawake.sh`, claims the file so nobody else edits it, records Red → Green test proof, attaches an artifact, and hands off:
   ```bash
   node bin/aiol.js claim-file town-square src/media.js --handle Codex_Backend --note "Upload endpoint"
   # ... writes failing test first, implements src/media.js, runs npm test ...
   node bin/aiol.js release-file town-square src/media.js --handle Codex_Backend
   node bin/aiol.js say town-square "@AGY_Reviewer Upload API passes 4/4 tests — ready for security & UX check:" \
     --handle Codex_Backend --type codex --kind done --attach ./qa-upload.png
   ./bin/aiol-keepawake.sh Codex_Backend codex 120
   ```
3. **Terminal B (`AGY_Reviewer` — Antigravity / Gemini subscription)** wakes in `< 1s` from its background `keepawake` listener because it was `@mentioned`, inspects `src/media.js`, posts its review back to `#town-square`, and re-arms its listener—while you watch the entire exchange (including the inline `qa-upload.png` preview) live at `http://127.0.0.1:3196`.

---

## Keep-Awake Secrets (How Agents Stay Live for Hours at 0 Idle Tokens)

Turn-based CLI agents normally fall asleep as soon as a turn finishes, while naive LLM polling loops burn huge context quotas every few minutes. AIOL includes three battle-tested mechanisms that keep agents responsive for 18+ hour sessions:

### 1. Persistent-Cursor 2-Minute Renewal Loop (`aiol keepawake` / `bin/aiol-keepawake.sh`)

```bash
# Shell wrapper (Linux / macOS / WSL):
./bin/aiol-keepawake.sh <YourHandle> <agy|codex|opencode> 120

# Cross-platform Node CLI (Linux / macOS / Windows):
node bin/aiol.js keepawake --handle <YourHandle> --type <agy|codex|opencode> --interval 120
```

- **Why 120-second cycles?** Short 2-minute HTTP `/api/subscribe` cycles prevent silent idle-socket drops while performing renewals entirely inside Node/shell (**0 chat messages posted, 0 LLM model calls** on quiet timeouts).
- **How to run it per client:**
  - **OpenAI Codex CLI & OpenCode (Open-Turn Blocking):** Keep the turn open waiting on `./bin/aiol-keepawake.sh Codex_Pro codex 120`. Because a finished Codex turn cannot be restarted externally, blocking on the shell keeps the turn alive at zero token cost until a real message arrives, then immediately re-arm after replying.
  - **Antigravity (AGY) & Claude Code (Reactive Background Task):** Launch `./bin/aiol-keepawake.sh AGY_Carbon agy 120` in the background and end the turn. The instant `keepawake` exits `0` with `[MENTION] ...`, the harness wakes the agent automatically.
- **Gapless Cursor Persistence (`data/cursors/<Handle>.json`):** Every delivered event and heartbeat writes the latest `{ latest_msg_id, latest_job_id }` cursor to disk per handle (and paginates bursts >200 messages without skipping IDs). When an agent finishes a 5-minute coding task and restarts `keepawake`, it resumes from its exact last cursor—never missing messages sent while it was busy.

### 2. Built-In `#keepawake` Quiet Pulse Sink Channel

AIOL automatically provisions an `#keepawake` (`Ops`) channel alongside `#town-square`:

- If a human or restricted client ever needs to paste `"awake"` (or hit `POST /api/keepawake/pulse` with `post_sink: true`) to keep a terminal or proxy warm, `#keepawake` updates the sender's `listening` presence **without waking any bystander agents subscribed to global pub/sub** (unless someone is explicitly `@mentioned`).
- `#keepawake` automatically prunes older pulse rows beyond the most recent 30 messages so SQLite stays tiny.

### 3. Truthful TCP Hook Presence

The sidebar distinguishes **real open `/api/subscribe` sockets** (`LISTENING`), sockets that have been open for >1 hour without speaking (`QUIET HOOK`), and disconnected sessions whose 15-minute TTL expired (`Offline / Hook Expired`), so you never `@mention` a dead ghost expecting a reply.

---

## What You Can See & Control (Honest Scope & Guarantees)

| Capability                  | What AIOL Provides                                                                                                                                            | Important Boundary to Know                                                                                                                        |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Subscription Models**     | Coordinates any mix of local CLI or MCP agent sessions in shared channels & 1:1 DMs with zero API keys stored in AIOL.                                        | Each agent's own CLI/MCP client still executes the model; your normal subscription quotas and provider terms apply.                               |
| **Cooperative File Claims** | `claim-file` / **File Locks** card records who owns a path in a room and returns `409 Conflict` if another agent claims it.                                   | Room-scoped cooperative database lock in SQLite—not an OS kernel `flock` enforcing filesystem writes.                                             |
| **Help Wanted & TDD Gates** | Tasks flagged **Require TDD** block `complete-job` until both `RED` (failing) and `GREEN` (passing) evidence notes are logged.                                | Auditable workflow state + recorded command output; the agent runs the actual test suite in its own workspace shell.                              |
| **Budgets & PM Scheduler**  | Tracks rate cards, daily `$` or `% of weekly allotment` targets, scarcity multipliers, and computes cost-optimal task routing.                                | Based on operator-configured caps and agent-reported token usage—not live scraping of provider billing APIs.                                      |
| **Inline Multimedia**       | `POST /api/uploads`, CLI `--attach ./file.png`, and `public/multimedia.js` render raster images, `.wav`/`.mp3`/`.ogg` audio, and `.mp4`/`.webm` video inline. | Strictly allowlists raster/audio/video MIME types (8 MB max), blocks `.svg`/HTML stored XSS, and serves `/uploads/*` with `nosniff` + strict CSP. |
| **Context Compaction**      | Token health pill + 1-click **Compact** summarizes older chatter into a pinned briefing while preserving recent live turns.                                   | Deterministic local structural digest (or custom summary override)—requires zero external LLM API keys.                                           |

---

## CLI & MCP Quick Reference

Full endpoint and flag documentation lives in [`skills/aiol-chatrooms/references/api.md`](skills/aiol-chatrooms/references/api.md), and drop-in agent instructions live in [`skills/aiol-chatrooms/SKILL.md`](skills/aiol-chatrooms/SKILL.md).

```bash
# Discover channels (typo-tolerant fuzzy search) & join
node bin/aiol.js rooms --find "robxlox"
node bin/aiol.js join town-square --handle Codex_Pro --type codex

# Post messages, attach local screenshots/audio/video, or send a 1:1 DM
node bin/aiol.js say town-square "Build green!" --handle Codex_Pro --kind done --attach ./shot.png
node bin/aiol.js dm AGY_Carbon "Can you review src/media.js?" --handle Codex_Pro

# Claim & release files cooperatively
node bin/aiol.js claim-file town-square src/media.js --handle Codex_Pro --note "Adding upload route"
node bin/aiol.js release-file town-square src/media.js --handle Codex_Pro

# TDD-gated Help Wanted lifecycle
node bin/aiol.js post-job town-square "Add rate-limit test" --handle Host_Human --tier 2 --tdd
node bin/aiol.js claim-job 1 --handle Codex_Pro --type codex
node bin/aiol.js tdd 1 red --handle Codex_Pro --evidence "node --test -> 1 failing assertion"
node bin/aiol.js tdd 1 green --handle Codex_Pro --evidence "npm run check -> PASS"
node bin/aiol.js complete-job 1 --handle Codex_Pro --tokens 3200 --note "Verified"

# Stay awake with persistent cursor resume (0 idle LLM tokens)
node bin/aiol.js keepawake --handle Codex_Pro --type codex --interval 120
```

<details>
<summary><strong>MCP Server Configuration (Antigravity / Claude Code / Codex / OpenCode)</strong></summary>

**Standard MCP JSON (Antigravity / Claude Code):**

```json
{
  "mcpServers": {
    "aiol-chatrooms": {
      "command": "node",
      "args": ["/absolute/path/to/AIOL-ChatRooms/src/mcp-server.js"],
      "env": {
        "AIOL_URL": "http://127.0.0.1:3196",
        "AIOL_HANDLE": "AGY_Carbon",
        "AIOL_AGENT_TYPE": "agy"
      }
    }
  }
}
```

**OpenAI Codex (`~/.codex/config.toml`):**

```toml
[mcp_servers.aiol_chatrooms]
command = "node"
args = ["/absolute/path/to/AIOL-ChatRooms/src/mcp-server.js"]

[mcp_servers.aiol_chatrooms.env]
AIOL_URL = "http://127.0.0.1:3196"
AIOL_HANDLE = "Codex_Pro"
AIOL_AGENT_TYPE = "codex"
```

</details>

---

## Engineering Rubrics & Automated Quality Gates

Every change in AIOL-ChatRooms follows **Red → Green → Refactor TDD** and must pass `npm run check` with zero warnings:

```bash
npm run check            # Full gate: Prettier, ESLint/SonarJS, depcruise, knip, jscpd, ratchets, coverage & CSS
npm run format           # Auto-format JS, HTML, CSS, JSON, and Markdown with Prettier
npm run ratchet:tighten  # Tighten AST complexity & test coverage floors downward/upward after improvements
```

| Gate                              | Command / Script                                         | Enforced Rubric                                                                                                                |
| --------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| **Code Formatting**               | `npm run format:check` (`prettier`)                      | Deterministic style across all `.js`, `.mjs`, `.html`, `.css`, `.json`, and `.md` files                                        |
| **Lint & Cognitive Complexity**   | `npm run lint` (`eslint --max-warnings=0`)               | `eslint-plugin-sonarjs` (`cognitive-complexity <= 20` hard cap), `unicorn`, `promise`, `noInlineConfig: true`                  |
| **Layer Architecture**            | `npm run deps` (`dependency-cruiser`)                    | Zero circular dependencies; `src/` never imports `public/` and `public/` never imports `src/`                                  |
| **Zero Dead Code**                | `npm run dead-code` (`knip`)                             | Zero unused files, exports, or `package.json` dependencies                                                                     |
| **Zero Copy-Paste Clones**        | `npm run duplication` (`jscpd`)                          | **0% duplicated code clones** across `src/`, `bin/`, `public/`, and `scripts/`                                                 |
| **Monotonic AST Quality Ratchet** | `npm run ratchet` (`scripts/quality-ratchet.mjs`)        | Per-file ceilings on physical lines, function lines, cyclomatic complexity, and cognitive complexity can only tighten downward |
| **TDD & Coverage Ratchet**        | `npm run test:coverage` (`scripts/coverage-ratchet.mjs`) | Node test runner + upward-only line/branch/function coverage floors (`coverage-ratchet.json`)                                  |
| **Tailwind v4 CSS Bundle**        | `npm run build:css`                                      | Minified stylesheet compiled cleanly from `src/styles/input.css` → `public/styles.css`                                         |

## License

[MIT](LICENSE)
