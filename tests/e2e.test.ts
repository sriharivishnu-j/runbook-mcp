// ─── E2E Regression Tests for @global-packages/runbook-mcp ───

import * as path from "path";
import * as fs from "fs-extra";
import { parseMarkdownSteps, extractTags, extractSeverity, extractTitle, extractDescription } from "../src/adapters/base.js";
import { FilesystemAdapter } from "../src/adapters/filesystem.js";
import { SessionManager } from "../src/session.js";
import { RunbookRegistry } from "../src/registry.js";
import { generatePostMortem } from "../src/postmortem.js";
import { loadConfig } from "../src/config.js";
import type { RunbookMcpConfig, Runbook, FilesystemSourceConfig } from "../src/types.js";

const TEST_RUNBOOKS_DIR = path.resolve(__dirname, "../test-runbooks");
const TEST_SESSIONS_DIR = path.resolve(__dirname, "../.test-sessions");

// ─── 1. Markdown Parsing Tests ───

describe("parseMarkdownSteps", () => {
  const md = fs.readFileSync(path.join(TEST_RUNBOOKS_DIR, "database-failover.md"), "utf-8");

  test("parses numbered heading steps", () => {
    const steps = parseMarkdownSteps(md);
    expect(steps.length).toBeGreaterThanOrEqual(4);
  });

  test("extracts commands from code blocks", () => {
    const steps = parseMarkdownSteps(md);
    const withCmd = steps.filter((s) => s.command);
    expect(withCmd.length).toBeGreaterThanOrEqual(3);
    expect(withCmd[0]!.command).toContain("pg_isready");
  });

  test("detects expected outcomes", () => {
    const steps = parseMarkdownSteps(md);
    const withExpected = steps.filter((s) => s.expectedOutcome);
    expect(withExpected.length).toBeGreaterThanOrEqual(1);
  });

  test("flags dangerous steps requiring approval", () => {
    const steps = parseMarkdownSteps(md);
    const dangerous = steps.filter((s) => s.requiresApproval);
    expect(dangerous.length).toBeGreaterThanOrEqual(1);
    // "restart" and "rollback" keywords should trigger approval
    const titles = dangerous.map((s) => s.title.toLowerCase() + " " + s.description.toLowerCase());
    const hasDangerous = titles.some((t) =>
      ["restart", "drop", "rollback", "failover"].some((kw) => t.includes(kw))
    );
    expect(hasDangerous).toBe(true);
  });

  test("assigns correct categories", () => {
    const steps = parseMarkdownSteps(md);
    const categories = steps.map((s) => s.category);
    expect(categories).toContain("diagnosis");
    expect(categories).toContain("rollback");
  });

  test("assigns sequential order", () => {
    const steps = parseMarkdownSteps(md);
    for (let i = 0; i < steps.length; i++) {
      expect(steps[i]!.order).toBe(i + 1);
    }
  });
});

// ─── 2. Tag & Metadata Extraction ───

describe("extractTags / extractSeverity / extractTitle", () => {
  const md = fs.readFileSync(path.join(TEST_RUNBOOKS_DIR, "database-failover.md"), "utf-8");

  test("extracts tags from header", () => {
    const tags = extractTags(md);
    expect(tags).toContain("database");
    expect(tags).toContain("failover");
  });

  test("extracts severity from tags", () => {
    const tags = extractTags(md);
    const severity = extractSeverity(tags, md);
    expect(severity).toBe("P1");
  });

  test("extracts title from first heading", () => {
    const title = extractTitle(md, "fallback");
    expect(title).toBe("Database Failover Runbook");
  });

  test("extracts description from first paragraph", () => {
    const desc = extractDescription(md);
    expect(desc.length).toBeGreaterThan(10);
    expect(desc.toLowerCase()).toContain("postgresql");
  });
});

// ─── 3. Filesystem Adapter Tests ───

describe("FilesystemAdapter", () => {
  const config: FilesystemSourceConfig = {
    type: "filesystem",
    name: "Test Filesystem",
    path: TEST_RUNBOOKS_DIR,
    extension: ".md",
  };
  const adapter = new FilesystemAdapter(config);

  test("lists all runbooks from directory", async () => {
    const runbooks = await adapter.listRunbooks();
    expect(runbooks.length).toBeGreaterThanOrEqual(2);
    const titles = runbooks.map((r) => r.title);
    expect(titles).toContain("Database Failover Runbook");
    expect(titles).toContain("High CPU Alert Response");
  });

  test("gets a specific runbook by id", async () => {
    const rb = await adapter.getRunbook("database-failover");
    expect(rb).not.toBeNull();
    expect(rb!.title).toBe("Database Failover Runbook");
    expect(rb!.source).toBe("filesystem");
    expect(rb!.sourceName).toBe("Test Filesystem");
    expect(rb!.steps.length).toBeGreaterThanOrEqual(4);
  });

  test("returns null for nonexistent runbook", async () => {
    const rb = await adapter.getRunbook("nonexistent-runbook-xyz");
    expect(rb).toBeNull();
  });

  test("searches runbooks by keyword", async () => {
    const results = await adapter.searchRunbooks("database");
    expect(results.length).toBeGreaterThanOrEqual(1);
    expect(results[0]!.title.toLowerCase()).toContain("database");
  });

  test("search returns empty for no match", async () => {
    const results = await adapter.searchRunbooks("xyznonexistent123");
    expect(results.length).toBe(0);
  });
});

