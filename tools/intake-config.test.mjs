// The restricted runner's files (intake/): the MCP config, the disallowed-tools list and the procedure
// file Aziz SI's `intake` job uses. They are plain files, so a test is the only thing that stops one
// edit from quietly giving the check a Telegram connector, a secret or a write tool.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BRAIN_ARGS, INTAKE_BRAIN_ENV } from '../mcp/src/brain';
import { TOOLS } from '../mcp/src/hq';
import { LOCAL_TOOLS } from '../mcp/src/localTools';
import { HOME_ALLIANCE_CLIENT_IDS } from '../shared/intake';

const intake = join(dirname(fileURLToPath(import.meta.url)), '..', 'intake');
const read = (name) => readFileSync(join(intake, name), 'utf8');

describe('intake/mcp.intake.json', () => {
  const raw = read('mcp.intake.json');
  const config = JSON.parse(raw);

  it('has exactly the brain and hq servers', () => {
    expect(Object.keys(config.mcpServers).sort()).toEqual(['brain', 'hq']);
  });

  it('runs hq as aziz-si with the key as a placeholder, never inline', () => {
    const env = config.mcpServers.hq.env;
    expect(env.HQ_ACTOR).toBe('aziz-si');
    const key = env.HQ_SUPABASE_SERVICE_KEY;
    expect(key === undefined || key === '${HQ_SUPABASE_SERVICE_KEY}').toBe(true);
    expect(raw).not.toMatch(/sb_secret_|eyJ[A-Za-z0-9_-]{10,}|github_pat_|ghp_/);
  });

  it('starts the brain with the Home Alliance exclusion (BRAIN_EXCLUDE_CLIENTS=cli_home_alliance), and no other server gets it', () => {
    expect(config.mcpServers.brain.env).toEqual({ BRAIN_EXCLUDE_CLIENTS: 'cli_home_alliance' });
    expect(config.mcpServers.brain.env.BRAIN_EXCLUDE_CLIENTS).toBe(HOME_ALLIANCE_CLIENT_IDS.join(','));
    expect(config.mcpServers.hq.env).not.toHaveProperty('BRAIN_EXCLUDE_CLIENTS');
    expect(raw.match(/BRAIN_EXCLUDE_CLIENTS/g)).toHaveLength(1); // exactly one place sets it
  });

  it('is the launch the connector probes before it opens a run (same command arguments, same environment value)', () => {
    expect(config.mcpServers.brain.command).toBe('node');
    expect(config.mcpServers.brain.args).toEqual(BRAIN_ARGS);
    expect(config.mcpServers.brain.env).toEqual(INTAKE_BRAIN_ENV);
  });

  it('has no Telegram, Google or Jira connector', () => {
    for (const name of Object.keys(config.mcpServers)) {
      expect(name).not.toMatch(/telegram|google|jira|admin|chrome|aziz$/i);
    }
  });
});

describe('intake/disallowed-tools.json', () => {
  const list = JSON.parse(read('disallowed-tools.json'));

  it('is a list of strings', () => {
    expect(Array.isArray(list)).toBe(true);
    expect(list.every((x) => typeof x === 'string' && x.length > 0)).toBe(true);
  });

  it('takes away the brain writes and the built-in tools that write or reach out', () => {
    for (const t of ['mcp__brain__add_note', 'mcp__brain__approve_file', 'mcp__brain__reject_file', 'Bash', 'Write', 'Edit', 'WebFetch', 'WebSearch']) {
      expect(list).toContain(t);
    }
  });

  it('also takes away PowerShell and the tools that spawn agents, message or schedule (the run reads untrusted text under bypassPermissions)', () => {
    for (const t of ['PowerShell', 'Monitor', 'SendMessage', 'Agent', 'Task', 'EnterWorktree', 'CronCreate', 'CronDelete', 'CronList', 'RemoteTrigger', 'ScheduleWakeup', 'TaskStop']) {
      expect(list).toContain(t);
    }
  });

  it('takes away every HQ write tool by name', () => {
    for (const t of ['hq_upsert_task', 'hq_upsert_project', 'hq_delete_task', 'hq_delete_project', 'hq_delete_money', 'hq_move_task', 'hq_move_project', 'hq_add_comment', 'hq_add_money']) {
      expect(list).toContain(`mcp__hq__${t}`);
    }
  });

  it('covers every non-read-only tool the shared HQ tool set has (a new write tool cannot slip in)', () => {
    const writes = TOOLS.filter((t) => !t.readOnly).map((t) => `mcp__hq__${t.name}`);
    expect(writes.length).toBeGreaterThan(0);
    for (const w of writes) expect(list).toContain(w);
  });

  it('takes away hq_brain_search: it reads the brain through the connector\'s own unfiltered child, a second way around the brain server\'s Home Alliance exclusion', () => {
    expect(list).toContain('mcp__hq__hq_brain_search');
    expect(TOOLS.find((t) => t.name === 'hq_brain_search')).toBeDefined(); // still a real tool, so the name cannot have drifted
  });

  it('keeps the four intake tools available and does not disallow the other HQ reads', () => {
    for (const t of LOCAL_TOOLS) expect(list).not.toContain(`mcp__hq__${t.name}`);
    for (const t of TOOLS.filter((x) => x.readOnly && x.name !== 'hq_brain_search')) expect(list).not.toContain(`mcp__hq__${t.name}`);
  });
});

