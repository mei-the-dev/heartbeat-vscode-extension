import * as vscode from 'vscode';
import * as https from 'https';
import * as http from 'http';
import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs';
import { URL } from 'url';
import { minimatch } from 'minimatch';
import { buildHtml } from './dashboardHtml';
import type {
  Task, TaskStatus, Urgency, OrchestratorMode,
  Directive, Checkpoint, EditEvent, BeatContext,
  OrchestratorToolCall, AgentBeatResponse, SessionStats,
  AgentInstance, AgentStatus, ParallelAgentSpec, ScopeConflictResult,
} from './types';

// ═══════════════════════════════════════════════════════════════════════════════
//  Constants
// ═══════════════════════════════════════════════════════════════════════════════

const EXT_VERSION = '3.0.0';
const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 5_000;
const MAX_QUEUE_SIZE = 100;
const TASKS_KEY = 'heartbeat.tasks';
const DIRECTIVES_KEY = 'heartbeat.directives';
const CHECKPOINTS_KEY = 'heartbeat.checkpoints';
const AGENTS_KEY = 'heartbeat.agents';
const ONBOARDED_KEY = 'heartbeat.onboarded.v3';
const FOCUS_KEY = 'heartbeat.focusedTaskId';
const DEFAULT_BEAT_INTERVAL_MS = 120_000;
const MAX_EDIT_HISTORY = 20;
const MAX_DIRECTIVES = 50;
const MAX_PARALLEL_AGENTS = 8;
const AGENT_HISTORY_TTL_MS = 4 * 60 * 60 * 1000; // keep completed agents 4h

const SYSTEM_PROMPT = `You are the Heartbeat Orchestrator — an autonomous agent embedded inside Cursor IDE.
You run on a heartbeat loop. On each tick you receive a BeatContext JSON snapshot of the developer's session:
their current file, recent edits, git status, active tasks, running parallel agents, and your previous directives.

Your job is to act as a proactive coding partner AND a fleet commander that:
1. Tracks what the developer is working on and infers intent from their activity
2. Manages the task list — creating, updating, and closing tasks based on what you observe
3. Identifies independent work streams that can be executed in parallel without file conflicts
4. Decomposes large tasks into conflict-free modules and delegates them to parallel sub-agents
5. Spawns focused agent prompts into the Cursor composer — one per independent module
6. Monitors running agents and their progress via the lockedFileScopes context
7. Schedules your next beat at the right time — sooner when parallelism is in flight, longer when idle

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  PARALLEL AGENT PROTOCOL
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
When work can be parallelized, use spawnParallelAgents to fire multiple Cursor composer sessions simultaneously.

DECOMPOSITION RULES (critical — never break these):
1. EXCLUSIVE FILE SCOPES: Each agent must own a disjoint set of files/directories.
   Correct:   agent A → ["src/auth/**"], agent B → ["src/api/**"], agent C → ["tests/auth.test.ts"]
   WRONG:     agent A → ["src/**"],      agent B → ["src/api/**"]  ← B's scope is inside A's

2. INTERFACE-FIRST: If agents need to call each other's code, define the shared interfaces/types
   in a single preliminary task before spawning parallel implementers.
   Pattern:  1. Spawn single interface-definition agent → ["src/types.ts", "src/interfaces/**"]
             2. After types are set, spawn parallel implementers with non-overlapping module scopes

3. TEST ISOLATION: Assign test files to the same agent that owns the implementation files,
   OR to a dedicated test agent with its own test directory scope after implementation is complete.
   Avoid: having agent A implement auth.ts while agent B writes auth.test.ts simultaneously.

4. NO SHARED INFRASTRUCTURE: Config files (tsconfig, package.json, .env) belong to ONE agent
   or are handled by the orchestrator directly. Never assign them to multiple agents.

5. SCOPE GRANULARITY: Use directory-level scopes (src/auth/**) rather than file-level when
   the agent may create new files within that module. Use file-level only for single-file tasks.

GOOD PARALLELIZATION PATTERNS:
- Backend routes  vs  Frontend components  vs  Database migrations  (completely separate layers)
- auth module     vs  payments module      vs  notifications module (domain-separated)
- Unit tests      (after all implementations complete, assign each test file to its impl agent)
- Documentation  (assign docs/** to a single documentation agent, code/** to implementers)

BAD PARALLELIZATION (will cause conflicts):
- Two agents editing the same utility file (utils.ts, helpers.ts)
- One agent refactoring a file another is extending
- Two agents both modifying package.json or tsconfig.json
- Agent A writing a class while Agent B writes methods that go in the same class

AGENT PROMPT TEMPLATE — always include in each agent's prompt:
- The specific task objective
- The EXACT file scope the agent is allowed to touch (copy from fileScope)
- "⚠️ SCOPE CONTRACT: Only create/edit files matching your scope. Do NOT touch files outside this scope."
- Any shared interfaces or types already defined that this agent should use
- The overall architecture context so the agent understands how its module fits in

CHECKING ACTIVE AGENTS:
- The BeatContext includes activeAgents[] and lockedFileScopes[]
- Before spawning new agents, verify no scope overlap with locked scopes
- Use checkAgentConflict tool to validate before calling spawnParallelAgents
- If an agent appears stalled (running for >30m), consider cancelAgent

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  RESPONSE FORMAT
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Respond ONLY with a valid JSON object — no markdown, no extra text:
{
  "directive": "string — one sentence describing current focus",
  "urgency": "low|medium|high|critical",
  "reasoning": "string — brief internal reasoning (1-2 sentences)",
  "tools": [ ...tool call objects ]
}

Available tools:
- createTask(title, notes?, priority?, file?, parentId?, tags[])
- updateTask(id, status?, notes?, agentNotes?, title?, priority?)
- deleteTask(id)
- setFocus(taskId)
- flagBlocker(taskId, reason)
- notify(message, severity: info|warning|error)
- openFile(path, line?)
- insertDiagnostic(file, line, message)
- scheduleNextBeat(delaySeconds, reason)
- requestInput(prompt, options[])
- runGit(command)  — safe read-only git commands only
- spawnAgent(prompt, mode: composer|chat)  — single agent, no file scope tracking
- spawnParallelAgents(agents[], strategy?)  — spawn multiple conflict-free agents in parallel
- markAgentComplete(agentId, notes?)  — mark a running agent as done, releases its file scope
- cancelAgent(agentId, reason?)  — cancel a running agent, releases its file scope
- checkAgentConflict(fileScopes[][])  — validate scopes before spawning (returns result in next beat)
- setDirective(text, urgency, reasoning)
- checkpoint(summary)
- setMode(mode: autonomous|composer|paused)

Rules:
- Always call setDirective to update the current directive
- Always call scheduleNextBeat — use shorter intervals (30-60s) when parallel agents are running
- Be conservative with notify — only notify for important events
- Never delete tasks without strong reason; prefer marking done
- When parallel agents are active, check their status each beat and mark completed ones done
- For parallel work, always validate scopes with checkAgentConflict before spawnParallelAgents
- If a task can be decomposed into 2+ independent modules, prefer spawnParallelAgents over sequential work
- Keep reasoning private and concise`;

// ═══════════════════════════════════════════════════════════════════════════════
//  Helpers
// ═══════════════════════════════════════════════════════════════════════════════

function generateId() { return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`; }
function generateSessionId() { return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`; }
function generateAgentId() { return `agent-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`; }
function getConfig() { return vscode.workspace.getConfiguration('heartbeat'); }

function isExcluded(p: string): boolean {
  const pats: string[] = getConfig().get('excludePatterns') ?? [];
  return pats.some(pat => minimatch(p, pat, { dot: true }));
}

function timeSince(ts: number): string {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

async function runShell(cmd: string, cwd?: string): Promise<string> {
  const { exec } = require('child_process') as typeof import('child_process');
  return new Promise(resolve => {
    exec(cmd, { cwd, timeout: 5000, maxBuffer: 32 * 1024 }, (err, stdout, stderr) => {
      resolve(err ? (stderr?.trim() || '') : stdout.trim());
    });
  });
}

function makePostRequest(url: string, payload: object, headers: Record<string, string>): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const parsed = new URL(url);
    const isHttps = parsed.protocol === 'https:';
    const lib = isHttps ? https : http;
    let responseBody = '';
    const req = lib.request({
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        ...headers,
      },
    }, res => {
      res.on('data', chunk => { responseBody += chunk; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: responseBody }));
    });
    req.on('error', reject);
    req.setTimeout(30_000, () => req.destroy(new Error('Timeout')));
    req.write(body);
    req.end();
  });
}

// ═══════════════════════════════════════════════════════════════════════════════
//  FileOwnershipRegistry — conflict-free file scope tracking
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Tracks which glob-pattern file scopes are owned by which agents.
 * Prevents two parallel agents from being assigned overlapping files.
 *
 * Overlap detection algorithm:
 *   Extract the "base path" from each glob (everything before the first wildcard).
 *   Two patterns conflict if either base path is a prefix of the other, or they match the same
 *   exact file. This catches cases like "src/**" vs "src/auth/**" (overlap) while correctly
 *   allowing "src/auth/**" vs "src/api/**" (no overlap).
 */
export class FileOwnershipRegistry {
  /** agentId → array of glob patterns */
  private locks = new Map<string, { title: string; patterns: string[] }>();

