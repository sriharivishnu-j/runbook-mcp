// ─── src/tools/search.ts ─── MCP tool: search_runbooks, get_runbook, list_runbooks ───

import { z } from "zod";
import type { RunbookRegistry } from "../registry.js";

// ─── search_runbooks ───

export const searchRunbooksSchema = {
  name: "search_runbooks",
  description:
    "Search for runbooks matching an incident description or keyword across all configured sources (GitHub, Azure DevOps, Confluence, Notion, Filesystem)",
  inputSchema: {
    type: "object" as const,
    properties: {
      query: {
        type: "string",
        description: "Incident description or keyword to search for",
      },
      source: {
        type: "string",
        description: "Filter by specific source name (optional)",
      },
      limit: {
        type: "number",
        description: "Maximum number of results to return (default: 5)",
      },
    },
    required: ["query"],
  },
};

export const searchRunbooksInputSchema = z.object({
  query: z.string().min(1, "Query is required"),
  source: z.string().optional(),
  limit: z.number().int().min(1).max(50).optional().default(5),
});

export async function handleSearchRunbooks(
  registry: RunbookRegistry,
  args: z.infer<typeof searchRunbooksInputSchema>
) {
  const results = await registry.findBestMatch(args.query);

  let filtered = results;
  if (args.source) {
    filtered = results.filter(
      (r) => r.sourceName.toLowerCase() === args.source!.toLowerCase()
    );
  }

  const limited = filtered.slice(0, args.limit);

  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          {
            query: args.query,
            totalResults: limited.length,
            results: limited.map((r) => ({
              id: r.id,
              title: r.title,
              description: r.description,
              source: r.source,
              sourceName: r.sourceName,
              url: r.url,
              tags: r.tags,
              stepCount: r.steps.length,
              severity: r.severity || null,
            })),
          },
          null,
          2
        ),
      },
    ],
  };
}

// ─── get_runbook ───

export const getRunbookSchema = {
  name: "get_runbook",
  description: "Get full details of a runbook including all steps",
  inputSchema: {
    type: "object" as const,
    properties: {
      id: {
        type: "string",
        description: "Runbook ID from search results",
      },
      source: {
        type: "string",
        description: "Source name from search results",
      },
    },
    required: ["id", "source"],
  },
};

export const getRunbookInputSchema = z.object({
  id: z.string().min(1, "Runbook ID is required"),
  source: z.string().min(1, "Source name is required"),
});

export async function handleGetRunbook(
  registry: RunbookRegistry,
  args: z.infer<typeof getRunbookInputSchema>
) {
  const runbook = await registry.getFromSource(args.source, args.id);

  if (!runbook) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: `Runbook "${args.id}" not found in source "${args.source}"`,
          }),
        },
      ],
      isError: true,
    };
  }

  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          {
            id: runbook.id,
            title: runbook.title,
            description: runbook.description,
            source: runbook.source,
            sourceName: runbook.sourceName,
            url: runbook.url,
            tags: runbook.tags,
            severity: runbook.severity || null,
            owner: runbook.owner || null,
            lastUpdated: runbook.lastUpdated || null,
            stepCount: runbook.steps.length,
            steps: runbook.steps.map((s) => ({
              id: s.id,
              order: s.order,
              title: s.title,
              description: s.description,
              command: s.command || null,
              requiresApproval: s.requiresApproval,
              category: s.category,
              expectedOutcome: s.expectedOutcome || null,
              estimatedMinutes: s.estimatedMinutes || null,
            })),
          },
          null,
          2
        ),
      },
    ],
  };
}

// ─── list_runbooks ───

export const listRunbooksSchema = {
  name: "list_runbooks",
  description: "List all available runbooks across all configured sources",
  inputSchema: {
    type: "object" as const,
    properties: {
      source: {
        type: "string",
        description: "Filter to one source name (optional)",
      },
      tags: {
        type: "array",
        items: { type: "string" },
        description: "Filter by tags (optional)",
      },
    },
    required: [],
  },
};

export const listRunbooksInputSchema = z.object({
  source: z.string().optional(),
  tags: z.array(z.string()).optional(),
});

export async function handleListRunbooks(
  registry: RunbookRegistry,
  args: z.infer<typeof listRunbooksInputSchema>
) {
  let runbooks = await registry.listAll();

  // Filter by source
  if (args.source) {
    runbooks = runbooks.filter(
      (r) => r.sourceName.toLowerCase() === args.source!.toLowerCase()
    );
  }

  // Filter by tags
  if (args.tags && args.tags.length > 0) {
    const lowerTags = args.tags.map((t) => t.toLowerCase());
    runbooks = runbooks.filter((r) =>
      r.tags.some((tag) => lowerTags.includes(tag.toLowerCase()))
    );
  }

  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          {
            totalRunbooks: runbooks.length,
            availableSources: registry.getSourceNames(),
            runbooks: runbooks.map((r) => ({
              id: r.id,
              title: r.title,
              description: r.description,
              source: r.source,
              sourceName: r.sourceName,
              tags: r.tags,
              stepCount: r.steps.length,
              severity: r.severity || null,
            })),
          },
          null,
          2
        ),
      },
    ],
  };
}
