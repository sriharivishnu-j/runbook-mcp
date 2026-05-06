// ─── src/adapters/base.ts ─── Abstract RunbookAdapter + markdown parsing utilities ───

import { v4 as uuidv4 } from "uuid";
import type { Runbook, RunbookStep, SourceType } from "../types.js";

/** Dangerous keywords that require human approval before execution */
const DANGEROUS_KEYWORDS = [
  "restart", "delete", "drop", "kill", "failover",
  "rollback", "reboot", "terminate", "disable", "flush",
  "drain", "purge", "destroy", "shutdown", "force",
  "remove", "truncate", "wipe",
];

/** Category detection patterns */
const CATEGORY_PATTERNS: Array<{ pattern: RegExp; category: RunbookStep["category"] }> = [
  { pattern: /diagnos|check|inspect|investigat|analyz|monitor|observ|log|metric/i, category: "diagnosis" },
  { pattern: /mitigat|fix|resolv|repair|patch|heal|recover/i, category: "mitigation" },
  { pattern: /rollback|revert|restore|undo|fallback/i, category: "rollback" },
  { pattern: /verif|confirm|test|validat|assert|ensure/i, category: "verify" },
  { pattern: /notif|escalat|alert|page|communicat|slack|email/i, category: "notify" },
];

/**
 * Abstract base class for all runbook source adapters.
 * Each adapter implements fetching, listing, and searching runbooks from its source.
 */
export abstract class RunbookAdapter {
  abstract readonly sourceType: SourceType;
  abstract readonly sourceName: string;

  abstract listRunbooks(): Promise<Runbook[]>;
  abstract getRunbook(id: string): Promise<Runbook | null>;
  abstract searchRunbooks(query: string): Promise<Runbook[]>;
}

/**
 * Parse markdown content into structured RunbookStep objects.
 * Detects numbered steps, code blocks, expected outcomes, dangerous operations.
 */