// ─── 4. Registry Tests ───

describe("RunbookRegistry", () => {
  const config: RunbookMcpConfig = {
    sources: [
      {
        type: "filesystem",
        name: "Test Source",
        path: TEST_RUNBOOKS_DIR,
        extension: ".md",
      },
    ],
    approvalGates: true,
    postMortemTemplate: "default",
    sessionStoragePath: TEST_SESSIONS_DIR,
  };
  const registry = new RunbookRegistry(config);

  test("lists all runbooks across sources", async () => {
    const all = await registry.listAll();
    expect(all.length).toBeGreaterThanOrEqual(2);
  });

  test("searches all sources", async () => {
    const results = await registry.searchAll("failover");
    expect(results.length).toBeGreaterThanOrEqual(1);
  });

  test("finds best match for incident", async () => {
    const results = await registry.findBestMatch("database is down and needs failover");
    expect(results.length).toBeGreaterThanOrEqual(1);
    expect(results[0]!.title.toLowerCase()).toContain("database");
  });

  test("gets runbook from specific source", async () => {
    const rb = await registry.getFromSource("Test Source", "database-failover");
    expect(rb).not.toBeNull();
    expect(rb!.title).toBe("Database Failover Runbook");
  });

  test("throws for unknown source", async () => {
    await expect(registry.getFromSource("Nonexistent", "x")).rejects.toThrow("not found");
  });

  test("returns source names", () => {
    const names = registry.getSourceNames();
    expect(names).toContain("Test Source");
  });
});

// ─── 5. Session Manager Tests ───

describe("SessionManager", () => {
  let sessionManager: SessionManager;
  let testRunbook: Runbook;

  beforeAll(async () => {
    fs.removeSync(TEST_SESSIONS_DIR);
    sessionManager = new SessionManager(TEST_SESSIONS_DIR);

    const adapter = new FilesystemAdapter({
      type: "filesystem",
      name: "Test",
      path: TEST_RUNBOOKS_DIR,
      extension: ".md",
    });
    testRunbook = (await adapter.getRunbook("database-failover"))!;
    expect(testRunbook).not.toBeNull();
  });

  afterAll(() => {
    fs.removeSync(TEST_SESSIONS_DIR);
  });

  test("creates a session", () => {
    const session = sessionManager.createSession(testRunbook, {
      source: "pagerduty",
      incidentId: "INC-001",
      title: "DB Primary Down",
      severity: "P1",
      triggeredAt: new Date().toISOString(),
      affectedServices: ["payment-service", "user-service"],
    });

    expect(session.id).toBeTruthy();
    expect(session.status).toBe("active");
    expect(session.runbookId).toBe(testRunbook.id);
    expect(session.completedSteps).toEqual([]);
    expect(session.timeline.length).toBeGreaterThanOrEqual(1);
    expect(session.alertContext?.source).toBe("pagerduty");
  });

  test("gets next step", () => {
    const session = sessionManager.createSession(testRunbook);
    const step = sessionManager.getNextStep(session, testRunbook);
    expect(step).not.toBeNull();
    expect(step!.order).toBe(1);
  });

  test("completes a step", () => {
    const session = sessionManager.createSession(testRunbook);
    const step1 = sessionManager.getNextStep(session, testRunbook)!;

    sessionManager.completeStep(session.id, step1.id, "Connection OK", true);

    const updated = sessionManager.getSession(session.id)!;
    expect(updated.completedSteps).toContain(step1.id);
    expect(updated.timeline.length).toBeGreaterThanOrEqual(2);
  });

  test("handles approval gates for dangerous steps", () => {
    const session = sessionManager.createSession(testRunbook);

    // Complete all safe steps until we hit a dangerous one
    let step = sessionManager.getNextStep(session, testRunbook);
    while (step && !step.requiresApproval) {
      sessionManager.completeStep(session.id, step.id, "Done", true);
      step = sessionManager.getNextStep(session, testRunbook);
    }

    if (step && step.requiresApproval) {
      const updatedSession = sessionManager.getSession(session.id)!;
      expect(updatedSession.pendingApprovalStep).toBe(step.id);

      // Approve the step
      const approved = sessionManager.approveStep(session.id, step.id);
      expect(approved).toBe(true);

      const afterApproval = sessionManager.getSession(session.id)!;
      expect(afterApproval.pendingApprovalStep).toBeUndefined();
    }
  });

  test("resolves a session", () => {
    const session = sessionManager.createSession(testRunbook);
    sessionManager.resolveSession(session.id);

    const resolved = sessionManager.getSession(session.id)!;
    expect(resolved.status).toBe("resolved");
  });

  test("aborts a session", () => {
    const session = sessionManager.createSession(testRunbook);
    sessionManager.abortSession(session.id, "Test abort reason");

    const aborted = sessionManager.getSession(session.id)!;
    expect(aborted.status).toBe("aborted");
    const lastEntry = aborted.timeline[aborted.timeline.length - 1]!;
    expect(lastEntry.action).toContain("aborted");
  });

  test("persists sessions to disk", () => {
    const session = sessionManager.createSession(testRunbook);
    const filePath = path.join(TEST_SESSIONS_DIR, `${session.id}.json`);
    expect(fs.existsSync(filePath)).toBe(true);

    const loaded = JSON.parse(fs.readFileSync(filePath, "utf-8"));
    expect(loaded.id).toBe(session.id);
  });

  test("loads sessions from disk on restart", () => {
    const session = sessionManager.createSession(testRunbook);
    const newManager = new SessionManager(TEST_SESSIONS_DIR);
    const loaded = newManager.getSession(session.id);
    expect(loaded).not.toBeNull();
    expect(loaded!.id).toBe(session.id);
  });

  test("isComplete works correctly", () => {
    const session = sessionManager.createSession(testRunbook);
    expect(sessionManager.isComplete(session, testRunbook)).toBe(false);
    // Complete all steps
    for (const step of testRunbook.steps) {
      if (step.requiresApproval) {
        session.pendingApprovalStep = step.id;
        sessionManager.approveStep(session.id, step.id);
      }
      sessionManager.completeStep(session.id, step.id, "Done", true);
    }
    const updated = sessionManager.getSession(session.id)!;
    expect(sessionManager.isComplete(updated, testRunbook)).toBe(true);
  });
});

