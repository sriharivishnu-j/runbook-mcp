// ─── src/registry.ts ─── RunbookRegistry — aggregates all adapters ───

import type { Runbook, RunbookMcpConfig, SourceConfig } from "./types.js";
import { RunbookAdapter } from "./adapters/base.js";
import { GitHubAdapter } from "./adapters/github.js";
import { AzureDevOpsAdapter } from "./adapters/azuredevops.js";
import { ConfluenceAdapter } from "./adapters/confluence.js";
import { NotionAdapter } from "./adapters/notion.js";
import { FilesystemAdapter } from "./adapters/filesystem.js";

export class RunbookRegistry {
  private adapters: Map<string, RunbookAdapter> = new Map();

  constructor(config: RunbookMcpConfig) {
    for (const source of config.sources) {
      const adapter = this.createAdapter(source);
      this.adapters.set(source.name, adapter);
    }
  }

  /**
   * Create the correct adapter instance based on source config type.
   */
  private createAdapter(cfg: SourceConfig): RunbookAdapter {
    switch (cfg.type) {
      case "github":
        return new GitHubAdapter(cfg);
      case "azuredevops":
        return new AzureDevOpsAdapter(cfg);
      case "confluence":
        return new ConfluenceAdapter(cfg);
      case "notion":
        return new NotionAdapter(cfg);
      case "filesystem":
        return new FilesystemAdapter(cfg);
      default: {
        const _exhaustive: never = cfg;
        throw new Error(`Unknown source type: ${(_exhaustive as SourceConfig).type}`);
      }
    }
  }

  /**
   * Search all configured sources in parallel.
   * Deduplicates by title similarity and sorts by relevance.
   */
  async searchAll(query: string): Promise<Runbook[]> {
    const adaptersArray = Array.from(this.adapters.values());
    const results = await Promise.allSettled(
      adaptersArray.map((adapter) => adapter.searchRunbooks(query))
    );

    const allRunbooks: Runbook[] = [];
    for (const result of results) {
      if (result.status === "fulfilled") {
        allRunbooks.push(...result.value);
      } else {
        process.stderr.write(`⚠️  Search failed for one source: ${result.reason}\n`);
      }
    }

    // Deduplicate by title similarity
    const deduplicated = this.deduplicateRunbooks(allRunbooks);

    // Sort by relevance (tag match > title match > content match)
    const lowerQuery = query.toLowerCase();
    return deduplicated.sort((a, b) => {
      const scoreA = this.scoreRelevance(a, lowerQuery);
      const scoreB = this.scoreRelevance(b, lowerQuery);
      return scoreB - scoreA;
    });
  }

  /**
   * Get a specific runbook from a named source.
   */
  async getFromSource(sourceName: string, id: string): Promise<Runbook | null> {
    const adapter = this.adapters.get(sourceName);
    if (!adapter) {
      // Try case-insensitive match
      for (const [name, a] of this.adapters.entries()) {
        if (name.toLowerCase() === sourceName.toLowerCase()) {
          return a.getRunbook(id);
        }
      }
      throw new Error(
        `Source "${sourceName}" not found. Available sources: ${Array.from(this.adapters.keys()).join(", ")}`
      );
    }
    return adapter.getRunbook(id);
  }

  /**
   * List all runbooks from all sources in parallel.
   */
  async listAll(): Promise<Runbook[]> {
    const adaptersArray = Array.from(this.adapters.values());
    const results = await Promise.allSettled(
      adaptersArray.map((adapter) => adapter.listRunbooks())
    );

    const allRunbooks: Runbook[] = [];
    for (const result of results) {
      if (result.status === "fulfilled") {
        allRunbooks.push(...result.value);
      } else {
        process.stderr.write(`⚠️  List failed for one source: ${result.reason}\n`);
      }
    }

    return allRunbooks;
  }

  /**
   * Find the best matching runbooks for an incident description.
   * Extracts keywords and searches all sources.
   */
  async findBestMatch(incident: string): Promise<Runbook[]> {
    // Extract meaningful keywords from incident description
    const stopWords = new Set([
      "the", "a", "an", "is", "are", "was", "were", "in", "on", "at", "to",
      "for", "of", "with", "and", "or", "not", "this", "that", "it", "we",
      "our", "has", "have", "been", "being", "from", "by", "can", "will",
    ]);

    const keywords = incident
      .toLowerCase()
      .split(/[\s,;.!?()[\]{}]+/)
      .filter((w) => w.length > 2 && !stopWords.has(w));

    // Search with the full query first
    const fullResults = await this.searchAll(incident);

    // Then search with individual keywords if we need more results
    if (fullResults.length < 5) {
      const keywordResults: Runbook[] = [];
      const uniqueIds = new Set(fullResults.map((r) => `${r.source}:${r.id}`));

      for (const keyword of keywords.slice(0, 5)) {
        try {
          const results = await this.searchAll(keyword);
          for (const r of results) {
            const key = `${r.source}:${r.id}`;
            if (!uniqueIds.has(key)) {
              uniqueIds.add(key);
              keywordResults.push(r);
            }
          }
        } catch {
          // Skip failed keyword searches
        }
      }

      fullResults.push(...keywordResults);
    }

    // Score and sort by relevance to the incident
    const lowerIncident = incident.toLowerCase();
    return fullResults
      .sort((a, b) => {
        const scoreA = this.scoreRelevance(a, lowerIncident);
        const scoreB = this.scoreRelevance(b, lowerIncident);
        return scoreB - scoreA;
      })
      .slice(0, 5);
  }

  /**
   * Get list of available source names.
   */
  getSourceNames(): string[] {
    return Array.from(this.adapters.keys());
  }

  /**
   * Score a runbook's relevance to a query.
   */
  private scoreRelevance(runbook: Runbook, lowerQuery: string): number {
    let score = 0;
    const titleLower = runbook.title.toLowerCase();

    // Title match scores highest
    if (titleLower === lowerQuery) score += 100;
    else if (titleLower.includes(lowerQuery)) score += 50;

    // Tag matches
    for (const tag of runbook.tags) {
      if (tag.toLowerCase().includes(lowerQuery)) score += 30;
    }

    // Content match
    if (runbook.rawContent.toLowerCase().includes(lowerQuery)) score += 10;

    // Keyword matching
    const keywords = lowerQuery.split(/\s+/).filter((k) => k.length > 2);
    for (const keyword of keywords) {
      if (titleLower.includes(keyword)) score += 20;
      for (const tag of runbook.tags) {
        if (tag.toLowerCase().includes(keyword)) score += 15;
      }
      if (runbook.rawContent.toLowerCase().includes(keyword)) score += 5;
    }

    // Severity boost (P1/P2 runbooks slightly preferred)
    if (runbook.severity === "P1") score += 5;
    else if (runbook.severity === "P2") score += 3;

    return score;
  }

  /**
   * Deduplicate runbooks by title similarity.
   * If two runbooks have very similar titles, keep the one with more steps.
   */
  private deduplicateRunbooks(runbooks: Runbook[]): Runbook[] {
    const seen = new Map<string, Runbook>();

    for (const runbook of runbooks) {
      const normalizedTitle = runbook.title.toLowerCase().replace(/[^a-z0-9]/g, "");
      const existing = seen.get(normalizedTitle);

      if (!existing || runbook.steps.length > existing.steps.length) {
        seen.set(normalizedTitle, runbook);
      }
    }

    return Array.from(seen.values());
  }
}
