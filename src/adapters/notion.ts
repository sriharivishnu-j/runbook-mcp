// ─── src/adapters/notion.ts ─── Notion API adapter ───

import axios, { type AxiosInstance } from "axios";
import type { Runbook, NotionSourceConfig } from "../types.js";
import {
  RunbookAdapter,
  parseMarkdownSteps,
  extractSeverity,
} from "./base.js";
import { handleAxiosError } from "../utils.js";

// ─── Notion API types ───

interface NotionRichText {
  plain_text: string;
  href?: string | null;
}

interface NotionBlock {
  id: string;
  type: string;
  heading_1?: { rich_text: NotionRichText[] };
  heading_2?: { rich_text: NotionRichText[] };
  heading_3?: { rich_text: NotionRichText[] };
  paragraph?: { rich_text: NotionRichText[] };
  bulleted_list_item?: { rich_text: NotionRichText[] };
  numbered_list_item?: { rich_text: NotionRichText[] };
  code?: { rich_text: NotionRichText[]; language: string };
  divider?: object;
  callout?: { rich_text: NotionRichText[]; icon?: { emoji?: string } };
  toggle?: { rich_text: NotionRichText[] };
  to_do?: { rich_text: NotionRichText[]; checked: boolean };
  quote?: { rich_text: NotionRichText[] };
}

interface NotionPage {
  id: string;
  url: string;
  last_edited_time: string;
  properties: Record<string, NotionProperty>;
}

interface NotionProperty {
  type: string;
  title?: NotionRichText[];
  rich_text?: NotionRichText[];
  multi_select?: Array<{ name: string }>;
  select?: { name: string };
  url?: string;
  date?: { start: string };
}

interface NotionDatabaseQueryResponse {
  results: NotionPage[];
  has_more: boolean;
  next_cursor: string | null;
}

interface NotionBlocksResponse {
  results: NotionBlock[];
  has_more: boolean;
  next_cursor: string | null;
}

interface NotionSearchResponse {
  results: NotionPage[];
  has_more: boolean;
  next_cursor: string | null;
}

export class NotionAdapter extends RunbookAdapter {
  readonly sourceType = "notion" as const;
  readonly sourceName: string;
  private config: NotionSourceConfig;
  private client: AxiosInstance;

  constructor(config: NotionSourceConfig) {
    super();
    this.config = config;
    this.sourceName = config.name;

    this.client = axios.create({
      baseURL: "https://api.notion.com/v1",
      headers: {
        Authorization: `Bearer ${config.token}`,
        "Notion-Version": "2022-06-28",
        "Content-Type": "application/json",
      },
      timeout: 30000,
    });
  }

  async listRunbooks(): Promise<Runbook[]> {
    try {
      const runbooks: Runbook[] = [];
      let hasMore = true;
      let startCursor: string | undefined;

      while (hasMore) {
        const body: Record<string, unknown> = {
          page_size: 50,
        };
        if (startCursor) {
          body["start_cursor"] = startCursor;
        }

        const response = await this.client.post<NotionDatabaseQueryResponse>(
          `/databases/${this.config.databaseId}/query`,
          body
        );

        for (const page of response.data.results) {
          try {
            const blocks = await this.fetchBlocks(page.id);
            runbooks.push(this.buildRunbook(page, blocks));
          } catch {
            process.stderr.write(`⚠️  Failed to fetch blocks for Notion page: ${page.id}\n`);
          }
        }

        hasMore = response.data.has_more;
        startCursor = response.data.next_cursor || undefined;
      }

      return runbooks;
    } catch (error) {
      handleAxiosError(error, this.sourceName);
      return [];
    }
  }

  async getRunbook(id: string): Promise<Runbook | null> {
    try {
      const pageResponse = await this.client.get<NotionPage>(`/pages/${id}`);
      const blocks = await this.fetchBlocks(id);
      return this.buildRunbook(pageResponse.data, blocks);
    } catch (error) {
      handleAxiosError(error, this.sourceName);
      return null;
    }
  }