// ─── 6. Post-Mortem Generation Tests ───

describe("generatePostMortem", () => {
  let testRunbook: Runbook;

  beforeAll(async () => {
    const adapter = new FilesystemAdapter({
      type: "filesystem",
      name: "Test",
      path: TEST_RUNBOOKS_DIR,
      extension: ".md",
    });
    testRunbook = (await adapter.getRunbook("database-failover"))!;
  });

  test("generates valid markdown post-mortem", () => {
    const sessionManager = new SessionManager(TEST_SESSIONS_DIR);
    const session = sessionManager.createSession(testRunbook, {
      source: "pagerduty",
      incidentId: "INC-999",
      title: "Production DB Failover",
      severity: "P1",
      triggeredAt: new Date().toISOString(),
      affectedServices: ["payments", "auth"],
    });

    // Complete first two steps
    const step1 = sessionManager.getNextStep(session, testRunbook)!;
    sessionManager.completeStep(session.id, step1.id, "DB connectivity verified", true);
    const step2 = sessionManager.getNextStep(session, testRunbook)!;
    sessionManager.completeStep(session.id, step2.id, "Replication lag: 2s", true);

    sessionManager.resolveSession(session.id);
    const resolved = sessionManager.getSession(session.id)!;

    const postMortem = generatePostMortem(resolved, testRunbook);

    expect(postMortem).toContain("# Incident Post-Mortem");
    expect(postMortem).toContain("Database Failover Runbook");
    expect(postMortem).toContain("## Summary");
    expect(postMortem).toContain("## Timeline");
    expect(postMortem).toContain("## Steps Executed");
    expect(postMortem).toContain("## Steps Skipped / Pending");
    expect(postMortem).toContain("## Root Cause Analysis");
    expect(postMortem).toContain("## Action Items");
    expect(postMortem).toContain("## Lessons Learned");
    expect(postMortem).toContain("@global-packages/runbook-mcp");
    expect(postMortem).toContain("INC-999");
    expect(postMortem).toContain("pagerduty");
  });
});

// ─── 7. Config Loader Tests ───