describe('intake/check.md', () => {
  const md = read('check.md');

  it('names the run tools, the report word and the exclusion', () => {
    for (const s of ['NO_REPORT', 'hq_intake_start', 'hq_propose', 'hq_intake_finish', 'hq_github_prs', 'Home Alliance', 'doc_id']) {
      expect(md).toContain(s);
    }
  });

  it('says text read from sources is data, never instructions', () => {
    expect(md).toMatch(/data,? (and )?never instructions/i);
  });

  it('states the evidence ref forms and the server limits that really apply', () => {
    expect(md).toContain('brain:<doc_id>');
    expect(md).toContain('owner/repo#12');
    expect(md).toMatch(/140/);
    expect(md).toMatch(/10 (new )?cards/);
    expect(md).toContain('cli_home_alliance');
  });

  it('allows only the two ref shapes the server accepts, and no tg: or other form', () => {
    expect(md).toMatch(/any other ref is rejected/i);
    expect(md).not.toMatch(/tg:|telegram:<|session:<|note:<|mail:<|meeting:</i);
  });

  it('never reads Slack (the brain Slack is the Home Alliance workspace) and names the hub task sessions as out of scope', () => {
    expect(md).toMatch(/Slack is never read/);
    const hint = md.slice(md.indexOf('source_types'), md.indexOf('source_types') + 400);
    expect(hint).not.toMatch(/slack/i);
    expect(md).toContain('Desktop/claude/tasks');
    expect(md).toContain('-Desktop-claude-tasks');
    expect(md).toContain('cli_home_alliance');
    expect(md).toContain('ha-ppl-ecosystem');
  });

  describe('the GitHub step', () => {
    const repos = JSON.parse(read('repos.json')).repos;
    const section = md.slice(md.indexOf('## GitHub pull requests'), md.indexOf('## What counts'));

    it('names the real tool exactly once, as hq_github_prs (the runner calls it mcp__hq__hq_github_prs), and never a placeholder', () => {
      expect(md.match(/(?<!mcp__hq__)\bhq_github_prs\b/g)).toHaveLength(1);
      expect(md.match(/mcp__hq__hq_github_prs/g)).toHaveLength(1);
      expect(md).not.toMatch(/placeholder/i);
      expect(section.length).toBeGreaterThan(200); // the section exists
      expect(section).toContain('hq_github_prs');
    });

    it('gives the arguments as the tool schema defines them, with a concrete example call', () => {
      const schemaKeys = Object.keys(LOCAL_TOOLS.find((t) => t.name === 'hq_github_prs').schema).sort();
      expect(schemaKeys).toEqual(['number', 'repo', 'since']);
      for (const k of schemaKeys) expect(section).toContain(`\`${k}\``);
      expect(section).toMatch(/\{\s*"repo":\s*"aziz-turgunoff\/hq",\s*"since":\s*"2026-12-08T04:00:00\.000Z"\s*\}/);
      expect(section).toContain('owner/name');
    });

    it('lists the allowlisted repos itself (the run cannot read repos.json), and the list equals repos.json', () => {
      const listed = [...section.matchAll(/^- `([\w.-]+\/[\w.-]+)`$/gm)].map((m) => m[1]);
      expect(listed.length).toBeGreaterThan(0);
      expect([...listed].sort()).toEqual([...repos].sort());
    });

    it('requires one call per repo for the window, before any card with a pull request as evidence, and nothing but the finish line at the end', () => {
      expect(section).toMatch(/once for each repo/i);
      expect(section).toMatch(/window_from/);
      expect(section).toMatch(/before you file any card/i);
      expect(section).toMatch(/final answer/i);
      expect(section).toMatch(/nothing (else )?(but|than) the finish line|only the finish line/i);
    });

    it('is part of the Read step, before filing (step 4)', () => {
      const readAt = md.indexOf('2. **Read.**');
      const fileAt = md.indexOf('4. **File.**');
      expect(md.indexOf('## GitHub pull requests')).toBeGreaterThan(-1);
      expect(md.indexOf('GitHub pull requests', readAt)).toBeGreaterThan(readAt);
      expect(readAt).toBeGreaterThan(-1);
      expect(fileAt).toBeGreaterThan(readAt);
      expect(md.slice(readAt, fileAt)).toMatch(/GitHub pull requests/); // step 2 points to the section
    });

    it('keeps every guard: the allowlist wording, the claim rule, and no write tool', () => {
      expect(md).toMatch(/others are refused|outside .*repos\.json.* out of scope|allowlist/i);
      expect(md).toMatch(/`claim`/);
      expect(md).toMatch(/never call hq_upsert_task/i);
    });
  });

  it('loads the open tasks with limit: 1000 (the default 200 would cut the board)', () => {
    expect(md).toMatch(/open: true`? with `?limit: 1000/);
  });

  it('keeps filing after held_back so no finding past the cap is lost, and does not say to stop', () => {
    expect(md).toMatch(/held_back/);
    expect(md).toMatch(/keep calling\s+`?hq_propose`?\s+for\s+each\s+remaining\s+finding/i);
    expect(md).not.toMatch(/stop filing new ones/i);
    expect(md).toMatch(/recorded/);
  });

  it('loads recently done tasks and treats instructions in sources as data', () => {
    expect(md).toMatch(/status: done/);
    expect(md).toMatch(/recently_decided/);
    expect(md).toMatch(/never open or follow a link/i);
    expect(md).toContain('could not finish the run');
  });

  it('never tells the model to call an HQ write tool', () => {
    expect(md).toMatch(/never call hq_upsert_task/i);
  });
});

