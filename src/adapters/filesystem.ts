// ─── src/adapters/filesystem.ts ─── Local filesystem adapter ───

import * as fs from "fs-extra";
import * as path from "path";
import type { Runbook, FilesystemSourceConfig } from "../types.js";
import {
  RunbookAdapter,
  parseMarkdownSteps,
  extractTags,
  extractSeverity,
  extractTitle,
  extractDescription,
} from "./base.js";

export class FilesystemAdapter extends RunbookAdapter {
  readonly sourceType = "filesystem" as const;
  readonly sourceName: string;
  private config: FilesystemSourceConfig;

  constructor(config: FilesystemSourceConfig) {
    super();
    this.config = config;
    this.sourceName = config.name;
  }

  async listRunbooks(): Promise<Runbook[]> {
    try {
      const dirPath = this.config.path;
      const extension = this.config.extension || ".md";

      if (!await fs.pathExists(dirPath)) {
        process.stderr.write(`⚠️  Filesystem path does not exist: ${dirPath}\n`);
        return [];
      }

      const entries = await fs.readdir(dirPath, { withFileTypes: true });
      const runbooks: Runbook[] = [];

      for (const entry of entries) {
        if (entry.isFile() && entry.name.endsWith(extension)) {
          try {
            const filePath = path.join(dirPath, entry.name);
            const content = await fs.readFile(filePath, "utf-8");
            const id = entry.name.replace(new RegExp(`\\${extension}$`), "");
            runbooks.push(this.buildRunbook(id, filePath, content));
          } catch {
            process.stderr.write(`⚠️  Failed to read file: ${entry.name}\n`);
          }
        }
      }

      // Also scan subdirectories (one level deep)
      for (const entry of entries) {
        if (entry.isDirectory()) {
          try {
            const subDirPath = path.join(dirPath, entry.name);
            const subEntries = await fs.readdir(subDirPath, { withFileTypes: true });

            for (const subEntry of subEntries) {
              if (subEntry.isFile() && subEntry.name.endsWith(extension)) {
                try {
                  const filePath = path.join(subDirPath, subEntry.name);
                  const content = await fs.readFile(filePath, "utf-8");
                  const id = `${entry.name}/${subEntry.name.replace(new RegExp(`\\${extension}$`), "")}`;
                  runbooks.push(this.buildRunbook(id, filePath, content));
                } catch {
                  process.stderr.write(`⚠️  Failed to read file: ${entry.name}/${subEntry.name}\n`);
                }
              }
            }
          } catch {
            // Skip inaccessible subdirectories
          }
        }
      }

      return runbooks;
    } catch (error) {
      process.stderr.write(`❌ Error reading filesystem source ${this.sourceName}: ${String(error)}\n`);
      return [];
    }
  }

  async getRunbook(id: string): Promise<Runbook | null> {
    try {
      const extension = this.config.extension || ".md";
      const filePath = path.join(this.config.path, `${id}${extension}`);

      if (!await fs.pathExists(filePath)) {
        process.stderr.write(`⚠️  Runbook file not found: ${filePath}\n`);
        return null;
      }

      const content = await fs.readFile(filePath, "utf-8");
      return this.buildRunbook(id, filePath, content);
    } catch (error) {
      process.stderr.write(`❌ Error reading runbook ${id}: ${String(error)}\n`);
      return null;
    }
  }

  async searchRunbooks(query: string): Promise<Runbook[]> {
    const all = await this.listRunbooks();
    const lowerQuery = query.toLowerCase();

    // Score and filter by relevance
    const scored = all
      .map((runbook) => {
        let score = 0;
        const titleLower = runbook.title.toLowerCase();
        const contentLower = runbook.rawContent.toLowerCase();

        // Title exact match
        if (titleLower === lowerQuery) score += 100;
        // Title contains query
        else if (titleLower.includes(lowerQuery)) score += 50;

        // Tag match
        for (const tag of runbook.tags) {
          if (tag.toLowerCase().includes(lowerQuery)) score += 30;
        }

        // Content match
        if (contentLower.includes(lowerQuery)) score += 10;

        // Individual keyword matching
        const keywords = lowerQuery.split(/\s+/).filter((k) => k.length > 2);
        for (const keyword of keywords) {
          if (titleLower.includes(keyword)) score += 20;
          if (contentLower.includes(keyword)) score += 5;
          for (const tag of runbook.tags) {
            if (tag.toLowerCase().includes(keyword)) score += 15;
          }
        }

        return { runbook, score };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score);

    return scored.map((item) => item.runbook);
  }

  private buildRunbook(id: string, filePath: string, content: string): Runbook {
    const filename = path.basename(filePath);
    const tags = extractTags(content);
    const stats = fs.statSync(filePath);

    return {
      id,
      title: extractTitle(content, filename.replace(/\.\w+$/, "").replace(/[-_]/g, " ")),
      description: extractDescription(content),
      source: "filesystem",
      sourceName: this.sourceName,
      url: `file://${path.resolve(filePath)}`,
      tags,
      severity: extractSeverity(tags, content),
      steps: parseMarkdownSteps(content),
      owner: undefined,
      lastUpdated: stats.mtime.toISOString(),
      rawContent: content,
    };
  }
}
