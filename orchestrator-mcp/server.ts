/**
 * cursor-orchestrator-mcp  v2.0
 * ─────────────────────────────────────────────────────────────────────────────
 * MCP server that:
 *   • Wraps the Cursor Background Agents REST API
 *   • Runs a heartbeat/watchdog polling loop with exponential back-off
 *   • Auto-nudges and auto-restarts stalled agents
 *   • Bridges to Agent² (alexhatzo/agent-squared) pipelines
 *   • Exposes an SSE HTTP endpoint (:3141/events) for the VS Code dashboard
 *   • Exposes a real-time status registry to any MCP host
 *
 * Run: npx tsx server.ts
 *
 * Add to Cursor mcp.json - see README.md
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import fetch, { type RequestInit } from "node-fetch";
import * as http from "http";

// ─── Config ──────────────────────────────────────────────────────────────────

const CFG = {
  cursorApiUrl: process.env.CURSOR_API_URL ?? "https://api.cursor.com",
  cursorApiKey: process.env.CURSOR_API_KEY ?? "",
  agent2Url: process.env.AGENT2_URL ?? "",
  watchdogMs: Number(process.env.WATCHDOG_INTERVAL_MS ?? 10_000),
  staleMs: Number(process.env.STALE_THRESHOLD_MS ?? 30_000),
  maxRetries: Number(process.env.MAX_RETRIES ?? 3),
  ssePort: Number(process.env.SSE_PORT ?? 3141),
  backoffBase: 2_000,
  backoffMax: 60_000,
} as const;

// ─── Types ───────────────────────────────────────────────────────────────────

type AgentStatus =
  | "pending"
  | "running"
  | "done"
  | "failed"
  | "stalled"
  | "restarting"
  | "cancelled";

interface AgentRecord {
  id: string;
  task: string;
  status: AgentStatus;
  progress: number;
  retries: number;
  lastSeen: number;
  startedAt: number;
  completedAt?: number;
  model: string;
  repository?: string;
  conversationUrl?: string;
  lastError?: string;
  backoffMs: number;
}

interface CursorAgentResponse {
  id?: string;
  status?: string;
  conversation_url?: string;
}

interface CursorConversationResponse {
  messages?: unknown[];
}

// ─── In-Memory Registry ───────────────────────────────────────────────────────

const registry = new Map<string, AgentRecord>();
let watchdogTimer: ReturnType<typeof setInterval> | null = null;
let watchdogActive = false;
const logs: string[] = [];

// ─── Logging ─────────────────────────────────────────────────────────────────

function log(msg: string): void {
  const line = `${new Date().toISOString()} ${msg}`;
  logs.push(line);
  if (logs.length > 500) logs.shift();
  process.stderr.write(line + "\n");
  sseEmit({ type: "log", line });
}

// ─── SSE Server (dashboard bridge) ───────────────────────────────────────────

const sseClients = new Set<http.ServerResponse>();

function sseEmit(data: object): void {
  if (sseClients.size === 0) return;
  const payload = `data: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

function emitRegistryUpdate(): void {
  sseEmit({ type: "registry", agents: [...registry.values()] });
}

const sseServer = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${CFG.ssePort}`);

  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (url.pathname === "/events") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write(": connected\n\n");
    res.write(
      `data: ${JSON.stringify({ type: "registry", agents: [...registry.values()] })}\n\n`
    );
    sseClients.add(res);
    req.on("close", () => sseClients.delete(res));
    const ping = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        clearInterval(ping);
        sseClients.delete(res);
      }
    }, 20_000);
    req.on("close", () => clearInterval(ping));
    return;
  }

  if (url.pathname === "/status") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        watchdog_active: watchdogActive,
        agent_count: registry.size,
        sse_clients: sseClients.size,
      })
    );
    return;
  }

  res.writeHead(404);
  res.end("Not found");
});

// ─── Cursor API Client ───────────────────────────────────────────────────────

function buildHeaders(): Record<string, string> {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${CFG.cursorApiKey}`,
    "User-Agent": "cursor-orchestrator-mcp/2.0",
  };
}

async function cursorFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const url = `${CFG.cursorApiUrl}${path}`;
  const res = await fetch(url, {
    ...init,
    headers: { ...buildHeaders(), ...(init.headers ?? {}) } as Record<
      string,
      string
    >,
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Cursor API ${path} → HTTP ${res.status}: ${body}`);
  }
  return res.json() as Promise<T>;
}

const CursorAPI = {
  listAgents: () => cursorFetch<CursorAgentResponse[]>("/v1/agents"),
  launchAgent: (body: Record<string, unknown>) =>
    cursorFetch<CursorAgentResponse>("/v1/agents", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  getStatus: (id: string) =>
    cursorFetch<CursorAgentResponse>(`/v1/agents/${id}`),
  getConversation: (id: string) =>
    cursorFetch<CursorConversationResponse>(`/v1/agents/${id}/conversation`),
  addFollowup: (id: string, msg: string) =>
    cursorFetch<unknown>(`/v1/agents/${id}/messages`, {
      method: "POST",
      body: JSON.stringify({ content: msg }),
    }),
  listModels: () => cursorFetch<unknown>("/v1/models"),
  listRepos: () => cursorFetch<unknown>("/v1/repositories"),
};

// ─── Agent² Bridge ───────────────────────────────────────────────────────────

async function agent2Run(task: string): Promise<string> {
  if (!CFG.agent2Url) throw new Error("AGENT2_URL not configured");
  const res = await fetch(`${CFG.agent2Url}/agent_squared`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ task }),
  });
  if (!res.ok) throw new Error(`Agent² responded with HTTP ${res.status}`);
  return JSON.stringify(await res.json());
}

// ─── Watchdog Engine ─────────────────────────────────────────────────────────

const STATUS_MAP: Record<string, AgentStatus> = {
  running: "running",
  completed: "done",
  failed: "failed",
  queued: "pending",
  cancelled: "cancelled",
};

async function pollAgent(rec: AgentRecord): Promise<void> {
  try {
    const data = await CursorAPI.getStatus(rec.id);
    rec.status = STATUS_MAP[data.status ?? ""] ?? "running";
    rec.lastSeen = Date.now();
    rec.backoffMs = CFG.backoffBase;

    if (rec.status === "done") {
      rec.progress = 100;
      rec.completedAt = Date.now();
    } else {
      try {
        const conv = await CursorAPI.getConversation(rec.id);
        rec.progress = Math.min(95, (conv.messages?.length ?? 0) * 5);
      } catch {
        /* leave progress as-is */
      }
    }

    log(`[HB] ✅ ${rec.id.slice(-8)} | ${rec.status} | ${rec.progress}%`);
    emitRegistryUpdate();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log(`[HB] ⚠️  poll failed for ${rec.id.slice(-8)}: ${msg}`);
    rec.backoffMs = Math.min(rec.backoffMs * 2, CFG.backoffMax);
  }
}

