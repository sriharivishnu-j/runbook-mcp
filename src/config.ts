// ─── src/config.ts ─── Config loader: env + JSON file ───

import { z } from "zod";
import * as fs from "fs-extra";
import * as path from "path";
import * as os from "os";
import * as dotenv from "dotenv";
import type { RunbookMcpConfig, SourceConfig } from "./types.js";

// Load .env from cwd
dotenv.config();

// ─── Zod Schemas ───

const GitHubSourceSchema = z.object({
  type: z.literal("github"),
  name: z.string().min(1, "GitHub source must have a name"),
  repo: z.string().min(1, "GitHub source must have a repo (org/repo)"),
  path: z.string().optional(),
  branch: z.string().optional(),
  token: z.string().min(1, "GitHub source must have a token"),
});

const AzureDevOpsSourceSchema = z.object({
  type: z.literal("azuredevops"),
  name: z.string().min(1, "ADO source must have a name"),
  org: z.string().min(1, "ADO source must have an org"),
  project: z.string().min(1, "ADO source must have a project"),
  wiki: z.string().min(1, "ADO source must have a wiki name"),
  path: z.string().optional(),
  token: z.string().min(1, "ADO source must have a PAT token"),
});

const ConfluenceSourceSchema = z.object({
  type: z.literal("confluence"),
  name: z.string().min(1, "Confluence source must have a name"),
  baseUrl: z.string().url("Confluence baseUrl must be a valid URL"),
  spaceKey: z.string().min(1, "Confluence source must have a spaceKey"),
  labelFilter: z.string().optional(),
  token: z.string().min(1, "Confluence source must have a token"),
});

const NotionSourceSchema = z.object({
  type: z.literal("notion"),
  name: z.string().min(1, "Notion source must have a name"),
  databaseId: z.string().min(1, "Notion source must have a databaseId"),
  token: z.string().min(1, "Notion source must have a token"),
});

const FilesystemSourceSchema = z.object({
  type: z.literal("filesystem"),
  name: z.string().min(1, "Filesystem source must have a name"),
  path: z.string().min(1, "Filesystem source must have a path"),
  extension: z.string().optional(),
});

const SourceConfigSchema = z.discriminatedUnion("type", [
  GitHubSourceSchema,
  AzureDevOpsSourceSchema,
  ConfluenceSourceSchema,
  NotionSourceSchema,
  FilesystemSourceSchema,
]);

const RunbookMcpConfigSchema = z.object({
  sources: z.array(SourceConfigSchema).min(1, "At least one source must be configured"),
  approvalGates: z.boolean().default(true),
  postMortemTemplate: z.enum(["default", "custom"]).default("default"),
  postMortemCustomTemplate: z.string().optional(),
  sessionStoragePath: z.string().optional(),
});

// ─── Helper: resolve ~ in paths ───

function resolvePath(p: string): string {
  if (p.startsWith("~/") || p === "~") {
    return path.join(os.homedir(), p.slice(1));
  }
  return path.resolve(p);
}

// ─── Build sources from env vars ───

function buildSourcesFromEnv(): SourceConfig[] {
  const sources: SourceConfig[] = [];

  // GitHub
  const ghToken = process.env["GITHUB_TOKEN"];
  const ghRepo = process.env["GITHUB_REPO"];
  if (ghToken && ghRepo) {
    sources.push({
      type: "github",
      name: "GitHub",
      repo: ghRepo,
      path: process.env["GITHUB_RUNBOOK_PATH"] || "",
      branch: process.env["GITHUB_BRANCH"] || "main",
      token: ghToken,
    });
  }

  // Azure DevOps
  const adoToken = process.env["ADO_TOKEN"];
  const adoOrg = process.env["ADO_ORG"];
  const adoProject = process.env["ADO_PROJECT"];
  const adoWiki = process.env["ADO_WIKI"];
  if (adoToken && adoOrg && adoProject && adoWiki) {
    sources.push({
      type: "azuredevops",
      name: "Azure DevOps",
      org: adoOrg,
      project: adoProject,
      wiki: adoWiki,
      path: process.env["ADO_WIKI_PATH"] || "/",
      token: adoToken,
    });
  }

  // Confluence
  const confUrl = process.env["CONFLUENCE_URL"];
  const confSpace = process.env["CONFLUENCE_SPACE"];
  const confToken = process.env["CONFLUENCE_TOKEN"];
  if (confUrl && confSpace && confToken) {
    sources.push({
      type: "confluence",
      name: "Confluence",
      baseUrl: confUrl,
      spaceKey: confSpace,
      labelFilter: process.env["CONFLUENCE_LABEL"] || "runbook",
      token: confToken,
    });
  }

  // Notion
  const notionToken = process.env["NOTION_TOKEN"];
  const notionDb = process.env["NOTION_DATABASE_ID"];
  if (notionToken && notionDb) {
    sources.push({
      type: "notion",
      name: "Notion",
      databaseId: notionDb,
      token: notionToken,
    });
  }

  // Filesystem
  const fsPath = process.env["FILESYSTEM_PATH"];
  if (fsPath) {
    sources.push({
      type: "filesystem",
      name: "Local Filesystem",
      path: resolvePath(fsPath),
      extension: process.env["FILESYSTEM_EXTENSION"] || ".md",
    });
  }

  return sources;
}

