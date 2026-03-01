# cursor-orchestrator-mcp

MCP server for Cursor Background Agents: watchdog polling, auto-nudge/restart, SSE bridge for dashboards, Agent² bridge.

## Install

```bash
cd orchestrator-mcp
npm install
```

## Run

```bash
npx tsx server.ts
```

## Cursor MCP config

Add to `C:\Users\<you>\.cursor\mcp.json` (or `~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "cursor-orchestrator": {
      "command": "npx",
      "args": ["tsx", "E:/heartbeat/orchestrator-mcp/server.ts"],
      "env": {
        "CURSOR_API_KEY": "your-api-key",
        "CURSOR_API_URL": "https://api.cursor.com",
        "AGENT2_URL": "http://localhost:9000",
        "WATCHDOG_INTERVAL_MS": "10000",
        "STALE_THRESHOLD_MS": "30000",
        "MAX_RETRIES": "3",
        "SSE_PORT": "3141"
      }
    }
  }
}
```

Use the absolute path to `server.ts` in your project.

## Endpoints

- **SSE** `http://127.0.0.1:3141/events` — Real-time agent registry updates for dashboards
- **Status** `http://127.0.0.1:3141/status` — JSON status (watchdog, agent count, SSE clients)
