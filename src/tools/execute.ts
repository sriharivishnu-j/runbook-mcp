// ─── src/tools/execute.ts ─── MCP tool: execute_step (complete_step + approve_step) ───

import { z } from "zod";
import type { SessionManager } from "../session.js";
import type { RunbookRegistry } from "../registry.js";
import type { RunbookStep } from "../types.js";

// ─── approve_step ───

export const approveStepSchema = {
  name: "approve_step",
  description:
    "Approve a dangerous step that requires human confirmation before execution",
  inputSchema: {
    type: "object" as const,
    properties: {
      sessionId: {
        type: "string",
        description: "Session ID",
      },
      stepId: {
        type: "string",
        description: "Step ID to approve",
      },
      approvedBy: {
        type: "string",
        description: "Name/email of the approver (optional)",
      },
    },
    required: ["sessionId", "stepId"],
  },
};

export const approveStepInputSchema = z.object({
  sessionId: z.string().min(1, "Session ID is required"),
  stepId: z.string().min(1, "Step ID is required"),
  approvedBy: z.string().optional(),
});

export async function handleApproveStep(
  sessionManager: SessionManager,
  registry: RunbookRegistry,
  args: z.infer<typeof approveStepInputSchema>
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

  if (session.status !== "active") {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: `Session is ${session.status}. Cannot approve steps on inactive sessions.`,
          }),
        },
      ],
      isError: true,
    };
  }

  const approved = sessionManager.approveStep(args.sessionId, args.stepId);
  if (!approved) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: `Step ${args.stepId} is not pending approval in session ${args.sessionId}`,
            pendingStep: session.pendingApprovalStep || "none",
          }),
        },
      ],
      isError: true,
    };
  }

  // Get the step details from the runbook
  const runbook = await registry.getFromSource(session.source, session.runbookId);
  const step = runbook?.steps.find((s) => s.id === args.stepId);

  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          {
            message: `✅ Step approved${args.approvedBy ? ` by ${args.approvedBy}` : ""}. Proceed with execution.`,
            sessionId: args.sessionId,
            stepId: args.stepId,
            stepTitle: step?.title || "Unknown",
            instruction: step?.command
              ? `Proceed with: ${step.command}`
              : `Proceed with: ${step?.description || "Execute the approved step"}`,
          },
          null,
          2
        ),
      },
    ],
  };
}

// ─── complete_step ───

export const completeStepSchema = {
  name: "complete_step",
  description: "Mark a step as completed and record the result",
  inputSchema: {
    type: "object" as const,
    properties: {
      sessionId: {
        type: "string",
        description: "Session ID",
      },
      stepId: {
        type: "string",
        description: "Step ID to mark as complete",
      },
      result: {
        type: "string",
        description: "What happened / output observed",
      },
      success: {
        type: "boolean",
        description: "Did the step succeed?",
      },
    },
    required: ["sessionId", "stepId", "result", "success"],
  },
};

export const completeStepInputSchema = z.object({
  sessionId: z.string().min(1, "Session ID is required"),
  stepId: z.string().min(1, "Step ID is required"),
  result: z.string().min(1, "Result is required"),
  success: z.boolean(),
});

export async function handleCompleteStep(
  sessionManager: SessionManager,
  registry: RunbookRegistry,
  args: z.infer<typeof completeStepInputSchema>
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

  if (session.status !== "active") {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: `Session is ${session.status}. Cannot complete steps on inactive sessions.`,
          }),
        },
      ],
      isError: true,
    };
  }

  // Complete the step
  sessionManager.completeStep(args.sessionId, args.stepId, args.result, args.success);

  // Get runbook for next step
  const runbook = await registry.getFromSource(session.source, session.runbookId);
  if (!runbook) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            message: `Step ${args.stepId} completed. Unable to fetch runbook for next step.`,
            success: args.success,
          }),
        },
      ],
    };
  }

  // Check if step failed
  if (!args.success) {
    // Look for rollback steps
    const rollbackSteps = runbook.steps.filter((s) => s.category === "rollback");
    const nextStep = sessionManager.getNextStep(session, runbook);

    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(
            {
              message: `❌ Step failed. Consider executing rollback steps.`,
              failedStepId: args.stepId,
              result: args.result,
              rollbackStepsAvailable: rollbackSteps.length,
              rollbackSteps: rollbackSteps.map((s) => ({
                id: s.id,
                order: s.order,
                title: s.title,
                description: s.description,
                command: s.command || null,
              })),
              nextStep: nextStep ? formatStep(nextStep) : null,
              suggestion: rollbackSteps.length > 0
                ? "Rollback steps are available. Consider executing them before proceeding."
                : "No rollback steps defined. Proceed with caution or abort the session.",
            },
            null,
            2
          ),
        },
      ],
    };
  }

  // Get next step
  const updatedSession = sessionManager.getSession(args.sessionId)!;
  const nextStep = sessionManager.getNextStep(updatedSession, runbook);

  if (!nextStep) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(
            {
              message:
                "✅ All steps complete! Use generate_postmortem to create a post-mortem report.",
              sessionId: args.sessionId,
              completedSteps: updatedSession.completedSteps.length,
              totalSteps: runbook.steps.length,
            },
            null,
            2
          ),
        },
      ],
    };
  }

  // Check if next step needs approval
  if (nextStep.requiresApproval && updatedSession.pendingApprovalStep === nextStep.id) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(
            {
              message: `✅ Step completed. Next step requires approval.`,
              completedStepId: args.stepId,
              nextStep: {
                ...formatStep(nextStep),
                approvalRequired: true,
                warning: `⚠️ Step ${nextStep.order} '${nextStep.title}' requires human approval before executing. This step is marked dangerous. Use approve_step tool to approve.`,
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
            message: `✅ Step completed successfully. Proceed with next step.`,
            completedStepId: args.stepId,
            nextStep: formatStep(nextStep),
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