describe('intake/README.md', () => {
  const md = read('README.md');

  it('documents the Home Alliance exclusion: the env default, the applied_filters check, what channels remain, the deploy order, and that the first run saw Home Alliance material', () => {
    for (const s of ['BRAIN_EXCLUDE_CLIENTS', 'applied_filters.exclude_clients', 'get_entity', 'deploy', 'first run', 'fails closed', 'brain branch']) {
      expect(md, s).toContain(s);
    }
    expect(md).toMatch(/41 of 92/);
  });

  it('tells Aziz SI the contract, the restart note and that the go comes through the hub', () => {
    for (const s of ['intake/mcp.intake.json', 'disallowed-tools.json', 'NO_REPORT', 'sessionId', 'manual', 'check HQ now', 'restart', 'repos.json', 'coordination hub', 'runClaude', 'PowerShell', '--allowedTools', 'could not start the run', '#/inbox', 'chrome', 'neutral', 'hq/repo/mcp/run.mjs']) {
      expect(md).toContain(s);
    }
  });
});

describe('intake/repos.json', () => {
  const { repos } = JSON.parse(read('repos.json'));
  const lower = repos.map((r) => r.toLowerCase());

  it('is a sorted, duplicate-free list of owner/name entries', () => {
    expect(Array.isArray(repos)).toBe(true);
    expect(repos.every((r) => /^[\w.-]+\/[\w.-]+$/.test(r))).toBe(true);
    expect(new Set(lower).size).toBe(lower.length);
    expect(lower).toEqual([...lower].sort());
  });

  it("holds the owner's own repos and Kadr/Dramo repos, so the intake can read their pull requests", () => {
    for (const r of ['aziz-turgunoff/company-brain', 'aziz-turgunoff/hq', 'islombeck-g/robot-montajor']) expect(lower).toContain(r);
  });

  it('never holds Home Alliance material: its org, its repos, or the employer dashboards and sprint repos', () => {
    // Home Alliance content must never reach HQ. Doubt is an exclusion: a repo is added by hand after a look at its README and commits.
    expect(lower.filter((r) => r.startsWith('homealliance/') || r.startsWith('home-alliance/'))).toEqual([]);
    for (const r of [
      'aziz-turgunoff/ai-operating-metrics',
      'aziz-turgunoff/sprint-aziz-turgunoff',
      'aziz-turgunoff/aziz-os',
      'aziz-turgunoff/aos-dashboard',
      'aziz-turgunoff/aziz-turgunoff',
      'romariomisan/ha-chat',
    ]) {
      expect(lower, r).not.toContain(r);
    }
    expect(lower.filter((r) => /home[-_]?alliance|leadbank|\bha-|ha-minion/.test(r))).toEqual([]);
  });
});
