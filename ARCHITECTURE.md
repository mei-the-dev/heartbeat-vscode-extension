# Heartbeat Orchestrator — Architecture

## Overview

Heartbeat v2 turns the IDE extension into an **agentic perception-action loop** modeled after systems like OpenClaw. Instead of passively tracking edits, the orchestrator:

1. **Ticks** on a configurable interval (default: 2 minutes)
2. **Builds** a rich `BeatContext` snapshot of the session
3. **Calls** an LLM (Anthropic API or Cursor composer) with the context
4. **Executes** a structured tool-call protocol returned by the model
5. **Schedules** its own next beat (the agent controls its own clock)

```
┌─────────────────────────────────────────────────────────────────┐
│                     HEARTBEAT ORCHESTRATOR                      │
│                                                                 │
│  Editor Events                                                  │
│  ────────────  ┌──────────────────┐                             │
│  type/save/    │ BeatContextBuilder│  git status/diff           │
│  file switch   │  + EditHistory    │◄─ branch detection         │
│                └────────┬─────────┘  recent files              │
│                         │ BeatContext                           │
│                         ▼                                       │
│               ┌──────────────────┐                             │
│               │ AgentOrchestrator│                             │
│               │   (beat loop)    │                             │
│               └────────┬─────────┘                             │
│              ┌──────────┴──────────┐                           │
│              ▼                     ▼                           │
│   ┌─────────────────┐   ┌─────────────────┐                   │
│   │ Anthropic API   │   │ Cursor Composer  │                   │
│   │ (autonomous)    │   │ (composer mode)  │                   │
│   └────────┬────────┘   └────────┬────────┘                   │
│            └──────────┬──────────┘                             │
│                       │ AgentBeatResponse                       │
│                       ▼                                         │
│             ┌──────────────────┐                               │
│             │   ToolExecutor   │                               │
│             │                  │                               │
│   createTask│  updateTask      │ flagBlocker                   │
│   setFocus  │  spawnAgent      │ checkpoint                    │
│   openFile  │  runGit          │ scheduleNextBeat              │
│   notify    │  insertDiagnostic│ setMode                       │
│             └────────┬─────────┘                               │
│                      │                                          │
│            ┌─────────┴──────────┐                              │
│            ▼                    ▼                              │
│   ┌──────────────┐    ┌────────────────┐                       │
│   │ TaskManager  │    │ DirectiveStore │                       │
│   │ (persisted)  │    │ + Checkpoints  │                       │
│   └──────────────┘    └────────────────┘                       │
│            │                    │                              │
│            └──────────┬─────────┘                              │
│                       ▼                                         │
│               ┌───────────────┐                                │
│               │   Dashboard   │  WebviewPanel                  │
│               │ (mission ctrl)│  + Sidebar tree                │
│               └───────────────┘  + Gutter decorations         │
└─────────────────────────────────────────────────────────────────┘
```

## Orchestration Modes

### Autonomous
- Calls `claude-opus-4-6` (or configured model) directly via Anthropic API
- Agent response is parsed and tools executed silently
- Requires `heartbeat.orchestrator.anthropicApiKey`
- Agent controls its own beat interval via `scheduleNextBeat`

### Composer
- Formats beat context as a rich markdown prompt
- Injects into Cursor's composer/chat panel
- User sees the context and can interact with it
- Useful for "guided" orchestration without API key

### Paused
- No beats fire
- Tasks and directives persist from previous session
- Can still trigger manual beats

## Beat Context (`BeatContext`)

Every beat, the orchestrator assembles:

```typescript
{
  timestamp, sessionId, beatNumber, mode,
  
  // Editor snapshot
  currentFile, currentFileRelative, currentLanguage,
  cursorLine, recentFiles, recentEdits, codeSnippet,
  
  // Git
  project, branch, gitStatus, gitDiff,
  
  // Tasks
  tasks, focusedTaskId,
  
  // Session health
  idleSeconds, sessionDurationMs, filesEditedCount, saveCount,
  
  // Agent memory
  previousDirective, checkpoints, recentDirectives
}
```

## Tool Protocol

The LLM responds with:
```json
{
  "directive": "Fix the JWT refresh bug in auth.ts",
  "urgency": "high",
  "reasoning": "Token expiry test has been failing for 45m",
  "tools": [
    { "name": "updateTask",       "args": { "id": "...", "status": "in-progress" } },
    { "name": "flagBlocker",      "args": { "taskId": "...", "reason": "refresh endpoint returns 401" } },
    { "name": "spawnAgent",       "args": { "prompt": "...", "mode": "composer" } },
    { "name": "scheduleNextBeat", "args": { "delaySeconds": 90, "reason": "Check if auth fixed" } }
  ]
}
```

## Available Tools

| Tool | Description |
|------|-------------|
| `createTask` | Add a task with title, notes, priority, file context |
| `updateTask` | Update any field including status, agent notes |
| `deleteTask` | Remove a task |
| `setFocus` | Pin a task as the current focus (shown in sidebar + gutter) |
| `flagBlocker` | Mark a task blocked with reason, shown prominently |
| `notify` | Show VS Code notification (info/warning/error) |
| `openFile` | Open a file in the editor, scroll to line |
| `insertDiagnostic` | Insert a `// 💓 AGENT: ...` comment above a line |
| `scheduleNextBeat` | Set when the next beat fires (agent controls its own clock) |
| `requestInput` | Ask the user a question via input box or quick pick |
| `runGit` | Run whitelisted read-only git commands |
| `spawnAgent` | Fire a focused prompt into Cursor composer or chat |
| `setDirective` | Update the current directive text |
| `checkpoint` | Save a named checkpoint with task snapshot |
| `setMode` | Switch orchestrator mode (e.g. pause self) |

## Security

- `runGit` only allows whitelisted read-only commands (`status`, `log`, `diff`, `show`, `blame`, `branch`, `stash list`, `ls-files`)
- `insertDiagnostic` only inserts comment text, never executes code
- No filesystem writes beyond VS Code workspace edits
- API key stored in VS Code settings (not in extension storage)
