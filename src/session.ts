// ─── src/session.ts ─── IncidentSession state machine ───

import { v4 as uuidv4 } from "uuid";
import * as fs from "fs-extra";
import * as path from "path";
import * as os from "os";
import type { IncidentSession, Runbook, RunbookStep, AlertContext, TimelineEntry } from "./types.js";

export class SessionManager {
  private sessions: Map<string, IncidentSession> = new Map();
  private storagePath: string;

  constructor(storagePath?: string) {
    this.storagePath = storagePath || path.join(os.homedir(), ".runbook-mcp", "sessions");
    // Ensure directory exists
    fs.ensureDirSync(this.storagePath);
    // Load existing sessions from disk
    this.loadSessions();
  }

  /**
   * Create a new incident session from a runbook.
   */
  createSession(runbook: Runbook, alertContext?: AlertContext): IncidentSession {
    const session: IncidentSession = {
      id: uuidv4(),
      runbookId: runbook.id,
      runbookTitle: runbook.title,
      source: runbook.sourceName,
      startedAt: new Date().toISOString(),
      completedSteps: [],
      pendingApprovalStep: undefined,
      timeline: [
        {
          timestamp: new Date().toISOString(),
          actor: "ai",
          action: `Session started with runbook: ${runbook.title}`,
          success: true,
        },
      ],
      status: "active",
      alertContext,
    };

    if (alertContext) {
      session.timeline.push({
        timestamp: new Date().toISOString(),
        actor: "ai",
        action: `Alert context attached: ${alertContext.source} — ${alertContext.title || alertContext.incidentId || "unknown"}`,
        success: true,
      });
    }

    this.sessions.set(session.id, session);
    this.persistSession(session);

    process.stderr.write(`📋 Created session ${session.id} for runbook "${runbook.title}"\n`);
    return session;
  }

  /**
   * Get a session by ID.
   */
  getSession(sessionId: string): IncidentSession | null {
    return this.sessions.get(sessionId) || null;
  }

  /**
   * Get all sessions, optionally filtered by status.
   */
  getAllSessions(status?: IncidentSession["status"]): IncidentSession[] {
    const all = Array.from(this.sessions.values());
    if (status) {
      return all.filter((s) => s.status === status);
    }
    return all;
  }

  /**
   * Get the next step to execute in a session.
   * Returns null if all steps are done.
   * If the next step requires approval and hasn't been approved, sets pendingApprovalStep.
   */
  getNextStep(session: IncidentSession, runbook: Runbook): RunbookStep | null {
    // Find the first step not yet completed (in order)
    const sortedSteps = [...runbook.steps].sort((a, b) => a.order - b.order);

    for (const step of sortedSteps) {
      if (!session.completedSteps.includes(step.id)) {
        // Check if this step requires approval
        if (step.requiresApproval && session.pendingApprovalStep !== step.id) {
          // Set as pending approval — don't return it yet
          session.pendingApprovalStep = step.id;
          this.persistSession(session);
          return step; // Return step info but caller must check pendingApprovalStep
        }

        return step;
      }
    }

    return null; // All steps complete
  }

  /**
   * Approve a step that requires human confirmation.
   */
  approveStep(sessionId: string, stepId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) {
      process.stderr.write(`❌ Session not found: ${sessionId}\n`);
      return false;
    }

    if (session.pendingApprovalStep !== stepId) {
      process.stderr.write(
        `❌ Step ${stepId} is not pending approval. Pending: ${session.pendingApprovalStep || "none"}\n`
      );
      return false;
    }

    // Clear the pending approval
    session.pendingApprovalStep = undefined;

    // Add timeline entry
    session.timeline.push({
      timestamp: new Date().toISOString(),
      actor: "human",
      action: `Approved dangerous step: ${stepId}`,
      stepId,
      success: true,
    });

    this.persistSession(session);
    process.stderr.write(`✅ Step ${stepId} approved in session ${sessionId}\n`);
    return true;
  }

  /**
   * Mark a step as completed with its result.
   */
  completeStep(sessionId: string, stepId: string, result: string, success: boolean): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    if (session.status !== "active") {
      throw new Error(`Session ${sessionId} is not active (status: ${session.status})`);
    }

    // Add to completed steps
    if (!session.completedSteps.includes(stepId)) {
      session.completedSteps.push(stepId);
    }

    // Clear pending approval if this step was pending
    if (session.pendingApprovalStep === stepId) {
      session.pendingApprovalStep = undefined;
    }

    // Add timeline entry
    session.timeline.push({
      timestamp: new Date().toISOString(),
      actor: "ai",
      action: success ? `Completed step: ${stepId}` : `Step failed: ${stepId}`,
      stepId,
      result,
      success,
    });

    this.persistSession(session);
  }

  /**
   * Mark session as resolved.
   */
  resolveSession(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    session.status = "resolved";
    session.timeline.push({
      timestamp: new Date().toISOString(),
      actor: "ai",
      action: "Incident resolved",
      success: true,
    });

    this.persistSession(session);
    process.stderr.write(`✅ Session ${sessionId} resolved\n`);
  }

  /**
   * Abort session with a reason.
   */
  abortSession(sessionId: string, reason: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    session.status = "aborted";
    session.timeline.push({
      timestamp: new Date().toISOString(),
      actor: "ai",
      action: `Session aborted: ${reason}`,
      success: false,
    });

    this.persistSession(session);
    process.stderr.write(`⛔ Session ${sessionId} aborted: ${reason}\n`);
  }

  /**
   * Check if all steps in a runbook are completed.
   */
  isComplete(session: IncidentSession, runbook: Runbook): boolean {
    return runbook.steps.every((step) => session.completedSteps.includes(step.id));
  }

  /**
   * Persist session to disk atomically (write to temp file, then rename).
   */
  private persistSession(session: IncidentSession): void {
    try {
      const filePath = path.join(this.storagePath, `${session.id}.json`);
      const tempPath = `${filePath}.tmp`;

      fs.writeFileSync(tempPath, JSON.stringify(session, null, 2), "utf-8");
      fs.renameSync(tempPath, filePath);
    } catch (error) {
      process.stderr.write(`❌ Failed to persist session ${session.id}: ${String(error)}\n`);
    }
  }

  /**
   * Load all sessions from disk.
   */
  private loadSessions(): void {
    try {
      if (!fs.existsSync(this.storagePath)) return;

      const files = fs.readdirSync(this.storagePath);
      let loadedCount = 0;

      for (const file of files) {
        if (file.endsWith(".json") && !file.endsWith(".tmp")) {
          try {
            const filePath = path.join(this.storagePath, file);
            const raw = fs.readFileSync(filePath, "utf-8");
            const session = JSON.parse(raw) as IncidentSession;
            this.sessions.set(session.id, session);
            loadedCount++;
          } catch {
            process.stderr.write(`⚠️  Failed to load session file: ${file}\n`);
          }
        }
      }

      if (loadedCount > 0) {
        process.stderr.write(`📂 Loaded ${loadedCount} existing session(s) from disk\n`);
      }
    } catch (error) {
      process.stderr.write(`⚠️  Failed to load sessions: ${String(error)}\n`);
    }
  }
}