// ─── Try loading JSON config from a path ───

function tryLoadJsonConfig(filePath: string): Record<string, unknown> | null {
  const resolved = resolvePath(filePath);
  if (fs.existsSync(resolved)) {
    try {
      const raw = fs.readFileSync(resolved, "utf-8");
      return JSON.parse(raw) as Record<string, unknown>;
    } catch {
      logStderr(`⚠️  Failed to parse config file: ${resolved}`);
      return null;
    }
  }
  return null;
}

// ─── Logging helper (stderr only) ───

function logStderr(msg: string): void {
  process.stderr.write(msg + "\n");
}

// ─── Main config loader ───

export function loadConfig(): RunbookMcpConfig {
  let rawConfig: Record<string, unknown> | null = null;

  // Priority 1: RUNBOOK_MCP_CONFIG env var pointing to JSON file
  const envConfigPath = process.env["RUNBOOK_MCP_CONFIG"];
  if (envConfigPath) {
    rawConfig = tryLoadJsonConfig(envConfigPath);
    if (rawConfig) {
      logStderr(`📂 Loaded config from RUNBOOK_MCP_CONFIG: ${envConfigPath}`);
    }
  }

  // Priority 2: ./runbook-mcp.config.json in cwd
  if (!rawConfig) {
    rawConfig = tryLoadJsonConfig(path.join(process.cwd(), "runbook-mcp.config.json"));
    if (rawConfig) {
      logStderr(`📂 Loaded config from ./runbook-mcp.config.json`);
    }
  }

  // Priority 3: ~/.runbook-mcp/config.json
  if (!rawConfig) {
    rawConfig = tryLoadJsonConfig(path.join(os.homedir(), ".runbook-mcp", "config.json"));
    if (rawConfig) {
      logStderr(`📂 Loaded config from ~/.runbook-mcp/config.json`);
    }
  }

  // Priority 4: Pure env var fallback
  if (!rawConfig) {
    const envSources = buildSourcesFromEnv();
    if (envSources.length === 0) {
      throw new Error(
        "No configuration found. Provide one of:\n" +
        "  1. Set RUNBOOK_MCP_CONFIG env var to a JSON config file path\n" +
        "  2. Create ./runbook-mcp.config.json in current directory\n" +
        "  3. Create ~/.runbook-mcp/config.json\n" +
        "  4. Set env vars (e.g. GITHUB_TOKEN + GITHUB_REPO for GitHub-only mode)\n\n" +
        "See .env.example or runbook-mcp.config.example.json for reference."
      );
    }

    rawConfig = {
      sources: envSources,
      approvalGates: process.env["APPROVAL_GATES"] !== "false",
      postMortemTemplate: "default",
      sessionStoragePath: process.env["SESSION_STORAGE_PATH"] || "~/.runbook-mcp/sessions",
    };
    logStderr(`📂 Loaded config from environment variables`);
  }

  // Validate with Zod
  const parseResult = RunbookMcpConfigSchema.safeParse(rawConfig);
  if (!parseResult.success) {
    const errors = parseResult.error.issues
      .map((issue) => `  - ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    throw new Error(`Configuration validation failed:\n${errors}`);
  }

  const config = parseResult.data as RunbookMcpConfig;

  // Resolve session storage path
  if (config.sessionStoragePath) {
    config.sessionStoragePath = resolvePath(config.sessionStoragePath);
  } else {
    config.sessionStoragePath = resolvePath("~/.runbook-mcp/sessions");
  }

  // Log loaded sources
  const sourceList = config.sources
    .map((s) => `${s.type} (${s.name})`)
    .join(", ");
  logStderr(`✅ Loaded ${config.sources.length} source(s): ${sourceList}`);

  return config;
}
