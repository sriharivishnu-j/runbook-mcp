#!/usr/bin/env node
// ─── src/index.ts ─── MCP Server entry point for @global-packages/runbook-mcp ───

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

import { loadConfig } from "./config.js";
import { RunbookRegistry } from "./registry.js";
import { SessionManager } from "./session.js";

// Tool schemas and handlers
import {
  searchRunbooksSchema,
  searchRunbooksInputSchema,
  handleSearchRunbooks,
  getRunbookSchema,
  getRunbookInputSchema,
  handleGetRunbook,
  listRunbooksSchema,
  listRunbooksInputSchema,
  handleListRunbooks,
} from "./tools/search.js";

import {
  startSessionSchema,
  startSessionInputSchema,
  handleStartSession,
  getNextStepSchema,
  getNextStepInputSchema,
  handleGetNextStep,
} from "./tools/session.js";

import {
  approveStepSchema,
  approveStepInputSchema,
  handleApproveStep,
  completeStepSchema,
  completeStepInputSchema,
  handleCompleteStep,
} from "./tools/execute.js";

import {
  generatePostmortemSchema,
  generatePostmortemInputSchema,
  handleGeneratePostmortem,
} from "./tools/postmortem.js";

// ─── All tool definitions ───

const ALL_TOOLS = [
  searchRunbooksSchema,
  getRunbookSchema,
  listRunbooksSchema,
  startSessionSchema,
  getNextStepSchema,
  approveStepSchema,
  completeStepSchema,
  generatePostmortemSchema,
];

// ─── Main ───

async function main(): Promise<void> {
  process.stderr.write("\n🚀 @global-packages/runbook-mcp v1.0.0\n");
  process.stderr.write("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n");

  // 1. Load config
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    process.stderr.write(`\n❌ Configuration error:\n${String(error)}\n`);
    process.exit(1);
  }

  // 2. Initialize RunbookRegistry
  const registry = new RunbookRegistry(config);

  // 3. Initialize SessionManager
  const sessionManager = new SessionManager(config.sessionStoragePath);

  // 4. Create MCP Server
  const server = new Server(
    { name: "runbook-mcp", version: "1.0.0" },
    { capabilities: { tools: {} } }
  );

  // 5. Register ListTools handler
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return { tools: ALL_TOOLS };
  });

  // 6. Register CallTool handler
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;

    try {
      switch (name) {
        // ─── Search & Discovery ───
        case "search_runbooks": {
          const parsed = searchRunbooksInputSchema.parse(args);
          return await handleSearchRunbooks(registry, parsed);
        }

        case "get_runbook": {
          const parsed = getRunbookInputSchema.parse(args);
          return await handleGetRunbook(registry, parsed);
        }

        case "list_runbooks": {
          const parsed = listRunbooksInputSchema.parse(args);
          return await handleListRunbooks(registry, parsed);
        }

        // ─── Session Management ───
        case "start_incident_session": {
          const parsed = startSessionInputSchema.parse(args);
          return await handleStartSession(sessionManager, registry, parsed);
        }

        case "get_next_step": {
          const parsed = getNextStepInputSchema.parse(args);
          return await handleGetNextStep(sessionManager, registry, parsed);
        }

        // ─── Step Execution ───
        case "approve_step": {
          const parsed = approveStepInputSchema.parse(args);
          return await handleApproveStep(sessionManager, registry, parsed);
        }

        case "complete_step": {
          const parsed = completeStepInputSchema.parse(args);
          return await handleCompleteStep(sessionManager, registry, parsed);
        }

        // ─── Post-mortem ───
        case "generate_postmortem": {
          const parsed = generatePostmortemInputSchema.parse(args);
          return await handleGeneratePostmortem(sessionManager, registry, parsed);
        }

        default:
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({
                  error: `Unknown tool: ${name}`,
                  availableTools: ALL_TOOLS.map((t) => t.name),
                }),
              },
            ],
            isError: true,
          };
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      process.stderr.write(`❌ Tool "${name}" error: ${errorMessage}\n`);

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify({
              error: errorMessage,
              tool: name,
            }),
          },
        ],
        isError: true,
      };
    }
  });

  // 7. Connect via StdioServerTransport
  const transport = new StdioServerTransport();
  await server.connect(transport);

  process.stderr.write("✅ MCP server connected via stdio\n");
  process.stderr.write(`📋 ${ALL_TOOLS.length} tools registered\n`);
  process.stderr.write("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n");
}

// Run
main().catch((error) => {
  process.stderr.write(`\n💀 Fatal error: ${String(error)}\n`);
  process.exit(1);
});