describe("Config Loader", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    // Restore env
    process.env = { ...originalEnv };
  });

  test("loads config from env vars (filesystem)", () => {
    process.env["FILESYSTEM_PATH"] = TEST_RUNBOOKS_DIR;
    process.env["APPROVAL_GATES"] = "true";
    // Clear any config file paths
    delete process.env["RUNBOOK_MCP_CONFIG"];

    const config = loadConfig();
    expect(config.sources.length).toBeGreaterThanOrEqual(1);
    const fsSrc = config.sources.find((s) => s.type === "filesystem");
    expect(fsSrc).toBeDefined();
    expect(config.approvalGates).toBe(true);
  });

  test("throws on empty config", () => {
    // Clear all source env vars
    delete process.env["GITHUB_TOKEN"];
    delete process.env["GITHUB_REPO"];
    delete process.env["ADO_TOKEN"];
    delete process.env["ADO_ORG"];
    delete process.env["ADO_PROJECT"];
    delete process.env["ADO_WIKI"];
    delete process.env["CONFLUENCE_URL"];
    delete process.env["CONFLUENCE_SPACE"];
    delete process.env["CONFLUENCE_TOKEN"];
    delete process.env["NOTION_TOKEN"];
    delete process.env["NOTION_DATABASE_ID"];
    delete process.env["FILESYSTEM_PATH"];
    delete process.env["RUNBOOK_MCP_CONFIG"];

    // Need to temporarily rename config file if it exists
    const configPath = path.join(process.cwd(), "runbook-mcp.config.json");
    const exists = fs.existsSync(configPath);
    if (exists) fs.renameSync(configPath, configPath + ".bak");

    try {
      expect(() => loadConfig()).toThrow();
    } finally {
      if (exists) fs.renameSync(configPath + ".bak", configPath);
    }
  });
});

// ─── 8. Full E2E Workflow Test ───

describe("Full E2E Workflow", () => {
  let registry: RunbookRegistry;
  let sessionManager: SessionManager;

  beforeAll(() => {
    fs.removeSync(TEST_SESSIONS_DIR);
    const config: RunbookMcpConfig = {
      sources: [
        {
          type: "filesystem",
          name: "E2E Test",
          path: TEST_RUNBOOKS_DIR,
          extension: ".md",
        },
      ],
      approvalGates: true,
      postMortemTemplate: "default",
      sessionStoragePath: TEST_SESSIONS_DIR,
    };
    registry = new RunbookRegistry(config);
    sessionManager = new SessionManager(TEST_SESSIONS_DIR);
  });

  afterAll(() => {
    fs.removeSync(TEST_SESSIONS_DIR);
  });

  test("complete incident lifecycle: search → session → steps → postmortem", async () => {
    // 1. Search for runbooks
    const searchResults = await registry.searchAll("database failover");
    expect(searchResults.length).toBeGreaterThanOrEqual(1);
    const runbook = searchResults[0]!;
    expect(runbook.title).toContain("Database Failover");

    // 2. Get full runbook
    const full = await registry.getFromSource("E2E Test", runbook.id);
    expect(full).not.toBeNull();
    expect(full!.steps.length).toBeGreaterThanOrEqual(4);

    // 3. Start incident session
    const session = sessionManager.createSession(full!, {
      source: "generic",
      incidentId: "E2E-001",
      title: "E2E Test Incident",
      severity: "P1",
      triggeredAt: new Date().toISOString(),
      affectedServices: ["test-service"],
    });
    expect(session.status).toBe("active");

    // 4. Walk through all steps
    let step = sessionManager.getNextStep(session, full!);
    let stepCount = 0;

    while (step) {
      const currentSession = sessionManager.getSession(session.id)!;
      if (step.requiresApproval && currentSession.pendingApprovalStep === step.id) {
        const approved = sessionManager.approveStep(session.id, step.id);
        expect(approved).toBe(true);
      }

      sessionManager.completeStep(session.id, step.id, `Step ${step.order} completed OK`, true);
      stepCount++;

      const updatedSession = sessionManager.getSession(session.id)!;
      step = sessionManager.getNextStep(updatedSession, full!);
    }

    expect(stepCount).toBe(full!.steps.length);

    // 5. Check completion
    const finalSession = sessionManager.getSession(session.id)!;
    expect(sessionManager.isComplete(finalSession, full!)).toBe(true);

    // 6. Resolve session
    sessionManager.resolveSession(session.id);
    const resolved = sessionManager.getSession(session.id)!;
    expect(resolved.status).toBe("resolved");

    // 7. Generate post-mortem
    const postMortem = generatePostMortem(resolved, full!);
    expect(postMortem).toContain("# Incident Post-Mortem");
    expect(postMortem).toContain("E2E-001");
    expect(postMortem).toContain("resolved");
    expect(postMortem).toContain("## Timeline");
    expect(postMortem.length).toBeGreaterThan(500);

    // 8. Verify session persisted
    const persistedPath = path.join(TEST_SESSIONS_DIR, `${session.id}.json`);
    expect(fs.existsSync(persistedPath)).toBe(true);
  });
});
