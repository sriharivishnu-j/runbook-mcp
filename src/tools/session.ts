// ─── src/tools/session.ts ─── MCP tools: start_incident_session, get_next_step ───

import { z } from "zod";
import type { SessionManager } from "../session.js";
import type { RunbookRegistry } from "../registry.js";
import type { AlertContext, RunbookStep } from "../types.js";

// ─── start_incident_session ───

export const startSessionSchema = {
  name: "start_incident_session",
  description:
    "Start a new incident response session from a runbook. Returns session ID and first step to execute.",
  inputSchema: {
    type: "object" as const,
    properties: {
      runbookId: {
        type: "string",
        description: "Runbook ID to start a session from",
      },
      source: {
        type: "string",
        description: "Source name where the runbook is located",
      },
      alertContext: {
        type: "object",
        description: "Optional alert details from PagerDuty/OpsGenie/generic",
        properties: {
          source: {
            type: "string",
            enum: ["pagerduty", "opsgenie", "generic"],
          },
          incidentId: { type: "string" },
          title: { type: "string" },
          severity: { type: "string" },
          triggeredAt: { type: "string" },
          affectedServices: {
            type: "array",
            items: { type: "string" },
          },
        },
      },
    },
    required: ["runbookId", "source"],
  },
};

export const startSessionInputSchema = z.object({
  runbookId: z.string().min(1, "Runbook ID is required"),
  source: z.string().min(1, "Source name is required"),
  alertContext: z
    .object({
      source: z.enum(["pagerduty", "opsgenie", "generic"]).optional(),
      incidentId: z.string().optional(),
      title: z.string().optional(),
      severity: z.string().optional(),
      triggeredAt: z.string().optional(),
      affectedServices: z.array(z.string()).optional(),
    })
    .optional(),
});

export async function handleStartSession(
  sessionManager: SessionManager,
  registry: RunbookRegistry,
  args: z.infer<typeof startSessionInputSchema>
) {
  // Fetch the runbook
  const runbook = await registry.getFromSource(args.source, args.runbookId);
  if (!runbook) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: `Runbook "${args.runbookId}" not found in source "${args.source}"`,
            availableSources: registry.getSourceNames(),
          }),
        },
      ],
      isError: true,
    };
  }

  if (runbook.steps.length === 0) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: `Runbook "${runbook.title}" has no parseable steps. Check runbook format.`,
          }),
        },
      ],
      isError: true,
    };
  }

  // Build alert context
  let alertContext: AlertContext | undefined;
  if (args.alertContext) {
    alertContext = {
      source: args.alertContext.source || "generic",
      incidentId: args.alertContext.incidentId,
      title: args.alertContext.title,
      severity: args.alertContext.severity,
      triggeredAt: args.alertContext.triggeredAt,
      affectedServices: args.alertContext.affectedServices,
    };
  }

  // Create session
  const session = sessionManager.createSession(runbook, alertContext);

  // Get first step
  const firstStep = sessionManager.getNextStep(session, runbook);

  if (!firstStep) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: "No steps available in runbook",
          }),
        },
      ],
      isError: true,
    };
  }

  // Check if first step requires approval
  if (firstStep.requiresApproval && session.pendingApprovalStep === firstStep.id) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(
            {
              message: "🚨 Incident session started. First step requires human approval.",
              sessionId: session.id,
              runbook: {
                id: runbook.id,
                title: runbook.title,
                totalSteps: runbook.steps.length,
              },
              firstStep: {
                id: firstStep.id,
                order: firstStep.order,
                title: firstStep.title,
                description: firstStep.description,
                command: firstStep.command || null,
                category: firstStep.category,
                requiresApproval: true,
                warning: `⚠️ Step ${firstStep.order} '${firstStep.title}' requires human approval before executing. This step is marked dangerous. Use approve_step tool with sessionId="${session.id}" and stepId="${firstStep.id}" to approve.`,
              },
              alertContext: alertContext || null,
            },
            null,
            2
          ),
        },
      ],
    };
  }

  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          {
            message: "🚨 Incident session started. Execute the first step below.",
            sessionId: session.id,
            runbook: {
              id: runbook.id,
              title: runbook.title,
              totalSteps: runbook.steps.length,
            },
            firstStep: formatStep(firstStep),
            instructions:
              "Execute this step and use complete_step to record the result. Then use get_next_step to proceed.",
            alertContext: alertContext || null,
          },
          null,
          2
        ),
      },
    ],
  };
}

// ─── get_next_step ───

export const getNextStepSchema = {
  name: "get_next_step",
  description: "Get the next step to execute in an active incident session",
  inputSchema: {
    type: "object" as const,
    properties: {
      sessionId: {
        type: "string",
        description: "Session ID",
      },
    },
    required: ["sessionId"],
  },
};

export const getNextStepInputSchema = z.object({
  sessionId: z.string().min(1, "Session ID is required"),
});

export async function handleGetNextStep(
  sessionManager: SessionManager,
  registry: RunbookRegistry,
  args: z.infer<typeof getNextStepInputSchema>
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

  if (session.status === "resolved") {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            message: "✅ This session has been resolved.",
            sessionId: args.sessionId,
            status: "resolved",
            completedSteps: session.completedSteps.length,
          }),
        },
      ],
    };
  }

  if (session.status === "aborted") {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            message: "⛔ This session was aborted.",
            sessionId: args.sessionId,
            status: "aborted",
          }),
        },
      ],
    };
  }

  // Get runbook
  const runbook = await registry.getFromSource(session.source, session.runbookId);
  if (!runbook) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: `Unable to fetch runbook "${session.runbookId}" from "${session.source}"`,
          }),
        },
      ],
      isError: true,
    };
  }

  const nextStep = sessionManager.getNextStep(session, runbook);

  if (!nextStep) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(
            {
              message:
                "🎉 All steps complete! Use generate_postmortem to create a post-mortem report, or resolve the session.",
              sessionId: args.sessionId,
              completedSteps: session.completedSteps.length,
              totalSteps: runbook.steps.length,
            },
            null,
            2
          ),
        },
      ],
    };
  }

  // Check if step requires approval and is pending
  const updatedSession = sessionManager.getSession(args.sessionId)!;
  if (nextStep.requiresApproval && updatedSession.pendingApprovalStep === nextStep.id) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(
            {
              message: `⚠️ Step ${nextStep.order} '${nextStep.title}' requires human approval before executing.`,
              sessionId: args.sessionId,
              step: {
                ...formatStep(nextStep),
                approvalRequired: true,
                warning: `This step is marked dangerous (may contain destructive operations). Use approve_step tool with sessionId="${args.sessionId}" and stepId="${nextStep.id}" to approve.`,
              },
              progress: {
                completedSteps: updatedSession.completedSteps.length,
                totalSteps: runbook.steps.length,
              },
            },
            null,
            2
          ),
        },
      ],
    };
  }

  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          {
            message: `▶️ Next step to execute:`,
            sessionId: args.sessionId,
            step: formatStep(nextStep),
            progress: {
              completedSteps: updatedSession.completedSteps.length,
              totalSteps: runbook.steps.length,
            },
            instructions:
              "Execute this step and use complete_step to record the result.",
          },
          null,
          2
        ),
      },
    ],
  };
}

function formatStep(step: RunbookStep) {
  return {
    id: step.id,
    order: step.order,
    title: step.title,
    description: step.description,
    command: step.command || null,
    category: step.category,
    requiresApproval: step.requiresApproval,
    expectedOutcome: step.expectedOutcome || null,
    estimatedMinutes: step.estimatedMinutes || null,
  };
}
