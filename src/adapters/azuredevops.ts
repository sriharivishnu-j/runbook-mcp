// ─── src/adapters/azuredevops.ts ─── Azure DevOps Wiki adapter ───

import axios, { type AxiosInstance } from "axios";
import type { Runbook, AzureDevOpsSourceConfig } from "../types.js";
import {
  RunbookAdapter,
  parseMarkdownSteps,
  extractTags,
  extractSeverity,
  extractTitle,
  extractDescription,
} from "./base.js";
import { handleAxiosError } from "../utils.js";

interface WikiPage {
  id: number;
  path: string;
  url: string;
  remoteUrl: string;
  content?: string;
  subPages?: WikiPage[];
}

interface WikiSearchResult {
  results: Array<{
    wiki: { name: string };
    path: string;
    fileName: string;
  }>;
}

export class AzureDevOpsAdapter extends RunbookAdapter {
  readonly sourceType = "azuredevops" as const;
  readonly sourceName: string;
  private config: AzureDevOpsSourceConfig;
  private client: AxiosInstance;
  private searchClient: AxiosInstance;

  constructor(config: AzureDevOpsSourceConfig) {
    super();
    this.config = config;
    this.sourceName = config.name;

    const authHeader = `Basic ${Buffer.from(`:${config.token}`).toString("base64")}`;

    this.client = axios.create({
      baseURL: `https://dev.azure.com/${config.org}/${config.project}/_apis`,
      headers: {
        Authorization: authHeader,
        "Content-Type": "application/json",
      },
      timeout: 30000,
    });

    this.searchClient = axios.create({
      baseURL: `https://almsearch.dev.azure.com/${config.org}/${config.project}/_apis`,
      headers: {
        Authorization: authHeader,
        "Content-Type": "application/json",
      },
      timeout: 30000,
    });
  }

  async listRunbooks(): Promise<Runbook[]> {
    try {
      const wikiPath = this.config.path || "/";
      const response = await this.client.get<WikiPage>(
        `/wiki/wikis/${encodeURIComponent(this.config.wiki)}/pages`,
        {
          params: {
            path: wikiPath,
            recursionLevel: "oneLevel",
            "api-version": "7.1",
            includeContent: false,
          },
        }
      );

      const runbooks: Runbook[] = [];
      const subPages = response.data.subPages || [];

      for (const page of subPages) {
        try {
          const pageContent = await this.fetchPageContent(page.path);
          if (pageContent) {
            runbooks.push(this.buildRunbook(page.id, page.path, page.remoteUrl, pageContent));
          }
        } catch {
          process.stderr.write(`⚠️  Failed to fetch page ${page.path} from ADO\n`);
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
      // Try by page ID (numeric) or path
      const isNumeric = /^\d+$/.test(id);
      let path: string;
      let url: string;

      if (isNumeric) {
        // Fetch by page ID
        const response = await this.client.get<WikiPage>(
          `/wiki/wikis/${encodeURIComponent(this.config.wiki)}/pages/${id}`,
          {
            params: {
              includeContent: true,
              "api-version": "7.1",
            },
          }
        );
        path = response.data.path;
        url = response.data.remoteUrl;
        const content = response.data.content || "";
        return this.buildRunbook(parseInt(id, 10), path, url, content);
      } else {
        // Treat id as a path
        path = id.startsWith("/") ? id : `/${id}`;
        const response = await this.client.get<WikiPage>(
          `/wiki/wikis/${encodeURIComponent(this.config.wiki)}/pages`,
          {
            params: {
              path,
              includeContent: true,
              "api-version": "7.1",
            },
          }
        );
        url = response.data.remoteUrl;
        const content = response.data.content || "";
        return this.buildRunbook(response.data.id, path, url, content);
      }
    } catch (error) {
      handleAxiosError(error, this.sourceName);
      return null;
    }
  }

  async searchRunbooks(query: string): Promise<Runbook[]> {
    try {
      // Try the wiki search API
      const response = await this.searchClient.post<WikiSearchResult>(
        "/search/wikisearchresults",
        {
          searchText: query,
          $top: 20,
          filters: {
            Wiki: [this.config.wiki],
          },
        },
        {
          params: { "api-version": "7.1" },
        }
      );

      const runbooks: Runbook[] = [];
      for (const result of response.data.results) {
        try {
          const rb = await this.getRunbook(result.path);
          if (rb) runbooks.push(rb);
        } catch {
          // Skip failures
        }
      }

      return runbooks;
    } catch {
      // Fallback: filter listRunbooks by query
      process.stderr.write(`⚠️  ADO search API unavailable, falling back to list + filter\n`);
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

  private async fetchPageContent(pagePath: string): Promise<string | null> {
    try {
      const response = await this.client.get<WikiPage>(
        `/wiki/wikis/${encodeURIComponent(this.config.wiki)}/pages`,
        {
          params: {
            path: pagePath,
            includeContent: true,
            "api-version": "7.1",
          },
        }
      );
      return response.data.content || null;
    } catch {
      return null;
    }
  }

  private buildRunbook(pageId: number, pagePath: string, remoteUrl: string, content: string): Runbook {
    const pathSegments = pagePath.split("/").filter(Boolean);
    const lastSegment = pathSegments[pathSegments.length - 1] || "Untitled";
    const title = lastSegment.replace(/-/g, " ");
    const tags = extractTags(content);

    return {
      id: pageId.toString(),
      title: extractTitle(content, title),
      description: extractDescription(content),
      source: "azuredevops",
      sourceName: this.sourceName,
      url: remoteUrl || `https://dev.azure.com/${this.config.org}/${this.config.project}/_wiki/wikis/${this.config.wiki}?pagePath=${encodeURIComponent(pagePath)}`,
      tags,
      severity: extractSeverity(tags, content),
      steps: parseMarkdownSteps(content),
      owner: undefined,
      lastUpdated: undefined,
      rawContent: content,
    };
  }
}
