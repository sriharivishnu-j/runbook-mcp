// ─── src/types.ts ─── All TypeScript interfaces for @global-packages/runbook-mcp ───

/** Supported source types */
export type SourceType = "github" | "azuredevops" | "confluence" | "notion" | "filesystem";

/** A single executable step inside a runbook */
export interface RunbookStep {
  id: string;
  order: number;
  title: string;
  description: string;
  command?: string;
  requiresApproval: boolean;
  category: "diagnosis" | "mitigation" | "rollback" | "verify" | "notify" | "manual";
  expectedOutcome?: string;
  estimatedMinutes?: number;
}

/** A fully parsed runbook */
export interface Runbook {
  id: string;
  title: string;
  description: string;
  source: SourceType;
  sourceName: string;
  url: string;
  tags: string[];
  severity?: "P1" | "P2" | "P3" | "P4";
  steps: RunbookStep[];
  owner?: string;
  lastUpdated?: string;
  rawContent: string;
}

/** Timeline entry for post-mortem */
export interface TimelineEntry {
  timestamp: string;
  actor: "ai" | "human";
  action: string;
  stepId?: string;
  result?: string;
  success: boolean;
}

/** Alert metadata (from PagerDuty / OpsGenie / generic) */
export interface AlertContext {
  source: "pagerduty" | "opsgenie" | "generic";
  incidentId?: string;
  title?: string;
  severity?: string;
  triggeredAt?: string;
  affectedServices?: string[];
  rawPayload?: Record<string, unknown>;
}

/** Live incident session */
export interface IncidentSession {
  id: string;
  runbookId: string;
  runbookTitle: string;
  source: string;
  startedAt: string;
  completedSteps: string[];
  pendingApprovalStep?: string;
  timeline: TimelineEntry[];
  status: "active" | "resolved" | "aborted";
  alertContext?: AlertContext;
}

// ─── Source Config Types ───

export interface GitHubSourceConfig {
  type: "github";
  name: string;
  repo: string;
  path?: string;
  branch?: string;
  token: string;
}

export interface AzureDevOpsSourceConfig {
  type: "azuredevops";
  name: string;
  org: string;
  project: string;
  wiki: string;
  path?: string;
  token: string;
}

export interface ConfluenceSourceConfig {
  type: "confluence";
  name: string;
  baseUrl: string;
  spaceKey: string;
  labelFilter?: string;
  token: string;
}

export interface NotionSourceConfig {
  type: "notion";
  name: string;
  databaseId: string;
  token: string;
}

export interface FilesystemSourceConfig {
  type: "filesystem";
  name: string;
  path: string;
  extension?: string;
}

export type SourceConfig =
  | GitHubSourceConfig
  | AzureDevOpsSourceConfig
  | ConfluenceSourceConfig
  | NotionSourceConfig
  | FilesystemSourceConfig;

/** Top-level config (from runbook-mcp.config.json or env vars) */
export interface RunbookMcpConfig {
  sources: SourceConfig[];
  approvalGates: boolean;
  postMortemTemplate: "default" | "custom";
  postMortemCustomTemplate?: string;
  sessionStoragePath?: string;
}