async function handleStall(rec: AgentRecord): Promise<void> {
  rec.status = "stalled";
  log(`[WD] ⚠️  Agent ${rec.id.slice(-8)} STALLED (>${CFG.staleMs}ms silent)`);
  sseEmit({ type: "stall", agentId: rec.id });

  if (rec.retries >= CFG.maxRetries) {
    rec.status = "failed";
    rec.lastError = `Exceeded ${CFG.maxRetries} restart attempts`;
    log(`[WD] ❌ Agent ${rec.id.slice(-8)} permanently FAILED`);
    emitRegistryUpdate();
    return;
  }

  rec.retries++;
  rec.status = "restarting";
  log(
    `[WD] 🔁 Restarting ${rec.id.slice(-8)} (attempt ${rec.retries}/${CFG.maxRetries})`
  );

  try {
    await CursorAPI.addFollowup(
      rec.id,
      `[WATCHDOG] You appear stalled. Please continue with: ${rec.task}. ` +
        `Report progress immediately. Attempt ${rec.retries}/${CFG.maxRetries}.`
    );
    rec.status = "running";
    rec.lastSeen = Date.now();
    log(`[WD] 💬 Nudge sent to ${rec.id.slice(-8)}`);
  } catch (nudgeErr) {
    const msg =
      nudgeErr instanceof Error ? nudgeErr.message : String(nudgeErr);
    log(`[WD] ♻️  Nudge failed (${msg}), re-launching ${rec.id.slice(-8)}`);
    try {
      const launched = await CursorAPI.launchAgent({
        task: rec.task,
        model: rec.model,
        ...(rec.repository ? { repository: rec.repository } : {}),
      });
      const newId = launched.id ?? rec.id;
      registry.delete(rec.id);
      rec.id = newId;
      rec.status = "running";
      rec.lastSeen = Date.now();
      registry.set(newId, rec);
      log(`[WD] 🚀 Re-launched as ${newId.slice(-8)}`);
    } catch (launchErr) {
      const lMsg =
        launchErr instanceof Error ? launchErr.message : String(launchErr);
      rec.status = "failed";
      rec.lastError = `Re-launch failed: ${lMsg}`;
      log(`[WD] ❌ Re-launch failed for ${rec.id.slice(-8)}: ${lMsg}`);
    }
  }

  emitRegistryUpdate();
}

