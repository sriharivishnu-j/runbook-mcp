// ─── src/adapters/confluence.ts ─── Confluence Cloud REST API adapter ───

import axios, { type AxiosInstance } from "axios";
import type { Runbook, ConfluenceSourceConfig } from "../types.js";
import {
  RunbookAdapter,
  parseMarkdownSteps,
  extractTags,
  extractSeverity,
  extractTitle,
  extractDescription,
} from "./base.js";
import { handleAxiosError } from "../utils.js";

interface ConfluencePage {
  id: string;
  title: string;
  body?: {
    storage?: {
      value: string;
    };
  };
  metadata?: {
    labels?: {
      results: Array<{ name: string }>;
    };
  };
  _links: {
    webui: string;
    next?: string;
  };
}

interface ConfluenceSearchResponse {
  results: ConfluencePage[];
  _links: {
    next?: string;
  };
}

export class ConfluenceAdapter extends RunbookAdapter {
  readonly sourceType = "confluence" as const;
  readonly sourceName: string;
  private config: ConfluenceSourceConfig;
  private client: AxiosInstance;

  constructor(config: ConfluenceSourceConfig) {
    super();
    this.config = config;
    this.sourceName = config.name;

    this.client = axios.create({
      baseURL: `${config.baseUrl}/wiki/rest/api`,
      headers: {
        Authorization: `Basic ${config.token}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      timeout: 30000,
    });
  }

  async listRunbooks(): Promise<Runbook[]> {
    try {
      const runbooks: Runbook[] = [];
      let url = "/content";
      let hasMore = true;

      const params: Record<string, string | number> = {
        spaceKey: this.config.spaceKey,
        expand: "body.storage,metadata.labels",
        limit: 50,
      };

      // Add label filter if specified
      if (this.config.labelFilter) {
        // Use CQL via search to filter by label
        return this.searchByLabel(this.config.labelFilter);
      }

      while (hasMore) {
        const response = await this.client.get<ConfluenceSearchResponse>(url, { params });

        for (const page of response.data.results) {
          try {
            runbooks.push(this.buildRunbook(page));
          } catch {
            process.stderr.write(`⚠️  Failed to parse Confluence page: ${page.title}\n`);
          }
        }

        if (response.data._links.next) {
          url = response.data._links.next;
          // Clear params since next URL includes them
          Object.keys(params).forEach((key) => delete params[key]);
        } else {
          hasMore = false;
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
      const response = await this.client.get<ConfluencePage>(
        `/content/${id}`,
        {
          params: {
            expand: "body.storage,metadata.labels",
          },
        }
      );

      return this.buildRunbook(response.data);
    } catch (error) {
      handleAxiosError(error, this.sourceName);
      return null;
    }
  }

  async searchRunbooks(query: string): Promise<Runbook[]> {
    try {
      const cql = `space="${this.config.spaceKey}" AND text~"${query.replace(/"/g, '\\"')}"`;
      const response = await this.client.get<ConfluenceSearchResponse>("/content/search", {
        params: {
          cql,
          expand: "body.storage,metadata.labels",
          limit: 20,
        },
      });

      return response.data.results.map((page) => this.buildRunbook(page));
    } catch (error) {
      handleAxiosError(error, this.sourceName, true);
      // Fallback: list and filter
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

  private async searchByLabel(label: string): Promise<Runbook[]> {
    try {
      const cql = `space="${this.config.spaceKey}" AND label="${label}"`;
      const response = await this.client.get<ConfluenceSearchResponse>("/content/search", {
        params: {
          cql,
          expand: "body.storage,metadata.labels",
          limit: 50,
        },
      });

      return response.data.results.map((page) => this.buildRunbook(page));
    } catch (error) {
      handleAxiosError(error, this.sourceName);
      return [];
    }
  }

  private buildRunbook(page: ConfluencePage): Runbook {
    const storageContent = page.body?.storage?.value || "";
    const markdown = this.convertStorageToMarkdown(storageContent);
    const labels = page.metadata?.labels?.results?.map((l) => l.name) || [];
    const tags = [...labels, ...extractTags(markdown)];
    const webUrl = `${this.config.baseUrl}/wiki${page._links.webui}`;

    return {
      id: page.id,
      title: page.title || extractTitle(markdown, "Untitled"),
      description: extractDescription(markdown),
      source: "confluence",
      sourceName: this.sourceName,
      url: webUrl,
      tags: [...new Set(tags)],
      severity: extractSeverity(tags, markdown),
      steps: parseMarkdownSteps(markdown),
      owner: undefined,
      lastUpdated: undefined,
      rawContent: markdown,
    };
  }

  /**
   * Convert Confluence Storage Format (HTML-like XML) to markdown.
   */
  private convertStorageToMarkdown(html: string): string {
    let md = html;

    // Headings
    md = md.replace(/<h1[^>]*>(.*?)<\/h1>/gi, "# $1\n");
    md = md.replace(/<h2[^>]*>(.*?)<\/h2>/gi, "## $1\n");
    md = md.replace(/<h3[^>]*>(.*?)<\/h3>/gi, "### $1\n");
    md = md.replace(/<h4[^>]*>(.*?)<\/h4>/gi, "#### $1\n");
    md = md.replace(/<h5[^>]*>(.*?)<\/h5>/gi, "##### $1\n");
    md = md.replace(/<h6[^>]*>(.*?)<\/h6>/gi, "###### $1\n");

    // Code blocks — Confluence structured macro
    md = md.replace(
      /<ac:structured-macro[^>]*ac:name="code"[^>]*>[\s\S]*?<ac:plain-text-body>\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*<\/ac:plain-text-body>[\s\S]*?<\/ac:structured-macro>/gi,
      "\n```\n$1\n```\n"
    );

    // Inline code
    md = md.replace(/<code[^>]*>(.*?)<\/code>/gi, "`$1`");

    // Bold
    md = md.replace(/<strong[^>]*>(.*?)<\/strong>/gi, "**$1**");
    md = md.replace(/<b[^>]*>(.*?)<\/b>/gi, "**$1**");

    // Italic
    md = md.replace(/<em[^>]*>(.*?)<\/em>/gi, "*$1*");
    md = md.replace(/<i[^>]*>(.*?)<\/i>/gi, "*$1*");

    // Links
    md = md.replace(/<a[^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/gi, "[$2]($1)");

    // Ordered lists
    md = md.replace(/<ol[^>]*>([\s\S]*?)<\/ol>/gi, (_, content: string) => {
      let counter = 0;
      return content.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (__, text: string) => {
        counter++;
        return `${counter}. ${text.trim()}\n`;
      });
    });

    // Unordered lists
    md = md.replace(/<ul[^>]*>([\s\S]*?)<\/ul>/gi, (_, content: string) => {
      return content.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, "- $1\n");
    });

    // Paragraphs
    md = md.replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, "$1\n\n");

    // Line breaks
    md = md.replace(/<br\s*\/?>/gi, "\n");

    // Horizontal rules
    md = md.replace(/<hr\s*\/?>/gi, "\n---\n");

    // Tables (basic conversion)
    md = md.replace(/<table[^>]*>([\s\S]*?)<\/table>/gi, (_, tableContent: string) => {
      const rows: string[] = [];
      const rowMatches = tableContent.match(/<tr[^>]*>([\s\S]*?)<\/tr>/gi) || [];
      
      for (let i = 0; i < rowMatches.length; i++) {
        const row = rowMatches[i]!;
        const cells: string[] = [];
        const cellMatches = row.match(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi) || [];
        for (const cell of cellMatches) {
          const text = cell.replace(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/i, "$1").trim();
          cells.push(text);
        }
        rows.push(`| ${cells.join(" | ")} |`);
        
        // Add header separator after first row
        if (i === 0) {
          rows.push(`| ${cells.map(() => "---").join(" | ")} |`);
        }
      }
      
      return rows.join("\n") + "\n\n";
    });

    // Strip remaining XML/HTML tags
    md = md.replace(/<[^>]+>/g, "");

    // Decode HTML entities
    md = md.replace(/&amp;/g, "&");
    md = md.replace(/&lt;/g, "<");
    md = md.replace(/&gt;/g, ">");
    md = md.replace(/&quot;/g, '"');
    md = md.replace(/&#39;/g, "'");
    md = md.replace(/&nbsp;/g, " ");

    // Clean up extra whitespace
    md = md.replace(/\n{3,}/g, "\n\n");

    return md.trim();
  }
}
