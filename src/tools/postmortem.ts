// ─── src/tools/postmortem.ts ─── MCP tool: generate_postmortem ───

import { z } from "zod";
import type { SessionManager } from "../session.js";
import type { RunbookRegistry } from "../registry.js";
import { generatePostMortem } from "../postmortem.js";

export const generatePostmortemSchema = {
  name: "generate_postmortem",
  description:
    "Generate a structured post-mortem document from the incident session timeline",
  inputSchema: {
    type: "object" as const,
    properties: {
      sessionId: {
        type: "string",
        description: "Session ID to generate post-mortem for",
      },
      resolveSession: {
        type: "boolean",
        description: "Also mark the session as resolved (default: false)",
      },
    },
    required: ["sessionId"],
  },
};

export const generatePostmortemInputSchema = z.object({
  sessionId: z.string().min(1, "Session ID is required"),
  resolveSession: z.boolean().optional().default(false),
});

export async function handleGeneratePostmortem(
  sessionManager: SessionManager,
  registry: RunbookRegistry,
  args: z.infer<typeof generatePostmortemInputSchema>
) {
  const session = sessionManager.getSession(args.sessionId);
  if (!session) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({ error: `Session not found: ${args.sessionId}` }),
        },
      ],
      isError: true,
    };
  }

  // Get the runbook
  const runbook = await registry.getFromSource(session.source, session.runbookId);
  if (!runbook) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: `Unable to fetch runbook "${session.runbookId}" from "${session.source}". Post-mortem cannot be generated without runbook context.`,
          }),
        },
      ],
      isError: true,
    };
  }

  // Optionally resolve the session
  if (args.resolveSession && session.status === "active") {
    sessionManager.resolveSession(args.sessionId);
  }

  // Get the possibly-updated session
  const updatedSession = sessionManager.getSession(args.sessionId)!;

  // Generate the post-mortem
  const postMortem = generatePostMortem(updatedSession, runbook);

  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          {
            message: "📄 Post-mortem generated successfully",
            sessionId: args.sessionId,
            sessionStatus: updatedSession.status,
            postMortem,
            summary: {
              totalSteps: runbook.steps.length,
              completedSteps: updatedSession.completedSteps.length,
              skippedSteps: runbook.steps.length - updatedSession.completedSteps.length,
              timelineEntries: updatedSession.timeline.length,
            },
          },
          null,
          2
        ),
      },
    ],
  };
}