  async searchRunbooks(query: string): Promise<Runbook[]> {
    try {
      const response = await this.client.post<NotionSearchResponse>("/search", {
        query,
        filter: {
          property: "object",
          value: "page",
        },
        page_size: 20,
      });

      const runbooks: Runbook[] = [];
      for (const page of response.data.results) {
        try {
          const blocks = await this.fetchBlocks(page.id);
          runbooks.push(this.buildRunbook(page, blocks));
        } catch {
          // Skip pages that fail
        }
      }

      return runbooks;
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

  private async fetchBlocks(pageId: string): Promise<NotionBlock[]> {
    const allBlocks: NotionBlock[] = [];
    let hasMore = true;
    let startCursor: string | undefined;

    while (hasMore) {
      const params: Record<string, string | number> = { page_size: 100 };
      if (startCursor) {
        params["start_cursor"] = startCursor;
      }

      const response = await this.client.get<NotionBlocksResponse>(
        `/blocks/${pageId}/children`,
        { params }
      );

      allBlocks.push(...response.data.results);
      hasMore = response.data.has_more;
      startCursor = response.data.next_cursor || undefined;
    }

    return allBlocks;
  }

  /**
   * Convert a single Notion block to markdown text.
   */
  private blockToMarkdown(block: NotionBlock): string {
    const richTextToPlain = (rt: NotionRichText[]): string =>
      rt.map((t) => t.plain_text).join("");

    switch (block.type) {
      case "heading_1":
        return `# ${richTextToPlain(block.heading_1?.rich_text || [])}`;
      case "heading_2":
        return `## ${richTextToPlain(block.heading_2?.rich_text || [])}`;
      case "heading_3":
        return `### ${richTextToPlain(block.heading_3?.rich_text || [])}`;
      case "paragraph":
        return richTextToPlain(block.paragraph?.rich_text || []);
      case "bulleted_list_item":
        return `- ${richTextToPlain(block.bulleted_list_item?.rich_text || [])}`;
      case "numbered_list_item":
        return `1. ${richTextToPlain(block.numbered_list_item?.rich_text || [])}`;
      case "code": {
        const lang = block.code?.language || "";
        const text = richTextToPlain(block.code?.rich_text || []);
        return `\`\`\`${lang}\n${text}\n\`\`\``;
      }
      case "divider":
        return "---";
      case "callout": {
        const icon = block.callout?.icon?.emoji || "💡";
        const text = richTextToPlain(block.callout?.rich_text || []);
        return `> ${icon} ${text}`;
      }
      case "toggle":
        return `## ${richTextToPlain(block.toggle?.rich_text || [])}`;
      case "to_do": {
        const checked = block.to_do?.checked ? "x" : " ";
        const text = richTextToPlain(block.to_do?.rich_text || []);
        return `- [${checked}] ${text}`;
      }
      case "quote":
        return `> ${richTextToPlain(block.quote?.rich_text || [])}`;
      default:
        return "";
    }
  }

  private buildRunbook(page: NotionPage, blocks: NotionBlock[]): Runbook {
    // Extract title from page properties
    let title = "Untitled";
    for (const [, prop] of Object.entries(page.properties)) {
      if (prop.type === "title" && prop.title) {
        title = prop.title.map((t) => t.plain_text).join("");
        break;
      }
    }

    // Convert blocks to markdown
    const markdownLines = blocks.map((b) => this.blockToMarkdown(b)).filter(Boolean);
    const markdown = markdownLines.join("\n\n");

    // Extract tags from multi_select properties named "Tags" or "Labels"
    const tags: string[] = [];
    for (const [key, prop] of Object.entries(page.properties)) {
      const keyLower = key.toLowerCase();
      if ((keyLower === "tags" || keyLower === "labels") && prop.type === "multi_select" && prop.multi_select) {
        tags.push(...prop.multi_select.map((s) => s.name));
      }
      if ((keyLower === "severity" || keyLower === "priority") && prop.type === "select" && prop.select) {
        tags.push(prop.select.name);
      }
    }

    // Extract owner
    let owner: string | undefined;
    for (const [key, prop] of Object.entries(page.properties)) {
      if (key.toLowerCase() === "owner" && prop.type === "rich_text" && prop.rich_text) {
        owner = prop.rich_text.map((t) => t.plain_text).join("");
      }
    }

    const description = markdownLines.find((l) => l.length > 0 && !l.startsWith("#")) || title;

    return {
      id: page.id,
      title,
      description,
      source: "notion",
      sourceName: this.sourceName,
      url: page.url,
      tags: [...new Set(tags)],
      severity: extractSeverity(tags, markdown),
      steps: parseMarkdownSteps(markdown),
      owner,
      lastUpdated: page.last_edited_time,
      rawContent: markdown,
    };
  }
}
