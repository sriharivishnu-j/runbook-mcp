// ─── src/adapters/github.ts ─── GitHub REST API adapter ───

import axios, { type AxiosInstance } from "axios";
import type { Runbook, GitHubSourceConfig } from "../types.js";
import {
  RunbookAdapter,
  parseMarkdownSteps,
  extractTags,
  extractSeverity,
  extractTitle,
  extractDescription,
} from "./base.js";
import { handleAxiosError } from "../utils.js";

interface GitHubContentItem {
  name: string;
  path: string;
  type: "file" | "dir";
  download_url: string | null;
  html_url: string;
  sha: string;
}

interface GitHubSearchResult {
  items: Array<{
    name: string;
    path: string;
    html_url: string;
    repository: { full_name: string };
  }>;
}

export class GitHubAdapter extends RunbookAdapter {
  readonly sourceType = "github" as const;
  readonly sourceName: string;
  private config: GitHubSourceConfig;
  private client: AxiosInstance;

  constructor(config: GitHubSourceConfig) {
    super();
    this.config = config;
    this.sourceName = config.name;
    this.client = axios.create({
      baseURL: "https://api.github.com",
      headers: {
        Authorization: `Bearer ${config.token}`,
        Accept: "application/vnd.github.v3+json",
        "User-Agent": "runbook-mcp/1.0.0",
      },
      timeout: 30000,
    });
  }

  async listRunbooks(): Promise<Runbook[]> {
    try {
      const repoPath = this.config.path || "";
      const branch = this.config.branch || "main";
      const url = `/repos/${this.config.repo}/contents/${repoPath}`;
      const response = await this.client.get<GitHubContentItem[]>(url, {
        params: { ref: branch },
      });

      const mdFiles = response.data.filter(
        (item) => item.type === "file" && item.name.endsWith(".md")
      );

      const runbooks: Runbook[] = [];

      for (const file of mdFiles) {
        try {
          const content = await this.fetchFileContent(file.download_url);
          if (content) {
            runbooks.push(this.buildRunbook(file.name, file.html_url, content, file.path));
          }
        } catch {
          process.stderr.write(`⚠️  Failed to fetch ${file.name} from GitHub\n`);
        }
      }

      return runbooks;
    } catch (error) {
      handleAxiosError(error, this.sourceName);
      return [];
    }
  }

  async getRunbook(id: string): Promise<Runbook | null> {
    try {
      const repoPath = this.config.path || "";
      const filePath = repoPath ? `${repoPath}/${id}.md` : `${id}.md`;
      const branch = this.config.branch || "main";

      const response = await this.client.get<{
        content: string;
        html_url: string;
        path: string;
        name: string;
        encoding: string;
      }>(`/repos/${this.config.repo}/contents/${filePath}`, {
        params: { ref: branch },
      });

      const content = Buffer.from(response.data.content, "base64").toString("utf-8");
      return this.buildRunbook(response.data.name, response.data.html_url, content, response.data.path);
    } catch (error) {
      handleAxiosError(error, this.sourceName);
      return null;
    }
  }

  async searchRunbooks(query: string): Promise<Runbook[]> {
    try {
      const searchQuery = `${query} repo:${this.config.repo} language:markdown`;
      const response = await this.client.get<GitHubSearchResult>("/search/code", {
        params: { q: searchQuery, per_page: 20 },
      });

      const runbooks: Runbook[] = [];
      for (const item of response.data.items) {
        try {
          const rb = await this.getRunbook(item.path.replace(/\.md$/, ""));
          if (rb) runbooks.push(rb);
        } catch {
          // Skip items that fail to load
        }
      }

      return runbooks;
    } catch (error) {
      // Fallback to filtering listRunbooks
      handleAxiosError(error, this.sourceName, true);
      try {
        const all = await this.listRunbooks();
        const lowerQuery = query.toLowerCase();
        return all.filter(
          (r) =>
            r.title.toLowerCase().includes(lowerQuery) ||
            r.rawContent.toLowerCase().includes(lowerQuery) ||
            r.tags.some((t) => t.toLowerCase().includes(lowerQuery))
        );
      } catch {
        return [];
      }
    }
  }

  private async fetchFileContent(downloadUrl: string | null): Promise<string | null> {
    if (!downloadUrl) return null;
    const response = await axios.get<string>(downloadUrl, {
      headers: { Authorization: `Bearer ${this.config.token}` },
      timeout: 15000,
    });
    return response.data;
  }

  private buildRunbook(filename: string, htmlUrl: string, content: string, filePath: string): Runbook {
    const id = filePath.replace(/\.md$/, "");
    const tags = extractTags(content);
    return {
      id,
      title: extractTitle(content, filename.replace(/\.md$/, "").replace(/[-_]/g, " ")),
      description: extractDescription(content),
      source: "github",
      sourceName: this.sourceName,
      url: htmlUrl,
      tags,
      severity: extractSeverity(tags, content),
      steps: parseMarkdownSteps(content),
      owner: undefined,
      lastUpdated: undefined,
      rawContent: content,
    };
  }
}