async function watchdogTick(): Promise<void> {
  const now = Date.now();
  const active = [...registry.values()].filter(
    (r) =>
      r.status !== "done" &&
      r.status !== "failed" &&
      r.status !== "cancelled"
  );

  await Promise.allSettled(
    active.map(async (rec) => {
      if (now - rec.lastSeen < rec.backoffMs) return;

      await pollAgent(rec);

      if (
        rec.status !== "done" &&
        rec.status !== "failed" &&
        rec.status !== "cancelled" &&
        rec.status !== "restarting" &&
        now - rec.lastSeen > CFG.staleMs
      ) {
        await handleStall(rec);
      }
    })
  );
}

function startWatchdog(): string {
  if (watchdogActive) return "Watchdog already running";
  watchdogActive = true;
  watchdogTimer = setInterval(
    () => watchdogTick().catch((e) => log(`[WD] tick error: ${e}`)),
    CFG.watchdogMs
  );
  log(
    `[WD] 🟢 Watchdog started (poll=${CFG.watchdogMs}ms, stale=${CFG.staleMs}ms, maxRetries=${CFG.maxRetries})`
  );
  sseEmit({ type: "watchdog", active: true });
  return "Watchdog started";
}

function stopWatchdog(): string {
  if (watchdogTimer) clearInterval(watchdogTimer);
  watchdogTimer = null;
  watchdogActive = false;
  log("[WD] 🔴 Watchdog stopped");
  sseEmit({ type: "watchdog", active: false });
  return "Watchdog stopped";
}

// ─── Tool Definitions ────────────────────────────────────────────────────────

const TOOLS: Tool[] = [
  {
    name: "launch_agent",
    description:
      "Launch a new Cursor Background Agent for a given task and register it in the watchdog.",
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string", description: "What the agent should do" },
        model: { type: "string", description: "Model (default: claude-sonnet-4)" },
        repository: {
          type: "string",
          description: "GitHub repo slug owner/name (optional)",
        },
      },
      required: ["task"],
    },
  },
  {
    name: "launch_parallel_agents",
    description:
      "Spawn multiple agents concurrently for an array of tasks. Auto-starts the watchdog.",
    inputSchema: {
      type: "object",
      properties: {
        tasks: {
          type: "array",
          items: { type: "string" },
          description: "Array of task descriptions",
        },
        model: {
          type: "string",
          description: "Model for all agents (default: claude-sonnet-4)",
        },
      },
      required: ["tasks"],
    },
  },
  {
    name: "get_agent_status",
    description:
      "Get live status of a specific agent (polls Cursor API + registry).",
    inputSchema: {
      type: "object",
      properties: { agent_id: { type: "string" } },
      required: ["agent_id"],
    },
  },
  {
    name: "list_agents",
    description:
      "List all tracked agents with their current status, progress, and retry count.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "add_followup",
    description:
      "Send a follow-up message to a running agent (nudge or course-correct).",
    inputSchema: {
      type: "object",
      properties: {
        agent_id: { type: "string" },
        message: {
          type: "string",
          description: "The follow-up instruction",
        },
      },
      required: ["agent_id", "message"],
    },
  },
  {
    name: "restart_agent",
    description:
      "Force-restart a stalled or failed agent (re-launches with same task).",
    inputSchema: {
      type: "object",
      properties: { agent_id: { type: "string" } },
      required: ["agent_id"],
    },
  },
  {
    name: "cancel_agent",
    description: "Cancel a running agent and remove its registry entry.",
    inputSchema: {
      type: "object",
      properties: {
        agent_id: { type: "string" },
        reason: {
          type: "string",
          description: "Reason for cancellation (optional)",
        },
      },
      required: ["agent_id"],
    },
  },
  {
    name: "get_conversation",
    description: "Retrieve the full conversation log of an agent.",
    inputSchema: {
      type: "object",
      properties: { agent_id: { type: "string" } },
      required: ["agent_id"],
    },
  },
  {
    name: "start_watchdog",
    description: "Start the background heartbeat + watchdog polling loop.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "stop_watchdog",
    description: "Stop the watchdog loop.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "watchdog_report",
    description:
      "Return a full status report: registry state + recent log lines.",
    inputSchema: {
      type: "object",
      properties: {
        tail: {
          type: "number",
          description: "How many log lines to include (default 40)",
        },
      },
    },
  },
  {
    name: "agent2_run",
    description:
      "Send a task through Agent² (alexhatzo/agent-squared) multi-agent pipeline.",
    inputSchema: {
      type: "object",
      properties: {
        task: {
          type: "string",
          description: "High-level task description for Agent²",
        },
      },
      required: ["task"],
    },
  },
  {
    name: "list_models",
    description: "List available Cursor AI models.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_repositories",
    description:
      "List GitHub repositories available to Cursor Background Agents.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "clear_completed",
    description:
      "Remove all done/failed/cancelled agents from the registry.",
    inputSchema: { type: "object", properties: {} },
  },
];

