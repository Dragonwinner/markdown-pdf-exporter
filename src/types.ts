/** Left, center and right text of a page header or footer. */
export type Band = [string, string, string];

export interface ExportOptions {
  previewTheme: "default" | "neutral" | "dark" | "forest" | "base";
  pageSize: "a4" | "letter" | "legal";
  orientation: "portrait" | "landscape";
  margin: number;
  highDpi: number;
  header: Band;
  footer: Band;
}

export interface MarkdownDocument {
  markdown: string;
  diagrams: string[];
  sourceName: string;
}

/** Initial state, embedded in the page as JSON. */
export interface PageState {
  sourceName: string;
  options: ExportOptions;
}

export type PageMessage =
  | { type: "getDocument" }
  | { type: "save"; base64: string; pageCount: number }
  | { type: "saveDefaults"; options: ExportOptions };

export type HostMessage =
  | { type: "document"; document: MarkdownDocument }
  | { type: "documentError"; message: string }
  | { type: "documentChanged" }
  | { type: "status"; message: string; error?: boolean };