export function parseMarkdownSteps(markdown: string): RunbookStep[] {
  const steps: RunbookStep[] = [];
  const lines = markdown.split("\n");

  let currentStep: Partial<RunbookStep> | null = null;
  let stepOrder = 0;
  let inCodeBlock = false;
  let codeBlockContent = "";
  let descriptionLines: string[] = [];

  function finalizeStep(): void {
    if (currentStep && currentStep.title) {
      stepOrder++;
      const description = descriptionLines.join("\n").trim();
      const combined = `${currentStep.title} ${description} ${currentStep.command || ""}`;

      // Detect category
      let category: RunbookStep["category"] = "manual";
      for (const { pattern, category: cat } of CATEGORY_PATTERNS) {
        if (pattern.test(combined)) {
          category = cat;
          break;
        }
      }

      // Detect dangerous operations
      const requiresApproval = DANGEROUS_KEYWORDS.some((kw) =>
        combined.toLowerCase().includes(kw)
      );

      // Parse estimated minutes from description
      let estimatedMinutes: number | undefined;
      const timeMatch = combined.match(/(\d+)\s*min/i);
      if (timeMatch) {
        estimatedMinutes = parseInt(timeMatch[1]!, 10);
      }

      steps.push({
        id: currentStep.id || uuidv4(),
        order: stepOrder,
        title: currentStep.title!,
        description: description || currentStep.title!,
        command: currentStep.command,
        requiresApproval,
        category,
        expectedOutcome: currentStep.expectedOutcome,
        estimatedMinutes,
      });

      // Reset
      descriptionLines = [];
    }
  }

  for (const line of lines) {
    const trimmed = line.trim();

    // Handle code blocks
    if (trimmed.startsWith("```")) {
      if (inCodeBlock) {
        // End of code block
        inCodeBlock = false;
        if (currentStep) {
          currentStep.command = codeBlockContent.trim();
        }
        codeBlockContent = "";
      } else {
        // Start of code block
        inCodeBlock = true;
        codeBlockContent = "";
      }
      continue;
    }

    if (inCodeBlock) {
      codeBlockContent += line + "\n";
      continue;
    }

    // Detect step headers: "## Step 1: ...", "### Step: ...", "1. Step title"
    const numberedStepMatch = trimmed.match(/^(\d+)\.\s+(.+)/);
    const headingStepMatch = trimmed.match(/^#{2,4}\s+(?:Step\s*\d*[:\s]*)?(.+)/i);

    if (numberedStepMatch) {
      finalizeStep();
      currentStep = {
        id: uuidv4(),
        title: numberedStepMatch[2]!.trim(),
      };
      descriptionLines = [];
      continue;
    }

    if (headingStepMatch && !trimmed.startsWith("# ") ) {
      // Only treat ## and below as steps, # is the document title
      finalizeStep();
      currentStep = {
        id: uuidv4(),
        title: headingStepMatch[1]!.trim(),
      };
      descriptionLines = [];
      continue;
    }

    // Detect expected outcome
    if (trimmed.toLowerCase().startsWith("expected:") && currentStep) {
      currentStep.expectedOutcome = trimmed.slice("expected:".length).trim();
      continue;
    }

    // Accumulate description for current step
    if (currentStep && trimmed.length > 0) {
      descriptionLines.push(trimmed);
    }
  }

  // Finalize last step
  finalizeStep();

  return steps;
}

/**
 * Extract tags from document content.
 * Matches patterns like "tags: db, payment, p1" or "labels: ..." at top of document.
 */
export function extractTags(content: string): string[] {
  const tags: string[] = [];
  const lines = content.split("\n").slice(0, 20); // Only check first 20 lines

  for (const line of lines) {
    const trimmed = line.trim().toLowerCase();

    // Match "tags: x, y, z" or "labels: x, y, z"
    const tagMatch = trimmed.match(/^(?:tags|labels|keywords)\s*:\s*(.+)/i);
    if (tagMatch) {
      const rawTags = tagMatch[1]!.split(/[,;]/).map((t) => t.trim()).filter(Boolean);
      tags.push(...rawTags);
    }

    // Match YAML frontmatter tags
    const yamlTagMatch = trimmed.match(/^-\s+(\w[\w-]*)/);
    if (yamlTagMatch && tags.length > 0) {
      // Only add if we've already found a tags: line (YAML list continuation)
      tags.push(yamlTagMatch[1]!);
    }
  }

  // Detect severity from tags
  const severityPatterns = ["p1", "p2", "p3", "p4", "sev1", "sev2", "sev3", "sev4"];
  for (const line of lines) {
    const trimmed = line.trim().toLowerCase();
    for (const sev of severityPatterns) {
      if (trimmed.includes(sev) && !tags.includes(sev)) {
        tags.push(sev);
      }
    }
  }

  return [...new Set(tags)]; // Deduplicate
}

/**
 * Extract the severity from tags or content.
 */
export function extractSeverity(tags: string[], content: string): "P1" | "P2" | "P3" | "P4" | undefined {
  const combined = [...tags, ...content.slice(0, 500).toLowerCase().split(/\s+/)];
  for (const token of combined) {
    const t = token.toLowerCase();
    if (t === "p1" || t === "sev1" || t === "critical") return "P1";
    if (t === "p2" || t === "sev2" || t === "high") return "P2";
    if (t === "p3" || t === "sev3" || t === "medium") return "P3";
    if (t === "p4" || t === "sev4" || t === "low") return "P4";
  }
  return undefined;
}

/**
 * Extract the title from markdown content (first # heading or first line).
 */
export function extractTitle(content: string, fallback: string): string {
  const lines = content.split("\n");
  for (const line of lines) {
    const match = line.trim().match(/^#\s+(.+)/);
    if (match) return match[1]!.trim();
  }
  return fallback;
}

/**
 * Extract the description from markdown content (first non-heading paragraph).
 */
export function extractDescription(content: string): string {
  const lines = content.split("\n");
  let foundHeading = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("#")) {
      foundHeading = true;
      continue;
    }
    
    // Skip tags/labels lines
    if (trimmed.toLowerCase().match(/^(?:tags|labels|keywords)\s*:/)) {
      continue;
    }

    if (foundHeading && trimmed.length > 0) {
      return trimmed;
    }
  }

  // No heading found — return first non-empty line that isn't tags
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.toLowerCase().match(/^(?:tags|labels|keywords)\s*:/)) {
      continue;
    }
    if (trimmed.length > 0 && !trimmed.startsWith("#")) {
      return trimmed;
    }
  }

  return "No description available";
}