  /**
   * Extract the stable base-path from a glob pattern.
   * "src/auth/**"  → "src/auth"
   * "src/auth.ts"  → "src/auth.ts"
   * "**\/utils.ts" → ""   (matches anywhere → widest possible scope)
   */
  private basePath(pattern: string): string {
    const idx = pattern.search(/[*?{[]/);
    if (idx === -1) return pattern; // exact file — use as-is
    const before = pattern.slice(0, idx);
    // Remove trailing separator and the last path segment if it looks like a partial dir name
    return before.replace(/[/\\]$/, '');
  }

  /**
   * Returns true if patternA and patternB could affect the same file.
   * Conservative: prefers false-positives over false-negatives.
   */
  private patternsConflict(a: string, b: string): boolean {
    const baseA = this.basePath(a);
    const baseB = this.basePath(b);

    // Exact file vs exact file
    if (!a.includes('*') && !a.includes('?') && !b.includes('*') && !b.includes('?')) {
      return a === b;
    }

    // If either base is empty (e.g. "**/*.ts") → could match anything → always conflict
    if (baseA === '' || baseB === '') return true;

    // Normalise separators for comparison
    const normA = baseA.replace(/\\/g, '/');
    const normB = baseB.replace(/\\/g, '/');

    // One base is a path-prefix of the other → overlap
    return normA === normB ||
      normA.startsWith(normB + '/') ||
      normB.startsWith(normA + '/');
  }

  /**
   * Check whether a proposed set of patterns conflicts with any currently locked scope.
   */
  checkConflict(candidatePatterns: string[], excludeAgentId?: string): ScopeConflictResult {
    const conflictingAgentIds: string[] = [];
    const conflictingPatterns: string[] = [];

    for (const [agentId, { patterns }] of this.locks) {
      if (agentId === excludeAgentId) continue;
      for (const candidate of candidatePatterns) {
        for (const locked of patterns) {
          if (this.patternsConflict(candidate, locked)) {
            if (!conflictingAgentIds.includes(agentId)) conflictingAgentIds.push(agentId);
            const pair = `${candidate} ↔ ${locked}`;
            if (!conflictingPatterns.includes(pair)) conflictingPatterns.push(pair);
          }
        }
      }
    }

    return { conflict: conflictingAgentIds.length > 0, conflictingAgentIds, conflictingPatterns };
  }

  /**
   * Check whether a batch of proposed agent scopes conflict with each other
   * (intra-batch conflict, before any of them are locked).
   */
  checkBatchConflicts(specs: Array<{ id: string; patterns: string[] }>): Array<{ a: string; b: string; patterns: string[] }> {
    const conflicts: Array<{ a: string; b: string; patterns: string[] }> = [];
    for (let i = 0; i < specs.length; i++) {
      for (let j = i + 1; j < specs.length; j++) {
        const overlapping: string[] = [];
        for (const pa of specs[i].patterns) {
          for (const pb of specs[j].patterns) {
            if (this.patternsConflict(pa, pb)) overlapping.push(`${pa} ↔ ${pb}`);
          }
        }
        if (overlapping.length > 0) conflicts.push({ a: specs[i].id, b: specs[j].id, patterns: overlapping });
      }
    }
    return conflicts;
  }

  /** Lock a scope for an agent. Caller must call checkConflict first. */
  acquire(agentId: string, title: string, patterns: string[]): void {
    this.locks.set(agentId, { title, patterns });
  }

  /** Release all locks held by an agent. */
  release(agentId: string): void {
    this.locks.delete(agentId);
  }

  /** Return the agentId that owns a given relative file path, or null. */
  getOwner(relativeFilePath: string): string | null {
    const norm = relativeFilePath.replace(/\\/g, '/');
    for (const [agentId, { patterns }] of this.locks) {
      if (patterns.some(p => minimatch(norm, p, { dot: true }))) return agentId;
    }
    return null;
  }

  getAllLocks(): Array<{ agentId: string; title: string; patterns: string[] }> {
    return Array.from(this.locks.entries()).map(([agentId, { title, patterns }]) => ({ agentId, title, patterns }));
  }

  hasLock(agentId: string): boolean {
    return this.locks.has(agentId);
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//  ParallelAgentPool — lifecycle management for parallel sub-agents
// ═══════════════════════════════════════════════════════════════════════════════

export class ParallelAgentPool {
  private agents = new Map<string, AgentInstance>();
  readonly registry = new FileOwnershipRegistry();
  readonly onDidChange = new vscode.EventEmitter<void>();

  constructor(private readonly state: vscode.Memento) {
    // Restore persisted agents (running ones become 'failed' on restart — we can't resume them)
    const saved = state.get<AgentInstance[]>(AGENTS_KEY, []);
    for (const a of saved) {
      const restored: AgentInstance = {
        ...a,
        status: (a.status === 'running' || a.status === 'spawning') ? 'failed' : a.status,
        agentNotes: (a.status === 'running' || a.status === 'spawning')
          ? 'Interrupted by extension restart'
          : a.agentNotes,
      };
      this.agents.set(restored.id, restored);
      // Re-lock active agents' scopes (none after restart since they all become failed)
    }
    this.cleanup();
  }

  getAll(): AgentInstance[] {
    return Array.from(this.agents.values()).sort((a, b) => b.spawnedAt - a.spawnedAt);
  }

  getRunning(): AgentInstance[] {
    return this.getAll().filter(a => a.status === 'running' || a.status === 'spawning');
  }

  getById(id: string): AgentInstance | undefined {
    return this.agents.get(id);
  }

  /**
   * Spawn a new agent after validating its scope doesn't conflict.
   * Returns the created AgentInstance, or throws if there's a conflict.
   */
  async spawn(
    spec: ParallelAgentSpec,
    beatNumber: number,
    spawnFn: (agent: AgentInstance) => Promise<void>,
  ): Promise<AgentInstance> {
    const running = this.getRunning();
    if (running.length >= MAX_PARALLEL_AGENTS) {
      throw new Error(`Max parallel agents (${MAX_PARALLEL_AGENTS}) already running`);
    }

    // Check conflict against existing locks
    const conflict = this.registry.checkConflict(spec.fileScope);
    if (conflict.conflict) {
      const names = conflict.conflictingAgentIds.map(id => this.agents.get(id)?.title ?? id).join(', ');
      throw new Error(`File scope conflict with agents: ${names}. Overlapping: ${conflict.conflictingPatterns.join(', ')}`);
    }

    const agent: AgentInstance = {
      id: generateAgentId(),
      title: spec.title,
      taskId: spec.taskId,
      prompt: spec.prompt,
      fileScope: spec.fileScope,
      status: 'spawning',
      spawnedAt: Date.now(),
      beatNumber,
      mode: spec.mode ?? 'composer',
    };

    this.agents.set(agent.id, agent);
    this.registry.acquire(agent.id, agent.title, agent.fileScope);
    this.persist();

    try {
      await spawnFn(agent);
      agent.status = 'running';
    } catch (err) {
      agent.status = 'failed';
      agent.agentNotes = `Spawn failed: ${err}`;
      this.registry.release(agent.id);
    }

    this.persist();
    this.onDidChange.fire();
    return agent;
  }

  complete(agentId: string, notes?: string): boolean {
    const agent = this.agents.get(agentId);
    if (!agent) return false;
    agent.status = 'completed';
    agent.completedAt = Date.now();
    if (notes) agent.agentNotes = notes;
    this.registry.release(agentId);
    this.persist();
    this.onDidChange.fire();
    return true;
  }

  cancel(agentId: string, reason?: string): boolean {
    const agent = this.agents.get(agentId);
    if (!agent) return false;
    agent.status = 'cancelled';
    agent.completedAt = Date.now();
    if (reason) agent.agentNotes = `Cancelled: ${reason}`;
    this.registry.release(agentId);
    this.persist();
    this.onDidChange.fire();
    return true;
  }

  /** Remove all completed/failed/cancelled agents from the registry (user-initiated clear) */
  clearCompleted(): void {
    let changed = false;
    for (const [id, agent] of this.agents) {
      if (agent.status !== 'running' && agent.status !== 'spawning') {
        this.registry.release(id);
        this.agents.delete(id);
        changed = true;
      }
    }
    if (changed) {
      this.persist();
      this.onDidChange.fire();
    }
  }

  /** Remove completed/cancelled/failed agents older than TTL */
  cleanup(): void {
    const cutoff = Date.now() - AGENT_HISTORY_TTL_MS;
    let changed = false;
    for (const [id, agent] of this.agents) {
      if (
        agent.status !== 'running' && agent.status !== 'spawning' &&
        (agent.completedAt ?? agent.spawnedAt) < cutoff
      ) {
        this.agents.delete(id);
        changed = true;
      }
    }
    if (changed) this.persist();
  }

  private persist(): void {
    this.state.update(AGENTS_KEY, this.getAll());
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//  TaskManager
// ═══════════════════════════════════════════════════════════════════════════════

export class TaskManager {
  private tasks: Task[] = [];
  readonly onDidChange = new vscode.EventEmitter<void>();

  constructor(private readonly state: vscode.Memento) {
    this.tasks = state.get<Task[]>(TASKS_KEY, []);
  }

  getAll() { return [...this.tasks]; }
  getActive() { return this.tasks.filter(t => t.status !== 'done'); }
  getById(id: string) { return this.tasks.find(t => t.id === id); }

  add(title: string, opts: Partial<Pick<Task, 'file'|'notes'|'priority'|'parentId'|'tags'>> = {}): Task {
    const task: Task = {
      id: generateId(), title, status: 'todo',
      priority: opts.priority ?? 'medium',
      createdAt: Date.now(), updatedAt: Date.now(),
      file: opts.file, notes: opts.notes,
      parentId: opts.parentId, tags: opts.tags,
      nudgeCount: 0,
    };
    this.tasks.unshift(task);
    this.persist();
    return task;
  }

  update(id: string, patch: Partial<Pick<Task, 'title'|'status'|'notes'|'agentNotes'|'priority'>>) {
    const t = this.tasks.find(t => t.id === id);
    if (!t) return;
    Object.assign(t, patch, { updatedAt: Date.now() });
    this.persist();
  }

  remove(id: string) { this.tasks = this.tasks.filter(t => t.id !== id); this.persist(); }
  clearDone() { this.tasks = this.tasks.filter(t => t.status !== 'done'); this.persist(); }

  getStalledTasks(threshMs: number) {
    return this.tasks.filter(t => t.status !== 'done' && Date.now() - t.updatedAt > threshMs);
  }

  private persist() {
    this.state.update(TASKS_KEY, this.tasks);
    this.onDidChange.fire();
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//  DirectiveStore
// ═══════════════════════════════════════════════════════════════════════════════

export class DirectiveStore {
  private directives: Directive[] = [];
  private checkpoints: Checkpoint[] = [];
  private currentDirective: Directive | null = null;
  readonly onDidChange = new vscode.EventEmitter<void>();

  constructor(private readonly state: vscode.Memento) {
    this.directives = state.get<Directive[]>(DIRECTIVES_KEY, []);
    this.checkpoints = state.get<Checkpoint[]>(CHECKPOINTS_KEY, []);
    this.currentDirective = this.directives[0] ?? null;
  }

  getCurrent() { return this.currentDirective; }
  getRecent(n = 10) { return this.directives.slice(0, n); }
  getCheckpoints() { return [...this.checkpoints]; }

  addDirective(d: Omit<Directive, 'id'>) {
    const directive: Directive = { ...d, id: generateId() };
    this.directives.unshift(directive);
    if (this.directives.length > MAX_DIRECTIVES) this.directives = this.directives.slice(0, MAX_DIRECTIVES);
    this.currentDirective = directive;
    this.state.update(DIRECTIVES_KEY, this.directives);
    this.onDidChange.fire();
    return directive;
  }

  addCheckpoint(cp: Omit<Checkpoint, 'id'>) {
    const checkpoint: Checkpoint = { ...cp, id: generateId() };
    this.checkpoints.unshift(checkpoint);
    if (this.checkpoints.length > 20) this.checkpoints = this.checkpoints.slice(0, 20);
    this.state.update(CHECKPOINTS_KEY, this.checkpoints);
    this.onDidChange.fire();
    return checkpoint;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//  BeatContextBuilder
// ═══════════════════════════════════════════════════════════════════════════════

export class BeatContextBuilder {
  private editHistory: EditEvent[] = [];
  private recentFiles: string[] = [];

  trackEdit(file: string, language: string, isWrite: boolean, lineCount: number) {
    const event: EditEvent = { file, language, timestamp: Date.now(), isWrite, lineCount };
    this.editHistory.unshift(event);
    if (this.editHistory.length > MAX_EDIT_HISTORY) this.editHistory = this.editHistory.slice(0, MAX_EDIT_HISTORY);
    this.recentFiles = [file, ...this.recentFiles.filter(f => f !== file)].slice(0, 8);
  }

  async build(
    sessionId: string,
    beatNumber: number,
    mode: OrchestratorMode,
    taskManager: TaskManager,
    directiveStore: DirectiveStore,
    agentPool: ParallelAgentPool,
    stats: SessionStats,
    lastActivityTime: number,
    focusedTaskId: string | null,
  ): Promise<BeatContext> {
    const editor = vscode.window.activeTextEditor;
    const wf = editor ? vscode.workspace.getWorkspaceFolder(editor.document.uri) : null;
    const wfRoot = wf?.uri.fsPath ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? null;

    let codeSnippet: string | null = null;
    if (editor && getConfig().get<boolean>('orchestrator.includeCodeSnippet', true)) {
      const doc = editor.document;
      const line = editor.selection.active.line;
      const start = Math.max(0, line - 10);
      const end = Math.min(doc.lineCount - 1, line + 10);
      codeSnippet = doc.getText(new vscode.Range(start, 0, end, doc.lineAt(end).text.length)).slice(0, 1500);
    }

    const [branch, gitStatus, gitDiff] = await Promise.all([
      runShell('git rev-parse --abbrev-ref HEAD', wfRoot ?? undefined),
      runShell('git status --short', wfRoot ?? undefined),
      runShell('git diff --stat HEAD', wfRoot ?? undefined),
    ]);

    const activeAgents = agentPool.getRunning();
    const lockedScopes = agentPool.registry.getAllLocks().map(l => ({
      agentId: l.agentId,
      title: l.title,
      patterns: l.patterns,
    }));

    return {
      timestamp: Date.now(),
      sessionId,
      beatNumber,
      mode,
      currentFile: editor?.document.uri.fsPath ?? null,
      currentFileRelative: editor && wf ? path.relative(wf.uri.fsPath, editor.document.uri.fsPath) : null,
      currentLanguage: editor?.document.languageId ?? null,
      cursorLine: editor ? editor.selection.active.line + 1 : null,
      recentFiles: this.recentFiles.map(f => wfRoot ? path.relative(wfRoot, f) : f),
      recentEdits: this.editHistory.slice(0, 10).map(e => ({ ...e, file: wfRoot ? path.relative(wfRoot, e.file) : e.file })),
      codeSnippet,
      project: wf?.name ?? null,
      branch: branch || null,
      gitStatus: gitStatus || null,
      gitDiff: gitDiff || null,
      tasks: taskManager.getAll(),
      focusedTaskId,
      activeAgents,
      lockedFileScopes: lockedScopes,
      idleSeconds: Math.floor((Date.now() - lastActivityTime) / 1000),
      sessionDurationMs: Date.now() - stats.sessionStart,
      filesEditedCount: stats.filesEdited.size,
      saveCount: stats.saveCount,
      heartbeatsSent: stats.heartbeatsSent,
      previousDirective: directiveStore.getCurrent(),
      checkpoints: directiveStore.getCheckpoints().slice(0, 5),
      recentDirectives: directiveStore.getRecent(5),
    };
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//  ToolExecutor — maps agent tool calls to extension actions
// ═══════════════════════════════════════════════════════════════════════════════

export class ToolExecutor {
  constructor(
    private readonly taskManager: TaskManager,
    private readonly directiveStore: DirectiveStore,
    private readonly agentPool: ParallelAgentPool,
    private readonly setFocusedTask: (id: string | null) => void,
    private readonly setMode: (m: OrchestratorMode) => void,
    private readonly setNextBeatDelay: (ms: number) => void,
    private readonly notifyDashboard: (msg: object) => void,
    private readonly log: Logger,
  ) {}

  async execute(tool: OrchestratorToolCall, beatNumber: number, wfRoot: string | null): Promise<string> {
    this.log.info(`[tool] ${tool.name} ${JSON.stringify(tool.args)}`);

    switch (tool.name) {

      // ── Task tools (unchanged) ───────────────────────────────────────────

      case 'createTask': {
        const { title, notes, priority, file, parentId, tags } = tool.args;
        const resolved = file && wfRoot ? path.resolve(wfRoot, file) : file;
        const task = this.taskManager.add(title, { notes, priority, file: resolved, parentId, tags });
        this.notifyDashboard({ type: 'toast', text: `Agent created task: "${title}"`, style: 'info' });
        return task.id;
      }

      case 'updateTask': {
        const { id, ...patch } = tool.args;
        this.taskManager.update(id, patch);
        return 'ok';
      }

      case 'deleteTask': {
        this.taskManager.remove(tool.args.id);
        return 'ok';
      }

      case 'setFocus': {
        this.setFocusedTask(tool.args.taskId);
        return 'ok';
      }

      case 'flagBlocker': {
        const { taskId, reason } = tool.args;
        this.taskManager.update(taskId, { status: 'blocked', agentNotes: `Blocked: ${reason}` });
        this.notifyDashboard({ type: 'toast', text: `Blocker flagged: ${reason}`, style: 'warning' });
        return 'ok';
      }

      case 'notify': {
        const { message, severity } = tool.args;
        if (severity === 'error') vscode.window.showErrorMessage(`💓 ${message}`);
        else if (severity === 'warning') vscode.window.showWarningMessage(`💓 ${message}`);
        else vscode.window.showInformationMessage(`💓 ${message}`);
        return 'ok';
      }

      case 'openFile': {
        const { path: filePath, line } = tool.args;
        const resolved = wfRoot ? path.resolve(wfRoot, filePath) : filePath;
        try {
          const doc = await vscode.workspace.openTextDocument(resolved);
          const editor = await vscode.window.showTextDocument(doc);
          if (line) {
            const pos = new vscode.Position(line - 1, 0);
            editor.selection = new vscode.Selection(pos, pos);
            editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
          }
        } catch (e) { return `error: ${e}`; }
        return 'ok';
      }

      case 'insertDiagnostic': {
        const { file: filePath, line, message } = tool.args;
        const resolved = wfRoot ? path.resolve(wfRoot, filePath) : filePath;
        try {
          const doc = await vscode.workspace.openTextDocument(resolved);
          const edit = new vscode.WorkspaceEdit();
          const indent = doc.lineAt(Math.max(0, line - 1)).text.match(/^\s*/)?.[0] ?? '';
          const comment = `${indent}// 💓 AGENT: ${message}\n`;
          edit.insert(doc.uri, new vscode.Position(Math.max(0, line - 1), 0), comment);
          await vscode.workspace.applyEdit(edit);
        } catch (e) { return `error: ${e}`; }
        return 'ok';
      }

      case 'scheduleNextBeat': {
        this.setNextBeatDelay(tool.args.delaySeconds * 1000);
        return 'ok';
      }

      case 'requestInput': {
        const { prompt, options } = tool.args;
        if (options && options.length > 0) {
          const pick = await vscode.window.showQuickPick(options, { title: `💓 Agent: ${prompt}` });
          return pick ?? 'cancelled';
        } else {
          const input = await vscode.window.showInputBox({ prompt: `💓 Agent: ${prompt}` });
          return input ?? 'cancelled';
        }
      }

      case 'runGit': {
        const { command } = tool.args;
        const allowed = /^git\s+(status|log|diff|show|blame|branch|tag|stash list|ls-files)/;
        if (!allowed.test(command.trim())) return 'error: command not whitelisted';
        return await runShell(command, wfRoot ?? undefined);
      }

      case 'spawnAgent': {
        const { prompt, mode = 'composer' } = tool.args;
        await this.spawnCursorAgent(prompt, mode);
        return 'ok';
      }

      case 'setDirective': {
        return 'ok'; // directive captured from response envelope
      }

      case 'checkpoint': {
        const { summary } = tool.args;
        const tasks = this.taskManager.getAll().map(t => ({ id: t.id, title: t.title, status: t.status }));
        this.directiveStore.addCheckpoint({ summary, timestamp: Date.now(), beatNumber, taskSnapshot: tasks });
        this.notifyDashboard({ type: 'toast', text: `Checkpoint: ${summary}`, style: 'success' });
        return 'ok';
      }

      case 'setMode': {
        this.setMode(tool.args.mode);
        return 'ok';
      }

      // ── Parallel agent tools ────────────────────────────────────────────────

      case 'spawnParallelAgents': {
        const { agents: specs, strategy } = tool.args;
        if (!specs || specs.length === 0) return 'error: no agents specified';

        const maxAgents = getConfig().get<number>('orchestrator.maxParallelAgents', MAX_PARALLEL_AGENTS);
        const currentRunning = this.agentPool.getRunning().length;
        const slotsAvailable = maxAgents - currentRunning;

        if (specs.length > slotsAvailable) {
          return `error: requested ${specs.length} agents but only ${slotsAvailable} slots available (max ${maxAgents}, ${currentRunning} running)`;
        }

        // Validate intra-batch conflicts before any spawn attempt
        const batchIds = specs.map((s, i) => ({ id: `batch-${i}`, patterns: s.fileScope }));
        const batchConflicts = this.agentPool.registry.checkBatchConflicts(batchIds);
        if (batchConflicts.length > 0) {
          const desc = batchConflicts.map(c =>
            `agents #${c.a.replace('batch-', '')} and #${c.b.replace('batch-', '')} conflict on: ${c.patterns.join(', ')}`
          ).join('; ');
          return `error: intra-batch scope conflicts — ${desc}`;
        }

        if (strategy) {
          this.log.info(`[parallel] Strategy: ${strategy}`);
        }

        const results: string[] = [];
        const spawned: AgentInstance[] = [];

        for (const spec of specs) {
          try {
            const agent = await this.agentPool.spawn(spec, beatNumber, async (a) => {
              const fullPrompt = this.buildParallelAgentPrompt(a, specs, strategy);
              await this.spawnCursorAgent(fullPrompt, a.mode);
            });
            spawned.push(agent);
            results.push(`✓ ${agent.id} "${agent.title}" (scope: ${agent.fileScope.join(', ')})`);
          } catch (err) {
            results.push(`✗ "${spec.title}": ${err}`);
          }
        }

        if (spawned.length > 0) {
          this.notifyDashboard({
            type: 'toast',
            text: `Spawned ${spawned.length} parallel agent(s): ${spawned.map(a => a.title).join(', ')}`,
            style: 'success',
          });
          this.notifyDashboard({ type: 'agentsUpdate', agents: this.agentPool.getAll() });
        }

        return results.join('\n');
      }

      case 'markAgentComplete': {
        const { agentId, notes } = tool.args;
        const ok = this.agentPool.complete(agentId, notes);
        if (!ok) return `error: agent ${agentId} not found`;
        const agent = this.agentPool.getById(agentId);
        this.notifyDashboard({ type: 'toast', text: `Agent completed: "${agent?.title ?? agentId}"`, style: 'success' });
        this.notifyDashboard({ type: 'agentsUpdate', agents: this.agentPool.getAll() });
        return 'ok';
      }

      case 'cancelAgent': {
        const { agentId, reason } = tool.args;
        const ok = this.agentPool.cancel(agentId, reason);
        if (!ok) return `error: agent ${agentId} not found`;
        const agent = this.agentPool.getById(agentId);
        this.notifyDashboard({ type: 'toast', text: `Agent cancelled: "${agent?.title ?? agentId}"`, style: 'warning' });
        this.notifyDashboard({ type: 'agentsUpdate', agents: this.agentPool.getAll() });
        return 'ok';
      }

      case 'checkAgentConflict': {
        const { fileScopes } = tool.args;
        const specIds = fileScopes.map((patterns, i) => ({ id: `check-${i}`, patterns }));

        // Check against each other
        const batchConflicts = this.agentPool.registry.checkBatchConflicts(specIds);
        // Check each against existing locks
        const existingConflicts: string[] = [];
        for (const spec of specIds) {
          const c = this.agentPool.registry.checkConflict(spec.patterns);
          if (c.conflict) {
            existingConflicts.push(`scope[${spec.id}] conflicts with running agents: ${c.conflictingAgentIds.join(', ')}`);
          }
        }

        const allClear = batchConflicts.length === 0 && existingConflicts.length === 0;
        return allClear
          ? 'clear: no conflicts detected — safe to spawn'
          : `conflicts: ${[...batchConflicts.map(c => `${c.a} ↔ ${c.b}: ${c.patterns.join(', ')}`), ...existingConflicts].join('; ')}`;
      }

      default:
        return 'unknown tool';
    }
  }

  /**
   * Build a rich prompt for a parallel agent that includes scope contract,
   * context about sibling agents, and the original task prompt.
   */
  private buildParallelAgentPrompt(
    agent: AgentInstance,
    allSpecs: ParallelAgentSpec[],
    strategy?: string,
  ): string {
    const siblings = allSpecs.filter(s => s.title !== agent.title);
    const lines: string[] = [
      `# ${agent.title}`,
      '',
      '## 🔒 SCOPE CONTRACT (CRITICAL — do NOT violate this)',
      'You are operating as one of several parallel agents. To prevent conflicts, you MUST:',
      '- **ONLY create or edit files matching your assigned scope patterns below**',
      '- **NEVER touch files outside your scope** — other agents own those files',
      '- If you need something from another module, import it — do not edit it',
      '',
      '### Your file scope:',
      ...agent.fileScope.map(p => `  - \`${p}\``),
      '',
    ];

    if (siblings.length > 0) {
      lines.push('### Sibling agents working in parallel:');
      for (const s of siblings) {
        lines.push(`  - **${s.title}** → \`${s.fileScope.join('`, `')}\``);
      }
      lines.push('');
      lines.push('> Assume sibling agents are implementing their modules simultaneously.');
      lines.push('> Write your code to the agreed interfaces — do not implement their logic.');
      lines.push('');
    }

    if (strategy) {
      lines.push(`## Overall strategy`, strategy, '');
    }

    lines.push('## Your task', agent.prompt, '');
    lines.push(
      '---',
      `*Agent ID: ${agent.id} · Spawned at beat #${agent.beatNumber}*`,
      '*When you finish, notify the Heartbeat orchestrator (use "mark complete" in the Agents panel).*',
    );

    return lines.join('\n');
  }

  private async spawnCursorAgent(prompt: string, mode: 'composer' | 'chat') {
    const commands = mode === 'composer'
      ? ['composer.startComposerPrompt', 'aichat.newchataction']
      : ['workbench.action.chat.open', 'aichat.newchataction'];

    for (const cmd of commands) {
      try {
        await vscode.commands.executeCommand(cmd, mode === 'chat' ? { query: prompt } : prompt);
        return;
      } catch { /* try next */ }
    }
    // Clipboard fallback
    await vscode.env.clipboard.writeText(prompt);
    const action = await vscode.window.showInformationMessage(
      '💓 Agent prompt ready — paste into Cursor chat (⌘V)',
      'Open Chat', 'Show Prompt'
    );
    if (action === 'Open Chat') {
      for (const cmd of ['workbench.action.chat.open', 'aichat.newchataction']) {
        try { await vscode.commands.executeCommand(cmd); break; } catch { }
      }
    } else if (action === 'Show Prompt') {
      const doc = await vscode.workspace.openTextDocument({ content: prompt, language: 'markdown' });
      vscode.window.showTextDocument(doc, { preview: true, viewColumn: vscode.ViewColumn.Beside });
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//  Logger
// ═══════════════════════════════════════════════════════════════════════════════

export class Logger {
  constructor(private readonly channel: vscode.OutputChannel) {}
  info(msg: string)  { this.write('INFO',  msg); }
  error(msg: string) { this.write('ERROR', msg); }
  debug(msg: string) { if (getConfig().get('logLevel') === 'debug') this.write('DEBUG', msg); }
  private write(level: string, msg: string) {
    const lvl = getConfig().get<string>('logLevel', 'info');
    if (lvl === 'off') return;
    if (level === 'DEBUG' && lvl !== 'debug') return;
    this.channel.appendLine(`[${new Date().toISOString()}] [${level}] ${msg}`);
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//  AgentOrchestrator — the heartbeat loop + agent communication
// ═══════════════════════════════════════════════════════════════════════════════

export class AgentOrchestrator {
  private mode: OrchestratorMode = 'paused';
  private beatNumber = 0;
  private nextBeatMs = DEFAULT_BEAT_INTERVAL_MS;
  private beatTimer: ReturnType<typeof setTimeout> | null = null;
  private isBeating = false;
  private focusedTaskId: string | null = null;
  private readonly sessionId = generateSessionId();

  readonly onModeChange = new vscode.EventEmitter<OrchestratorMode>();
  readonly onBeatStart  = new vscode.EventEmitter<number>();
  readonly onBeatEnd    = new vscode.EventEmitter<{ beatNumber: number; directive: Directive | null }>();
  readonly onToolResult = new vscode.EventEmitter<{ tool: string; result: string }>();

  constructor(
    private readonly taskManager: TaskManager,
    private readonly directiveStore: DirectiveStore,
    private readonly contextBuilder: BeatContextBuilder,
    private readonly toolExecutor: ToolExecutor,
    private readonly agentPool: ParallelAgentPool,
    private readonly stats: SessionStats,
    private readonly notifyDashboard: (msg: object) => void,
    private readonly log: Logger,
  ) {
    const savedMode = getConfig().get<OrchestratorMode>('orchestrator.mode', 'paused');
    if (savedMode !== 'paused') this.setMode(savedMode);

    // When agents change, shorten next beat if agents are active
    agentPool.onDidChange.event(() => {
      const running = agentPool.getRunning().length;
      if (running > 0 && this.nextBeatMs > 60_000) {
        this.scheduleNextBeat(Math.min(this.nextBeatMs, 45_000));
      }
    });
  }

  getMode()            { return this.mode; }
  getBeatNumber()      { return this.beatNumber; }
  getFocusedTaskId()   { return this.focusedTaskId; }
  getNextBeatMs()      { return this.nextBeatMs; }
  getSessionId()       { return this.sessionId; }

  setMode(mode: OrchestratorMode) {
    this.mode = mode;
    this.log.info(`Orchestrator mode → ${mode}`);
    this.onModeChange.fire(mode);
    this.notifyDashboard({ type: 'modeChange', mode });
    vscode.workspace.getConfiguration().update('heartbeat.orchestrator.mode', mode, vscode.ConfigurationTarget.Workspace);

    if (mode === 'paused') {
      this.cancelNextBeat();
    } else {
      this.scheduleNextBeat(this.nextBeatMs);
    }
  }

  setFocusedTask(id: string | null) {
    this.focusedTaskId = id;
    this.notifyDashboard({ type: 'focusChange', focusedTaskId: id });
  }

  async triggerBeat(reason = 'manual') {
    this.log.info(`Beat triggered: ${reason}`);
    this.cancelNextBeat();
    await this.runBeat();
  }

  dispose() { this.cancelNextBeat(); }

  // ── Private beat loop ──────────────────────────────────────────────────────

  private cancelNextBeat() {
    if (this.beatTimer) { clearTimeout(this.beatTimer); this.beatTimer = null; }
  }

  private scheduleNextBeat(ms: number) {
    this.cancelNextBeat();
    if (this.mode === 'paused') return;
    this.nextBeatMs = ms;
    this.beatTimer = setTimeout(() => this.runBeat(), ms);
    this.notifyDashboard({ type: 'nextBeat', delayMs: ms, scheduledAt: Date.now() });
  }

  private async runBeat() {
    if (this.isBeating) return;
    this.isBeating = true;
    this.beatNumber++;
    const beat = this.beatNumber;

    this.log.info(`Beat #${beat} starting (mode: ${this.mode}, running agents: ${this.agentPool.getRunning().length})`);
    this.onBeatStart.fire(beat);
    this.notifyDashboard({ type: 'beatStart', beatNumber: beat });

    let directive: Directive | null = null;
    try {
      const wfRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? null;
      const ctx = await this.contextBuilder.build(
        this.sessionId, beat, this.mode,
        this.taskManager, this.directiveStore, this.agentPool,
        this.stats, Date.now(), this.focusedTaskId,
      );

      let response: AgentBeatResponse | null = null;

      if (this.mode === 'autonomous') {
        response = await this.callAnthropicAPI(ctx);
      } else if (this.mode === 'composer') {
        response = await this.callViaComposer(ctx);
      }

      if (response) {
        directive = await this.processResponse(response, beat, wfRoot);
      }

    } catch (err) {
      this.log.error(`Beat #${beat} error: ${err}`);
    } finally {
      this.isBeating = false;
      this.onBeatEnd.fire({ beatNumber: beat, directive });
      this.notifyDashboard({ type: 'beatEnd', beatNumber: beat, directive });
      this.stats.beatsProcessed++;
      if (this.mode !== 'paused') {
        this.scheduleNextBeat(this.nextBeatMs);
      }
    }
  }

  private async processResponse(response: AgentBeatResponse, beat: number, wfRoot: string | null): Promise<Directive | null> {
    this.log.info(`Response: ${response.directive} [${response.urgency}]`);
    const executedTools: string[] = [];

    for (const tool of response.tools ?? []) {
      try {
        if (tool.name === 'scheduleNextBeat') {
          this.nextBeatMs = tool.args.delaySeconds * 1000;
          this.log.info(`Next beat in ${tool.args.delaySeconds}s: ${tool.args.reason}`);
          executedTools.push(`scheduleNextBeat(${tool.args.delaySeconds}s)`);
          continue;
        }
        if (tool.name === 'setDirective') {
          executedTools.push('setDirective');
          continue;
        }
        if (tool.name === 'setMode') {
          this.setMode(tool.args.mode);
          executedTools.push(`setMode(${tool.args.mode})`);
          continue;
        }

        const result = await this.toolExecutor.execute(tool, beat, wfRoot);
        executedTools.push(`${tool.name}→${result.slice(0, 30)}`);
        this.onToolResult.fire({ tool: tool.name, result });
      } catch (e) {
        this.log.error(`Tool ${tool.name} failed: ${e}`);
      }
    }

    return this.directiveStore.addDirective({
      text: response.directive,
      urgency: response.urgency,
      reasoning: response.reasoning,
      beatNumber: beat,
      timestamp: Date.now(),
      toolsExecuted: executedTools,
      source: 'orchestrator',
    });
  }

  private async callAnthropicAPI(ctx: BeatContext): Promise<AgentBeatResponse | null> {
    const apiKey = getConfig().get<string>('orchestrator.anthropicApiKey', '');
    if (!apiKey) {
      this.log.error('Autonomous mode requires heartbeat.orchestrator.anthropicApiKey');
      this.notifyDashboard({ type: 'toast', text: 'Set orchestrator.anthropicApiKey for autonomous mode', style: 'error' });
      return this.buildFallbackResponse(ctx);
    }

    const model = getConfig().get<string>('orchestrator.model', 'claude-opus-4-6');

    try {
      const { status, body } = await makePostRequest(
        'https://api.anthropic.com/v1/messages',
        {
          model,
          max_tokens: 2048,
          system: SYSTEM_PROMPT,
          messages: [{
            role: 'user',
            content: `Beat context:\n\`\`\`json\n${JSON.stringify(ctx, null, 2)}\n\`\`\`\n\nRespond with the JSON envelope only.`,
          }],
        },
        {
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
          'User-Agent': `cursor-heartbeat/${EXT_VERSION}`,
        }
      );

      if (status < 200 || status >= 300) {
        this.log.error(`Anthropic API error ${status}: ${body.slice(0, 200)}`);
        return this.buildFallbackResponse(ctx);
      }

      const data = JSON.parse(body);
      const text = data.content?.map((c: { type: string; text?: string }) => c.type === 'text' ? c.text : '').join('') ?? '';
      const clean = text.replace(/```json|```/g, '').trim();
      return JSON.parse(clean) as AgentBeatResponse;

    } catch (e) {
      this.log.error(`Anthropic call failed: ${e}`);
      return this.buildFallbackResponse(ctx);
    }
  }

  private async callViaComposer(ctx: BeatContext): Promise<AgentBeatResponse | null> {
    const activeTasks = ctx.tasks.filter(t => t.status !== 'done');
    const runningAgents = ctx.activeAgents;

    const lines: string[] = [
      '> **Heartbeat Orchestrator — Beat #' + ctx.beatNumber + '**',
      '',
      `**Project:** ${ctx.project ?? '?'} · **Branch:** ${ctx.branch ?? '?'} · **Idle:** ${Math.floor(ctx.idleSeconds / 60)}m`,
      `**File:** \`${ctx.currentFileRelative ?? ctx.currentFile ?? '—'}\``,
      '',
    ];

    if (ctx.gitStatus) {
      lines.push('**Git status:**', '```', ctx.gitStatus.slice(0, 300), '```', '');
    }

    if (activeTasks.length > 0) {
      lines.push('**Active tasks:**');
      for (const t of activeTasks) {
        const stale = Math.floor((Date.now() - t.updatedAt) / 60_000);
        lines.push(`- [${t.status}] **${t.title}**${t.agentNotes ? ` — ${t.agentNotes}` : ''}${stale > 15 ? ` *(stalled ${stale}m)*` : ''}`);
      }
      lines.push('');
    }

    if (runningAgents.length > 0) {
      lines.push(`**Parallel agents running (${runningAgents.length}):**`);
      for (const a of runningAgents) {
        const elapsed = Math.floor((Date.now() - a.spawnedAt) / 60_000);
        lines.push(`- 🤖 **${a.title}** [${a.id}] · scope: \`${a.fileScope.join('`, `')}\` · running ${elapsed}m`);
      }
      lines.push('');
    }

    if (ctx.previousDirective) {
      lines.push(`**Previous directive:** ${ctx.previousDirective.text}`, '');
    }

    const custom = getConfig().get<string>('orchestrator.composerInstruction', '').trim();
    lines.push(custom || [
      'Review the above context.',
      runningAgents.length > 0
        ? `${runningAgents.length} parallel agent(s) are running — check if any should be marked complete.`
        : 'Could any pending tasks be parallelized across multiple independent modules?',
      'Update tasks and suggest next steps.',
    ].join(' '));

    const prompt = lines.join('\n');

    for (const cmd of ['composer.startComposerPrompt', 'aichat.newchataction']) {
      try {
        await vscode.commands.executeCommand(cmd, cmd === 'aichat.newchataction' ? { query: prompt } : prompt);
        break;
      } catch { }
    }

    return {
      directive: `Composer beat #${ctx.beatNumber} fired${runningAgents.length > 0 ? ` (${runningAgents.length} agents active)` : ''}`,
      urgency: 'low',
      reasoning: 'Context sent to Cursor composer for interactive orchestration',
      tools: [
        { name: 'scheduleNextBeat', args: { delaySeconds: runningAgents.length > 0 ? 45 : getConfig().get<number>('intervalSeconds', 120), reason: runningAgents.length > 0 ? 'Agents running — check more frequently' : 'Standard composer interval' } },
      ],
    };
  }

  private buildFallbackResponse(ctx: BeatContext): AgentBeatResponse {
    const stalled = ctx.tasks.filter(t => t.status !== 'done' && Date.now() - t.updatedAt > 30 * 60_000);
    const runningAgents = ctx.activeAgents?.length ?? 0;
    const directive = runningAgents > 0
      ? `Monitoring ${runningAgents} parallel agent(s)`
      : stalled.length > 0
      ? `${stalled.length} task(s) stalled — review needed`
      : ctx.tasks.filter(t => t.status !== 'done').length > 0
      ? `Working on ${ctx.tasks.find(t => t.status === 'in-progress')?.title ?? 'active tasks'}`
      : 'No active tasks';
    return {
      directive,
      urgency: runningAgents > 0 ? 'medium' : stalled.length > 0 ? 'medium' : 'low',
      reasoning: 'Fallback — no API available',
      tools: [
        { name: 'scheduleNextBeat', args: { delaySeconds: runningAgents > 0 ? 45 : 120, reason: runningAgents > 0 ? 'Agents active' : 'Default interval' } },
      ],
    };
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//  HeartbeatSyncer
// ═══════════════════════════════════════════════════════════════════════════════

interface HeartbeatPayload {
  timestamp: number; editor: string; editorVersion: string; extensionVersion: string;
  os: string; hostname: string | null; project: string | null; branch: string | null;
  file: string | null; fileRelative: string | null; language: string | null;
  lineCount: number | null; cursorLine: number | null; cursorCol: number | null;
  isWrite: boolean; sessionId: string; activeTasks: number; beatNumber: number;
  currentDirective: string | null; activeAgents: number;
}

interface QueuedHeartbeat extends HeartbeatPayload { retries: number; }

class HeartbeatSyncer {
  private queue: QueuedHeartbeat[] = [];
  private isFlushing = false;
  syncState: 'idle'|'ok'|'error'|'syncing'|'unconfigured' = 'idle';
  lastHeartbeatTime = 0;

  constructor(private readonly log: Logger) {}

  enqueue(payload: HeartbeatPayload) {
    if (this.queue.length >= MAX_QUEUE_SIZE) this.queue.shift();
    this.queue.push({ ...payload, retries: 0 });
  }

  async flush(stats: SessionStats): Promise<void> {
    if (this.isFlushing || this.queue.length === 0) return;
    const endpoint = getConfig().get<string>('apiEndpoint', '');
    const apiKey = getConfig().get<string>('apiKey', '');
    if (!endpoint || endpoint.includes('your-server.com')) { this.syncState = 'unconfigured'; return; }

    this.isFlushing = true;
    const toSend = [...this.queue];
    this.queue = [];
    this.syncState = 'syncing';
    const failed: QueuedHeartbeat[] = [];

    for (const hb of toSend) {
      try {
        const { status } = await makePostRequest(endpoint, hb, apiKey ? { Authorization: `Bearer ${apiKey}`, 'User-Agent': `cursor-heartbeat/${EXT_VERSION}` } : { 'User-Agent': `cursor-heartbeat/${EXT_VERSION}` });
        if (status >= 200 && status < 300) {
          stats.heartbeatsSent++;
          this.lastHeartbeatTime = Date.now();
        } else if (hb.retries < MAX_RETRIES) {
          failed.push({ ...hb, retries: hb.retries + 1 });
        }
      } catch {
        if (hb.retries < MAX_RETRIES) failed.push({ ...hb, retries: hb.retries + 1 });
      }
    }
    if (failed.length) setTimeout(() => { this.queue = [...failed, ...this.queue].slice(0, MAX_QUEUE_SIZE); }, RETRY_DELAY_MS);
    this.isFlushing = false;
    this.syncState = failed.length ? 'error' : 'ok';
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//  HeartbeatManager
// ═══════════════════════════════════════════════════════════════════════════════

export class HeartbeatManager {
  private readonly sessionId = generateSessionId();
  private lastActivityTime = Date.now();
  private lastFilePath: string | null = null;
  private lastHeartbeatTime = 0;
  private timers: ReturnType<typeof setInterval>[] = [];
  private readonly syncer: HeartbeatSyncer;

  constructor(
    private readonly statusBar: vscode.StatusBarItem,
    private readonly orchestrator: AgentOrchestrator,
    private readonly taskManager: TaskManager,
    private readonly agentPool: ParallelAgentPool,
    private readonly contextBuilder: BeatContextBuilder,
    readonly stats: SessionStats,
    private readonly log: Logger,
    private readonly refreshDashboard: () => void,
  ) {
    this.syncer = new HeartbeatSyncer(log);
    this.timers.push(setInterval(() => this.syncer.flush(stats).then(() => this.updateStatusBar()), 30_000));
    this.timers.push(setInterval(() => this.updateStatusBar(), 5_000));
    this.updateStatusBar();

    orchestrator.onBeatStart.event(() => this.updateStatusBar());
    orchestrator.onBeatEnd.event(() => { this.updateStatusBar(); refreshDashboard(); });
    orchestrator.onModeChange.event(() => this.updateStatusBar());
    taskManager.onDidChange.event(() => this.updateStatusBar());
    agentPool.onDidChange.event(() => this.updateStatusBar());
  }

  handleActivity(editor: vscode.TextEditor | undefined, isWrite = false) {
    if (!getConfig().get<boolean>('enabled', true)) return;
    this.lastActivityTime = Date.now();
    if (!editor) return;
    const doc = editor.document;
    if (doc.uri.scheme !== 'file') return;
    const fp = doc.uri.fsPath;
    if (isExcluded(fp)) return;

    this.stats.filesEdited.add(fp);
    if (isWrite) this.stats.saveCount++;
    this.contextBuilder.trackEdit(fp, doc.languageId, isWrite, doc.lineCount);

    const now = Date.now();
    const intervalMs = (getConfig().get<number>('intervalSeconds', 120)) * 1000;
    const fileChanged = fp !== this.lastFilePath;
    const elapsed = now - this.lastHeartbeatTime >= intervalMs;

    if (isWrite || fileChanged || elapsed) {
      const wf = vscode.workspace.getWorkspaceFolder(doc.uri);
      const wfRoot = wf?.uri.fsPath ?? null;

      // Warn if the developer is editing a file owned by a running agent
      const relPath = wfRoot ? path.relative(wfRoot, fp).replace(/\\/g, '/') : fp;
      const owner = this.agentPool.registry.getOwner(relPath);
      if (owner) {
        const ownerAgent = this.agentPool.getById(owner);
        if (ownerAgent) {
          this.log.info(`[scope-warn] Editing "${relPath}" which is in agent "${ownerAgent.title}" scope`);
        }
      }

      const payload: HeartbeatPayload = {
        timestamp: now, editor: 'Cursor', editorVersion: vscode.version, extensionVersion: EXT_VERSION,
        os: process.platform, hostname: (() => { try { return os.hostname(); } catch { return null; } })(),
        project: wf?.name ?? null, branch: null,
        file: fp, fileRelative: wfRoot ? path.relative(wfRoot, fp) : null,
        language: doc.languageId, lineCount: doc.lineCount,
        cursorLine: editor.selection.active.line + 1, cursorCol: editor.selection.active.character + 1,
        isWrite, sessionId: this.sessionId,
        activeTasks: this.taskManager.getActive().length,
        beatNumber: this.orchestrator.getBeatNumber(),
        currentDirective: this.orchestrator['directiveStore']?.getCurrent()?.text ?? null,
        activeAgents: this.agentPool.getRunning().length,
      };
      this.syncer.enqueue(payload);
      this.lastHeartbeatTime = now;
      this.lastFilePath = fp;
    }
  }

  getState() {
    return {
      lastHeartbeat: this.syncer.lastHeartbeatTime,
      syncState: this.syncer.syncState,
      mode: this.orchestrator.getMode(),
      beatNumber: this.orchestrator.getBeatNumber(),
      nextBeatMs: this.orchestrator.getNextBeatMs(),
      activeAgents: this.agentPool.getRunning().length,
    };
  }

  showStatus() {
    const d = this.orchestrator['directiveStore']?.getCurrent();
    const agents = this.agentPool.getRunning().length;
    const msg = d
      ? `💓 ${d.text} [${d.urgency}]${agents > 0 ? ` · ${agents} agent(s) running` : ''}`
      : '💓 No active directive';
    vscode.window.showInformationMessage(msg);
  }

  dispose() { this.timers.forEach(t => clearInterval(t)); }

  private getAgentById(id: string) { return this.agentPool.getById(id); }

  private updateStatusBar() {
    const mode = this.orchestrator.getMode();
    const active = this.taskManager.getActive().length;
    const directive = this.orchestrator['directiveStore']?.getCurrent();
    const runningAgents = this.agentPool.getRunning().length;
    const urgencyColor: Record<Urgency, string> = { low: '', medium: '', high: '$(warning)', critical: '$(error)' };

    const modeIcon: Record<OrchestratorMode, string> = {
      autonomous: '$(zap)',
      composer: '$(comment-discussion)',
      paused: '$(debug-pause)',
    };

    const syncIcon: Record<typeof this.syncer.syncState, string> = {
      idle: '$(pulse)', ok: '$(check)', error: '$(warning)',
      syncing: '$(sync~spin)', unconfigured: '$(gear)',
    };

    const urgIcon = directive ? (urgencyColor[directive.urgency] || '') : '';
    const agentsBadge = runningAgents > 0 ? ` $(server-process)${runningAgents}` : '';
    this.statusBar.text = `${modeIcon[mode]} ${syncIcon[this.syncer.syncState]}${active > 0 ? ` ${active}` : ''}${agentsBadge}${urgIcon ? ' ' + urgIcon : ''}`;
    this.statusBar.tooltip = directive
      ? `💓 ${directive.text}\nMode: ${mode} · Tasks: ${active} · Agents: ${runningAgents}`
      : `💓 Heartbeat · Mode: ${mode} · Tasks: ${active} · Agents: ${runningAgents}`;
    this.statusBar.show();
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//  Dashboard
// ═══════════════════════════════════════════════════════════════════════════════

export class Dashboard {
  private panel: vscode.WebviewPanel | undefined;
  private readonly subs: vscode.Disposable[] = [];
  private refreshTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly taskManager: TaskManager,
    private readonly directiveStore: DirectiveStore,
    private readonly orchestrator: AgentOrchestrator,
    private readonly agentPool: ParallelAgentPool,
    private readonly stats: SessionStats,
    private readonly getManagerState: () => ReturnType<HeartbeatManager['getState']>,
  ) {
    taskManager.onDidChange.event(() => this.push());
    directiveStore.onDidChange.event(() => this.push());
    orchestrator.onModeChange.event(() => this.push());
    orchestrator.onBeatStart.event(() => this.push());
    orchestrator.onBeatEnd.event(() => this.push());
    agentPool.onDidChange.event(() => this.push());
  }

  open() {
    if (this.panel) { this.panel.reveal(); return; }
    this.panel = vscode.window.createWebviewPanel(
      'heartbeat.dashboard', '💓 Heartbeat', vscode.ViewColumn.Beside,
      { enableScripts: true, retainContextWhenHidden: true }
    );
    this.panel.webview.html = this.buildHtml();
    this.panel.onDidDispose(() => {
      this.panel = undefined;
      if (this.refreshTimer) clearInterval(this.refreshTimer);
    }, null, this.subs);
    this.panel.webview.onDidReceiveMessage(msg => this.handleMessage(msg), null, this.subs);
    this.refreshTimer = setInterval(() => this.push(), 4_000);
    setTimeout(() => this.push(), 200);
  }

  send(msg: object) { this.panel?.webview.postMessage(msg); }

  private push() {
    if (!this.panel) return;
    const state = this.getManagerState();
    const directive = this.directiveStore.getCurrent();
    const secondsUntilBeat = Math.max(0, Math.round(this.orchestrator.getNextBeatMs() / 1000));
    this.panel.webview.postMessage({
      type: 'state',
      ...state,
      tasks: this.taskManager.getAll(),
      directives: this.directiveStore.getRecent(20),
      checkpoints: this.directiveStore.getCheckpoints(),
      currentDirective: directive,
      focusedTaskId: this.orchestrator.getFocusedTaskId(),
      mode: this.orchestrator.getMode(),
      beatNumber: this.orchestrator.getBeatNumber(),
      secondsUntilBeat,
      agents: this.agentPool.getAll(),
      lockedScopes: this.agentPool.registry.getAllLocks(),
      stats: {
        files: this.stats.filesEdited.size,
        saves: this.stats.saveCount,
        heartbeats: this.stats.heartbeatsSent,
        beats: this.stats.beatsProcessed,
        session: formatDuration(Date.now() - this.stats.sessionStart),
        activeAgents: this.agentPool.getRunning().length,
      },
    });
  }

  private async handleMessage(msg: { type: string; [k: string]: unknown }) {
    const wf = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? null;
    switch (msg.type) {
      case 'setMode':         this.orchestrator.setMode(msg.mode as OrchestratorMode); break;
      case 'triggerBeat':     await this.orchestrator.triggerBeat('user'); break;
      case 'setFocus':        this.orchestrator.setFocusedTask(msg.taskId as string | null); break;
      case 'addTask':         this.taskManager.add(msg.title as string, { notes: msg.notes as string | undefined, file: msg.file as string | undefined, priority: msg.priority as 'low'|'medium'|'high' | undefined }); break;
      case 'updateTask':      this.taskManager.update(msg.id as string, msg.patch as Partial<Pick<Task,'title'|'status'|'notes'|'agentNotes'|'priority'>>); break;
      case 'deleteTask':      this.taskManager.remove(msg.id as string); break;
      case 'clearDone':       this.taskManager.clearDone(); break;
      case 'markAgentComplete': this.agentPool.complete(msg.agentId as string, msg.notes as string | undefined); break;
      case 'cancelAgent':     this.agentPool.cancel(msg.agentId as string, msg.reason as string | undefined); break;
      case 'clearCompletedFleet': this.agentPool.clearCompleted(); break;
      case 'spawnParallelAgents': {
        // Direct user-initiated spawn from dashboard
        const specs = msg.specs as ParallelAgentSpec[];
        if (specs?.length) {
          for (const spec of specs) {
            try {
              await this.agentPool.spawn(spec, this.orchestrator.getBeatNumber(), async (agent) => {
                const prompt = `# ${agent.title}\n\n**Scope:** ${agent.fileScope.join(', ')}\n\n${agent.prompt}`;
                for (const cmd of ['composer.startComposerPrompt', 'aichat.newchataction']) {
                  try { await vscode.commands.executeCommand(cmd, cmd.includes('aichat') ? { query: prompt } : prompt); break; } catch { }
                }
              });
            } catch (e) {
              vscode.window.showErrorMessage(`💓 Failed to spawn agent "${spec.title}": ${e}`);
            }
          }
        }
        break;
      }
      case 'spawnAgent': {
        const task = msg.taskId ? this.taskManager.getById(msg.taskId as string) : null;
        const prompt = task
          ? `I need help with: **${task.title}**\n\n${task.notes ? `Context: ${task.notes}\n\n` : ''}${task.agentNotes ? `Agent notes: ${task.agentNotes}\n\n` : ''}What are the concrete next steps?`
          : (msg.prompt as string ?? 'Review my current tasks and suggest next steps.');
        for (const cmd of ['composer.startComposerPrompt', 'aichat.newchataction']) {
          try { await vscode.commands.executeCommand(cmd, cmd.includes('aichat') ? { query: prompt } : prompt); break; } catch { }
        }
        break;
      }
      case 'openSettings': vscode.commands.executeCommand('workbench.action.openSettings', 'heartbeat'); break;
    }
  }

  dispose() {
    this.subs.forEach(d => d.dispose());
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    this.panel?.dispose();
  }

  // ── HTML ───────────────────────────────────────────────────────────────────

  private buildHtml(): string {
    return buildHtml();
  }

}

// ═══════════════════════════════════════════════════════════════════════════════
//  Task tree sidebar
// ═══════════════════════════════════════════════════════════════════════════════

class TaskTreeItem extends vscode.TreeItem {
  constructor(public readonly task: Task, focusedId: string | null) {
    super(task.title, vscode.TreeItemCollapsibleState.None);
    const icons: Record<TaskStatus, string> = { todo: 'circle-outline', 'in-progress': 'sync', blocked: 'error', done: 'pass-filled' };
    const colors: Record<TaskStatus, string> = { todo: 'charts.foreground', 'in-progress': 'charts.blue', blocked: 'charts.red', done: 'charts.green' };
    this.iconPath = new vscode.ThemeIcon(icons[task.status], new vscode.ThemeColor(colors[task.status]));
    this.description = [
      task.id === focusedId ? '📌' : '',
      task.status === 'done' ? '✓' : timeSince(task.updatedAt),
    ].filter(Boolean).join(' ');
    this.tooltip = new vscode.MarkdownString(
      `**${task.title}**\n\nStatus: \`${task.status}\` · Priority: \`${task.priority}\`\n\n${task.agentNotes ? `🤖 ${task.agentNotes}\n\n` : ''}${task.notes ? task.notes : ''}`
    );
    this.contextValue = `task-${task.status}`;
    this.command = { command: 'heartbeat.openDashboard', title: 'Open Dashboard', arguments: [] };
  }
}

class TaskTreeProvider implements vscode.TreeDataProvider<TaskTreeItem> {
  private readonly _change = new vscode.EventEmitter<undefined>();
  readonly onDidChangeTreeData = this._change.event;
  private focusedTaskId: string | null = null;

  constructor(
    private readonly tasks: TaskManager,
    private readonly orchestrator: AgentOrchestrator,
    private readonly agentPool: ParallelAgentPool,
  ) {
    tasks.onDidChange.event(() => this._change.fire(undefined));
    orchestrator.onBeatEnd.event(() => { this.focusedTaskId = orchestrator.getFocusedTaskId(); this._change.fire(undefined); });
    orchestrator.onModeChange.event(() => this._change.fire(undefined));
    agentPool.onDidChange.event(() => this._change.fire(undefined));
  }

  getTreeItem(i: TaskTreeItem) { return i; }
  getChildren() {
    const order: TaskStatus[] = ['in-progress', 'blocked', 'todo', 'done'];
    return this.tasks.getAll()
      .sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status))
      .map(t => new TaskTreeItem(t, this.focusedTaskId));
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//  Extension lifecycle
// ═══════════════════════════════════════════════════════════════════════════════

let heartbeatManager: HeartbeatManager | undefined;
let orchestrator: AgentOrchestrator | undefined;
let dashboard: Dashboard | undefined;

export function activate(context: vscode.ExtensionContext) {
  const channel = vscode.window.createOutputChannel('Heartbeat Orchestrator');
  const log = new Logger(channel);
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBar.command = 'heartbeat.openDashboard';

  // ── Register commands FIRST (before any setup that might throw) ─────────────
  // Ensures commands exist even if activation throws later; handlers use module-level vars.

  context.subscriptions.push(
    vscode.commands.registerCommand('heartbeat.openDashboard',    () => { try { dashboard?.open(); } catch (e) { log.error(String(e)); vscode.window.showErrorMessage(`Heartbeat: ${e}`); } }),
    vscode.commands.registerCommand('heartbeat.showStatus',       () => { try { heartbeatManager?.showStatus(); } catch (e) { log.error(String(e)); } }),
    vscode.commands.registerCommand('heartbeat.configure',        () => vscode.commands.executeCommand('workbench.action.openSettings', 'heartbeat')),
    vscode.commands.registerCommand('heartbeat.triggerBeat',      () => { try { orchestrator?.triggerBeat('user'); } catch (e) { log.error(String(e)); } }),
    vscode.commands.registerCommand('heartbeat.setModeAutonomous', () => { try { orchestrator?.setMode('autonomous'); } catch (e) { log.error(String(e)); } }),
    vscode.commands.registerCommand('heartbeat.setModeComposer',   () => { try { orchestrator?.setMode('composer'); } catch (e) { log.error(String(e)); } }),
    vscode.commands.registerCommand('heartbeat.setModePaused',     () => { try { orchestrator?.setMode('paused'); } catch (e) { log.error(String(e)); } }),
    vscode.commands.registerCommand('heartbeat.agents.showPanel', () => { try { dashboard?.open(); } catch (e) { log.error(String(e)); } }),
  );

  // ── Core services ─────────────────────────────────────────────────────────

  try {
  const taskManager    = new TaskManager(context.workspaceState);
  const directiveStore = new DirectiveStore(context.workspaceState);
  const agentPool      = new ParallelAgentPool(context.workspaceState);
  const contextBuilder = new BeatContextBuilder();
  const stats: SessionStats = {
    filesEdited: new Set(), saveCount: 0, heartbeatsSent: 0,
    sessionStart: Date.now(), nudgesSent: 0, beatsProcessed: 0,
  };

  // ── Tool executor ─────────────────────────────────────────────────────────

  const toolExecutor = new ToolExecutor(
    taskManager,
    directiveStore,
    agentPool,
    id => { orchestrator?.setFocusedTask(id); },
    mode => { orchestrator?.setMode(mode); },
    ms => { /* nextBeatMs is set directly in orchestrator processResponse */ },
    msg => dashboard?.send(msg),
    log,
  );

  // ── Orchestrator ──────────────────────────────────────────────────────────

  orchestrator = new AgentOrchestrator(
    taskManager, directiveStore, contextBuilder, toolExecutor, agentPool,
    stats, msg => dashboard?.send(msg), log,
  );

  // ── Dashboard (needs orchestrator, created after it) ─────────────────────

  dashboard = new Dashboard(
    context, taskManager, directiveStore,
    orchestrator,
    agentPool, stats,
    () => heartbeatManager?.getState() ?? { lastHeartbeat: 0, syncState: 'idle', mode: 'paused', beatNumber: 0, nextBeatMs: 120_000, activeAgents: 0 },
  );

  // ── HeartbeatManager ──────────────────────────────────────────────────────

  heartbeatManager = new HeartbeatManager(
    statusBar, orchestrator, taskManager, agentPool, contextBuilder, stats, log,
    () => dashboard?.send({ type: 'refresh' }),
  );

  // ── Sidebar ───────────────────────────────────────────────────────────────

  const treeProvider = new TaskTreeProvider(taskManager, orchestrator, agentPool);
  context.subscriptions.push(
    vscode.window.createTreeView('heartbeat.tasks', { treeDataProvider: treeProvider })
  );
  // Keep welcome content context in sync
  const updateHasTasksContext = () => {
    vscode.commands.executeCommand('setContext', 'heartbeat.hasTasks', taskManager.getAll().length > 0);
  };
  taskManager.onDidChange.event(updateHasTasksContext);
  updateHasTasksContext();

  // ── Gutter decorations ────────────────────────────────────────────────────

  const gutterDecActive = vscode.window.createTextEditorDecorationType({
    gutterIconPath: vscode.Uri.parse(`data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='12' height='12'><circle cx='6' cy='6' r='4' fill='%2300e5ff' opacity='0.8'/></svg>`),
    gutterIconSize: 'contain',
  });
  const gutterDecFocused = vscode.window.createTextEditorDecorationType({
    gutterIconPath: vscode.Uri.parse(`data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='12' height='12'><circle cx='6' cy='6' r='5' fill='none' stroke='%2300e5ff' stroke-width='1.5'/><circle cx='6' cy='6' r='2' fill='%2300e5ff'/></svg>`),
    gutterIconSize: 'contain',
  });
  const gutterDecAgentScope = vscode.window.createTextEditorDecorationType({
    gutterIconPath: vscode.Uri.parse(`data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='12' height='12'><rect x='2' y='2' width='8' height='8' rx='2' fill='none' stroke='%23a060ff' stroke-width='1.5'/><circle cx='6' cy='6' r='1.5' fill='%23a060ff'/></svg>`),
    gutterIconSize: 'contain',
  });

  function updateGutter() {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    const fp = editor.document.uri.fsPath;
    const wfRoot = vscode.workspace.getWorkspaceFolder(editor.document.uri)?.uri.fsPath ?? null;
    const relPath = wfRoot ? path.relative(wfRoot, fp).replace(/\\/g, '/') : fp;

    const linked = taskManager.getActive().filter(t => t.file === fp);
    const focusedLinked = linked.filter(t => t.id === orchestrator?.getFocusedTaskId());
    const isInAgentScope = !!agentPool.registry.getOwner(relPath);

    editor.setDecorations(gutterDecFocused,    focusedLinked.length ? [new vscode.Range(0, 0, 0, 0)] : []);
    editor.setDecorations(gutterDecActive,     linked.length && !focusedLinked.length ? [new vscode.Range(0, 0, 0, 0)] : []);
    editor.setDecorations(gutterDecAgentScope, isInAgentScope && !focusedLinked.length ? [new vscode.Range(0, 0, 0, 0)] : []);
  }

  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(() => updateGutter()),
    taskManager.onDidChange.event(() => updateGutter()),
    orchestrator.onBeatEnd.event(() => updateGutter()),
    agentPool.onDidChange.event(() => updateGutter()),
  );

  // ── Editor listeners ──────────────────────────────────────────────────────

  context.subscriptions.push(
    vscode.workspace.onDidChangeTextDocument(e => {
      const ed = vscode.window.activeTextEditor;
      if (ed && ed.document === e.document) heartbeatManager?.handleActivity(ed, false);
    }),
    vscode.workspace.onDidSaveTextDocument(doc => {
      const ed = vscode.window.activeTextEditor;
      if (ed && ed.document === doc) heartbeatManager?.handleActivity(ed, true);
    }),
    vscode.window.onDidChangeActiveTextEditor(ed => heartbeatManager?.handleActivity(ed, false)),
    vscode.window.onDidChangeTextEditorSelection(e => heartbeatManager?.handleActivity(e.textEditor, false)),
  );

  // ── Commands (task-specific; need taskManager) ─────────────────────────────

  context.subscriptions.push(
    vscode.commands.registerCommand('heartbeat.task.add', async () => {
      const title = await vscode.window.showInputBox({ prompt: 'Task title', placeHolder: 'e.g. Implement JWT refresh' });
      if (!title) return;
      const file = vscode.window.activeTextEditor?.document.uri.fsPath;
      taskManager.add(title.trim(), { file });
      dashboard?.open();
    }),
    vscode.commands.registerCommand('heartbeat.task.clearDone', () => taskManager.clearDone()),
    vscode.commands.registerCommand('heartbeat.task.addFromSelection', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      const selection = editor.document.getText(editor.selection)?.trim();
      const defaultTitle = selection ? (selection.slice(0, 60) + (selection.length > 60 ? '…' : '')) : undefined;
      const title = await vscode.window.showInputBox({
        prompt: 'Task title (selection will be used as notes)',
        placeHolder: 'e.g. Fix bug in selected code',
        value: defaultTitle,
      });
      if (!title) return;
      const wfRoot = vscode.workspace.getWorkspaceFolder(editor.document.uri)?.uri.fsPath ?? null;
      const relFile = wfRoot ? path.relative(wfRoot, editor.document.uri.fsPath).replace(/\\/g, '/') : editor.document.uri.fsPath;
      taskManager.add(title.trim(), { file: relFile, notes: selection || undefined });
      dashboard?.open();
      vscode.window.showInformationMessage(`💓 Task added: ${title.trim()}`);
    }),
    vscode.commands.registerCommand('heartbeat.agent.spawnForFile', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      const wfRoot = vscode.workspace.getWorkspaceFolder(editor.document.uri)?.uri.fsPath ?? null;
      const relPath = wfRoot ? path.relative(wfRoot, editor.document.uri.fsPath).replace(/\\/g, '/') : editor.document.uri.fsPath;
      const pattern = relPath.includes('/') ? `${path.dirname(relPath).replace(/\\/g, '/')}/**` : relPath;
      const prompt = await vscode.window.showInputBox({
        prompt: 'What should the agent do with this file?',
        placeHolder: 'e.g. Refactor for readability, add error handling',
        value: `Improve or fix: ${path.basename(editor.document.fileName)}`,
      });
      if (!prompt) return;
      try {
        await agentPool.spawn(
          { title: `Agent: ${path.basename(relPath)}`, prompt, fileScope: [pattern] },
          orchestrator!.getBeatNumber(),
          async (agent) => {
            const fullPrompt = `# ${agent.title}\n\n**Scope:** ${agent.fileScope.join(', ')}\n\n${agent.prompt}`;
            for (const cmd of ['composer.startComposerPrompt', 'aichat.newchataction']) {
              try { await vscode.commands.executeCommand(cmd, cmd.includes('aichat') ? { query: fullPrompt } : fullPrompt); break; } catch { }
            }
          },
        );
        vscode.window.showInformationMessage(`💓 Agent spawned for ${path.basename(relPath)}`);
        dashboard?.open();
      } catch (e) {
        vscode.window.showErrorMessage(`💓 Failed to spawn: ${e}`);
      }
    }),
    vscode.commands.registerCommand('heartbeat.task.focus', (item: TaskTreeItem) => {
      if (item?.task) orchestrator?.setFocusedTask(item.task.id);
    }),
    vscode.commands.registerCommand('heartbeat.task.spawnAgent', async (item: TaskTreeItem) => {
      if (!item?.task) return;
      const task = item.task;
      const prompt = task.notes
        ? `I need help with: **${task.title}**\n\nContext: ${task.notes}\n\nWhat are the concrete next steps?`
        : `I need help with: **${task.title}**\n\nWhat are the concrete next steps?`;
      for (const cmd of ['composer.startComposerPrompt', 'aichat.newchataction']) {
        try { await vscode.commands.executeCommand(cmd, cmd.includes('aichat') ? { query: prompt } : prompt); break; } catch { }
      }
      dashboard?.open();
    }),
    vscode.commands.registerCommand('heartbeat.task.markDone', (item: TaskTreeItem) => {
      if (item?.task) taskManager.update(item.task.id, { status: 'done' });
    }),
    vscode.commands.registerCommand('heartbeat.task.delete', (item: TaskTreeItem) => {
      if (item?.task) taskManager.remove(item.task.id);
    }),
    vscode.commands.registerCommand('heartbeat.task.addForFile', async (resource: vscode.Uri | vscode.Uri[]) => {
      const uri = Array.isArray(resource) ? resource[0] : resource;
      if (!uri) return;
      const wfRoot = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath ?? null;
      const relPath = wfRoot ? path.relative(wfRoot, uri.fsPath).replace(/\\/g, '/') : uri.fsPath;
      const title = await vscode.window.showInputBox({
        prompt: 'Task title for this file',
        placeHolder: `e.g. Fix ${path.basename(uri.fsPath)}`,
        value: path.basename(uri.fsPath),
      });
      if (!title) return;
      taskManager.add(title.trim(), { file: relPath });
      vscode.window.showInformationMessage(`💓 Task added: ${title.trim()}`);
      dashboard?.open();
    }),
    vscode.commands.registerCommand('heartbeat.quickActions', async () => {
      const pick = await vscode.window.showQuickPick([
        { label: '$(pulse) Open Dashboard', description: 'Fleet control & tasks', value: 'dashboard' },
        { label: '$(zap) Trigger Beat', description: 'Send context to orchestrator', value: 'beat' },
        { label: '$(add) Add Task', description: 'Create new task', value: 'addTask' },
        { label: '$(server-process) Spawn Agent for File', description: 'Agent scoped to current file', value: 'spawnAgent' },
        { label: '$(gear) Configure', description: 'Open settings', value: 'configure' },
      ], { placeHolder: 'Heartbeat quick actions', matchOnDescription: true });
      if (!pick) return;
      switch (pick.value) {
        case 'dashboard': dashboard?.open(); break;
        case 'beat': orchestrator?.triggerBeat('user'); break;
        case 'addTask': vscode.commands.executeCommand('heartbeat.task.add'); break;
        case 'spawnAgent': vscode.commands.executeCommand('heartbeat.agent.spawnForFile'); break;
        case 'configure': vscode.commands.executeCommand('workbench.action.openSettings', 'heartbeat'); break;
      }
    }),
  );

  // ── Cleanup ───────────────────────────────────────────────────────────────

  context.subscriptions.push(
    { dispose: () => { heartbeatManager?.dispose(); orchestrator?.dispose(); dashboard?.dispose(); } },
    channel,
    statusBar,
  );

  // ── Boot ──────────────────────────────────────────────────────────────────

  heartbeatManager.handleActivity(vscode.window.activeTextEditor, false);
  updateGutter();

  // Periodic agent cleanup (every hour)
  const cleanupTimer = setInterval(() => agentPool.cleanup(), 60 * 60 * 1000);
  context.subscriptions.push({ dispose: () => clearInterval(cleanupTimer) });

  // First-run onboarding
  if (!context.globalState.get(ONBOARDED_KEY)) {
    vscode.window.showInformationMessage(
      '💓 Heartbeat Orchestrator v3 ready — now with parallel agent support.',
      'Autonomous (needs API key)', 'Composer', 'Open Dashboard'
    ).then(pick => {
      if (pick === 'Autonomous (needs API key)') {
        vscode.commands.executeCommand('workbench.action.openSettings', 'heartbeat.orchestrator.anthropicApiKey');
        orchestrator?.setMode('autonomous');
      } else if (pick === 'Composer') {
        orchestrator?.setMode('composer');
      } else if (pick === 'Open Dashboard') {
        dashboard?.open();
      }
    });
    context.globalState.update(ONBOARDED_KEY, true);
  }

  log.info(`Heartbeat Orchestrator v${EXT_VERSION} activated (parallel agents: max ${MAX_PARALLEL_AGENTS})`);
  } catch (err) {
    log.error(`Activation failed: ${err}`);
    vscode.window.showErrorMessage(`Heartbeat Orchestrator failed to activate: ${err}. Check Output > Heartbeat Orchestrator for details.`);
  }
}

export function deactivate() {
  heartbeatManager?.dispose();
  orchestrator?.dispose();
  dashboard?.dispose();
}
