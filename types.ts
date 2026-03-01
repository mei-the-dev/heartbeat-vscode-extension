// ═══════════════════════════════════════════════════════════════════════════════
//  heartbeat/src/types.ts  — shared protocol types
// ═══════════════════════════════════════════════════════════════════════════════

export type TaskStatus = 'todo' | 'in-progress' | 'blocked' | 'done';
export type Urgency    = 'low' | 'medium' | 'high' | 'critical';
export type OrchestratorMode = 'autonomous' | 'composer' | 'paused';

// ── Task ─────────────────────────────────────────────────────────────────────

export interface Task {
  id: string;
  title: string;
  status: TaskStatus;
  priority: 'low' | 'medium' | 'high';
  createdAt: number;
  updatedAt: number;
  file?: string;
  notes?: string;
  agentNotes?: string;       // notes written by orchestrator
  nudgeCount: number;
  lastNudgedAt?: number;
  parentId?: string;         // for subtask trees
  tags?: string[];
}

// ── Directive ─────────────────────────────────────────────────────────────────

export interface Directive {
  id: string;
  text: string;
  urgency: Urgency;
  reasoning: string;
  beatNumber: number;
  timestamp: number;
  toolsExecuted: string[];
  source: 'orchestrator' | 'user';
}

// ── Checkpoint ────────────────────────────────────────────────────────────────

export interface Checkpoint {
  id: string;
  summary: string;
  timestamp: number;
  beatNumber: number;
  taskSnapshot: Array<{ id: string; title: string; status: TaskStatus }>;
}

// ── Edit event ────────────────────────────────────────────────────────────────

export interface EditEvent {
  file: string;
  language: string;
  timestamp: number;
  isWrite: boolean;
  lineCount: number;
}

// ── Parallel agent types ──────────────────────────────────────────────────────

export type AgentStatus = 'spawning' | 'running' | 'completed' | 'failed' | 'cancelled';

/**
 * A running parallel agent instance. Each agent owns an exclusive file scope
 * (set of glob patterns) so no two agents ever touch the same files.
 */
export interface AgentInstance {
  id: string;
  title: string;
  taskId?: string;           // linked task in TaskManager
  prompt: string;
  fileScope: string[];       // glob patterns this agent exclusively owns
  status: AgentStatus;
  spawnedAt: number;
  completedAt?: number;
  beatNumber: number;        // orchestrator beat when spawned
  agentNotes?: string;       // completion / error notes
  mode: 'composer' | 'chat';
}

/**
 * Specification for one parallel sub-agent, passed to spawnParallelAgents tool.
 */
export interface ParallelAgentSpec {
  title: string;
  prompt: string;
  /** Glob patterns like ["src/auth/**", "tests/auth.test.ts"]. Must NOT overlap with other agents. */
  fileScope: string[];
  taskId?: string;
  mode?: 'composer' | 'chat';
}

/**
 * Result from a scope conflict check.
 */
export interface ScopeConflictResult {
  conflict: boolean;
  conflictingAgentIds: string[];
  conflictingPatterns: string[];
}

// ── Beat context (what agent receives each tick) ──────────────────────────────

export interface BeatContext {
  // Identity
  timestamp: number;
  sessionId: string;
  beatNumber: number;
  mode: OrchestratorMode;

  // Editor
  currentFile: string | null;
  currentFileRelative: string | null;
  currentLanguage: string | null;
  cursorLine: number | null;
  recentFiles: string[];
  recentEdits: EditEvent[];   // last 10 edit events
  codeSnippet: string | null; // ±10 lines around cursor

  // Project
  project: string | null;
  branch: string | null;
  gitStatus: string | null;    // git status --short
  gitDiff: string | null;      // git diff --stat HEAD

  // Tasks
  tasks: Task[];
  focusedTaskId: string | null;

  // Parallel agents — current running agents and their file scopes
  activeAgents: AgentInstance[];
  lockedFileScopes: Array<{ agentId: string; title: string; patterns: string[] }>;

  // Session
  idleSeconds: number;
  sessionDurationMs: number;
  filesEditedCount: number;
  saveCount: number;
  heartbeatsSent: number;

  // Agent memory
  previousDirective: Directive | null;
  checkpoints: Checkpoint[];
  recentDirectives: Directive[];  // last 5
}

// ── Tool definitions ──────────────────────────────────────────────────────────

export type OrchestratorToolCall =
  | { name: 'createTask';       args: { title: string; notes?: string; priority?: 'low'|'medium'|'high'; file?: string; parentId?: string; tags?: string[] } }
  | { name: 'updateTask';       args: { id: string; status?: TaskStatus; notes?: string; agentNotes?: string; title?: string; priority?: 'low'|'medium'|'high' } }
  | { name: 'deleteTask';       args: { id: string } }
  | { name: 'setFocus';         args: { taskId: string } }
  | { name: 'flagBlocker';      args: { taskId: string; reason: string } }
  | { name: 'notify';           args: { message: string; severity: 'info'|'warning'|'error' } }
  | { name: 'openFile';         args: { path: string; line?: number } }
  | { name: 'insertDiagnostic'; args: { file: string; line: number; message: string } }
  | { name: 'scheduleNextBeat'; args: { delaySeconds: number; reason: string } }
  | { name: 'requestInput';     args: { prompt: string; options?: string[] } }
  | { name: 'runGit';           args: { command: string } }
  | { name: 'spawnAgent';       args: { prompt: string; mode?: 'composer'|'chat' } }
  | { name: 'setDirective';     args: { text: string; urgency: Urgency; reasoning: string } }
  | { name: 'checkpoint';       args: { summary: string } }
  | { name: 'setMode';          args: { mode: OrchestratorMode } }
  // ── Parallel agent tools ──────────────────────────────────────────────────
  | {
      name: 'spawnParallelAgents';
      args: {
        /**
         * List of sub-agents to spawn concurrently. Each MUST have a non-overlapping
         * fileScope so agents never edit the same files. The orchestrator is responsible
         * for decomposing work into conflict-free modules before calling this tool.
         */
        agents: ParallelAgentSpec[];
        /** Optional rationale shown in the dashboard. */
        strategy?: string;
      };
    }
  | { name: 'markAgentComplete'; args: { agentId: string; notes?: string } }
  | { name: 'cancelAgent';       args: { agentId: string; reason?: string } }
  | { name: 'checkAgentConflict'; args: { fileScopes: string[][] } };

// ── Agent response envelope ───────────────────────────────────────────────────

export interface AgentBeatResponse {
  directive: string;
  urgency: Urgency;
  reasoning: string;
  tools: OrchestratorToolCall[];
}

// ── Session stats ─────────────────────────────────────────────────────────────

export interface SessionStats {
  filesEdited: Set<string>;
  saveCount: number;
  heartbeatsSent: number;
  sessionStart: number;
  nudgesSent: number;
  beatsProcessed: number;
}