// ─── Tool Handlers ───────────────────────────────────────────────────────────

async function handleTool(
  name: string,
  args: Record<string, unknown>
): Promise<string> {
  switch (name) {
    case "launch_agent": {
      const { task, model = "claude-sonnet-4", repository } = args as {
        task: string;
        model?: string;
        repository?: string;
      };
      const body: Record<string, unknown> = { task, model };
      if (repository) body.repository = repository;

      const data = await CursorAPI.launchAgent(body);
      if (!data.id) throw new Error("Cursor API returned no agent id");

      const rec: AgentRecord = {
        id: data.id,
        task,
        status: "pending",
        progress: 0,
        retries: 0,
        lastSeen: Date.now(),
        startedAt: Date.now(),
        model: model as string,
        repository,
        conversationUrl: data.conversation_url,
        backoffMs: CFG.backoffBase,
      };
      registry.set(data.id, rec);
      emitRegistryUpdate();
      log(`[LA] 🚀 Launched ${data.id.slice(-8)} — ${task}`);
      return JSON.stringify({ success: true, agent_id: data.id });
    }

    case "launch_parallel_agents": {
      const { tasks, model = "claude-sonnet-4" } = args as {
        tasks: string[];
        model?: string;
      };
      if (!Array.isArray(tasks) || tasks.length === 0)
        throw new Error("tasks must be a non-empty array");

      const results = await Promise.allSettled(
        tasks.map(async (task) => {
          const data = await CursorAPI.launchAgent({ task, model });
          if (!data.id) throw new Error("No agent id returned");
          const rec: AgentRecord = {
            id: data.id,
            task,
            status: "pending",
            progress: 0,
            retries: 0,
            lastSeen: Date.now(),
            startedAt: Date.now(),
            model: model as string,
            backoffMs: CFG.backoffBase,
          };
          registry.set(data.id, rec);
          log(`[PA] 🚀 Parallel ${data.id.slice(-8)} — ${task}`);
          return data.id;
        })
      );

      if (!watchdogActive) startWatchdog();
      emitRegistryUpdate();

      const launched = results.flatMap((r) =>
        r.status === "fulfilled" ? [r.value] : []
      );
      const errors = results.flatMap((r) =>
        r.status === "rejected"
          ? [(r as PromiseRejectedResult).reason]
          : []
      );
      return JSON.stringify({
        success: true,
        launched,
        errors,
        count: launched.length,
      });
    }

    case "get_agent_status": {
      const { agent_id } = args as { agent_id: string };
      const rec = registry.get(agent_id);
      if (!rec)
        return JSON.stringify({ error: `Agent ${agent_id} not in registry` });
      await pollAgent(rec);
      return JSON.stringify(rec);
    }

    case "list_agents": {
      const all = [...registry.values()];
      return JSON.stringify(
        {
          total: all.length,
          watchdog: watchdogActive,
          by_status: {
            pending: all.filter((a) => a.status === "pending").length,
            running: all.filter((a) => a.status === "running").length,
            done: all.filter((a) => a.status === "done").length,
            failed: all.filter((a) => a.status === "failed").length,
            stalled: all.filter((a) => a.status === "stalled").length,
            restarting: all.filter((a) => a.status === "restarting").length,
            cancelled: all.filter((a) => a.status === "cancelled").length,
          },
          agents: all,
        },
        null,
        2
      );
    }

    case "add_followup": {
      const { agent_id, message } = args as {
        agent_id: string;
        message: string;
      };
      await CursorAPI.addFollowup(agent_id, message);
      const rec = registry.get(agent_id);
      if (rec) {
        rec.lastSeen = Date.now();
        rec.backoffMs = CFG.backoffBase;
      }
      emitRegistryUpdate();
      log(
        `[FU] 💬 Followup → ${agent_id.slice(-8)}: ${message.slice(0, 60)}`
      );
      return JSON.stringify({ success: true });
    }

    case "restart_agent": {
      const { agent_id } = args as { agent_id: string };
      const rec = registry.get(agent_id);
      if (!rec)
        return JSON.stringify({ error: "Agent not in registry" });
      if (rec.retries >= CFG.maxRetries) {
        return JSON.stringify({
          error: `Max retries (${CFG.maxRetries}) reached`,
        });
      }
      rec.retries++;
      rec.status = "restarting";

      const launched = await CursorAPI.launchAgent({
        task: rec.task,
        model: rec.model,
        ...(rec.repository ? { repository: rec.repository } : {}),
      });
      if (!launched.id) throw new Error("Re-launch returned no id");

      registry.delete(agent_id);
      rec.id = launched.id;
      rec.status = "running";
      rec.lastSeen = Date.now();
      rec.backoffMs = CFG.backoffBase;
      registry.set(launched.id, rec);
      emitRegistryUpdate();
      log(
        `[RA] ♻️  ${agent_id.slice(-8)} → new id ${launched.id.slice(-8)}`
      );
      return JSON.stringify({ success: true, new_agent_id: launched.id });
    }

    case "cancel_agent": {
      const { agent_id, reason } = args as {
        agent_id: string;
        reason?: string;
      };
      const rec = registry.get(agent_id);
      if (!rec)
        return JSON.stringify({ error: "Agent not in registry" });
      rec.status = "cancelled";
      rec.completedAt = Date.now();
      if (reason) rec.lastError = `Cancelled: ${reason}`;
      emitRegistryUpdate();
      log(
        `[CA] 🚫 Cancelled ${agent_id.slice(-8)}${reason ? `: ${reason}` : ""}`
      );
      return JSON.stringify({ success: true });
    }

    case "get_conversation": {
      const { agent_id } = args as { agent_id: string };
      const data = await CursorAPI.getConversation(agent_id);
      return JSON.stringify(data, null, 2);
    }

    case "start_watchdog":
      return startWatchdog();
    case "stop_watchdog":
      return stopWatchdog();

    case "watchdog_report": {
      const tail = (args.tail as number | undefined) ?? 40;
      const agents = [...registry.values()];
      return JSON.stringify(
        {
          watchdog_active: watchdogActive,
          config: {
            poll_interval_ms: CFG.watchdogMs,
            stale_threshold_ms: CFG.staleMs,
            max_retries: CFG.maxRetries,
            sse_port: CFG.ssePort,
          },
          registry: {
            total: agents.length,
            by_status: {
              pending: agents.filter((a) => a.status === "pending").length,
              running: agents.filter((a) => a.status === "running").length,
              done: agents.filter((a) => a.status === "done").length,
              failed: agents.filter((a) => a.status === "failed").length,
              stalled: agents.filter((a) => a.status === "stalled").length,
              restarting: agents.filter(
                (a) => a.status === "restarting"
              ).length,
              cancelled: agents.filter((a) => a.status === "cancelled").length,
            },
            agents,
          },
          recent_logs: logs.slice(-tail),
        },
        null,
        2
      );
    }

    case "agent2_run": {
      const { task } = args as { task: string };
      const result = await agent2Run(task);
      log(`[A2] 🤖 Agent² task: ${task.slice(0, 60)}`);
      return result;
    }

    case "list_models":
      return JSON.stringify(await CursorAPI.listModels(), null, 2);
    case "list_repositories":
      return JSON.stringify(await CursorAPI.listRepos(), null, 2);

    case "clear_completed": {
      let removed = 0;
      for (const [id, rec] of registry) {
        if (
          rec.status === "done" ||
          rec.status === "failed" ||
          rec.status === "cancelled"
        ) {
          registry.delete(id);
          removed++;
        }
      }
      emitRegistryUpdate();
      log(`[CL] 🧹 Cleared ${removed} terminal agent(s)`);
      return JSON.stringify({ success: true, removed });
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// ─── MCP Server Setup ────────────────────────────────────────────────────────

const server = new Server(
  { name: "cursor-orchestrator-mcp", version: "2.0.0" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS,
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params;
  try {
    const result = await handleTool(name, args as Record<string, unknown>);
    return { content: [{ type: "text", text: result }] };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      content: [{ type: "text", text: `Error: ${msg}` }],
      isError: true,
    };
  }
});

// ─── Boot ────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  if (!CFG.cursorApiKey) {
    process.stderr.write(
      "[WARN] CURSOR_API_KEY not set — Cursor API calls will fail\n"
    );
  }

  sseServer.listen(CFG.ssePort, "127.0.0.1", () => {
    log(`[SSE] 🌐 SSE bridge on http://127.0.0.1:${CFG.ssePort}/events`);
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  log("[SRV] 🟢 cursor-orchestrator-mcp v2.0 running on stdio");
}

main().catch((e) => {
  process.stderr.write(
    `Fatal: ${e instanceof Error ? e.message : e}\n`
  );
  process.exit(1);
});
