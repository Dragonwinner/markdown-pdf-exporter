import * as path from "path";
import * as vscode from "vscode";
import { formatBand, parseBand } from "./bands";
import pageCss from "./exportPage.css";
import { inlineLocalImages } from "./imageInliner";
import { ExportOptions, HostMessage, MarkdownDocument, PageMessage, PageState } from "./types";

const openPanels = new Map<string, vscode.WebviewPanel>();

export async function exportMarkdownAsPdf(
  context: vscode.ExtensionContext,
  explorerUri?: vscode.Uri
): Promise<void> {
  const document = explorerUri
    ? await vscode.workspace.openTextDocument(explorerUri)
    : vscode.window.activeTextEditor?.document;

  if (!document || !isMarkdownDocument(document)) {
    void vscode.window.showWarningMessage(
      "Please open or select a Markdown (.md) file to export as PDF."
    );
    return;
  }

  const uri = document.uri;
  const key = uri.toString();
  const existing = openPanels.get(key);
  if (existing) {
    existing.reveal();
    return;
  }

  const sourceName = path.basename(document.fileName);
  const panel = vscode.window.createWebviewPanel(
    "markdownPdf.export",
    `Export ${sourceName}`,
    vscode.ViewColumn.Active,
    {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "dist")],
      retainContextWhenHidden: true,
    }
  );
  openPanels.set(key, panel);

  const post = (message: HostMessage) => void panel.webview.postMessage(message);
  const subscriptions = [
    panel.webview.onDidReceiveMessage(async (message: PageMessage) => {
      switch (message.type) {
        case "getDocument":
          try {
            post({ type: "document", document: await readMarkdown(uri) });
          } catch (error) {
            post({ type: "documentError", message: messageOf(error) });
          }
          break;
        case "save":
          await savePdf(document, message.base64, message.pageCount, post);
          break;
        case "saveDefaults":
          try {
            await saveDefaults(uri, message.options);
            post({ type: "status", message: "Saved as defaults." });
          } catch (error) {
            post({
              type: "status",
              message: `Could not save defaults: ${messageOf(error)}`,
              error: true,
            });
          }
          break;
      }
    }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.document.uri.toString() === key && event.contentChanges.length > 0) {
        post({ type: "documentChanged" });
      }
    }),
  ];
  panel.onDidDispose(() => {
    openPanels.delete(key);
    subscriptions.forEach((subscription) => subscription.dispose());
  });

  panel.webview.html = exportPageHtml(context, panel.webview, {
    sourceName,
    options: readOptions(uri),
  });
}

async function readMarkdown(uri: vscode.Uri): Promise<MarkdownDocument> {
  const document = await vscode.workspace.openTextDocument(uri);
  const markdown = await inlineLocalImages(document.getText(), uri);
  return extractMermaidFences(markdown, path.basename(document.fileName));
}

function readOptions(uri: vscode.Uri): ExportOptions {
  const config = vscode.workspace.getConfiguration("markdownPdf", uri);
  return {
    previewTheme: config.get<ExportOptions["previewTheme"]>("previewTheme", "default"),
    pageSize: config.get<ExportOptions["pageSize"]>("pageSize", "a4"),
    orientation: config.get<ExportOptions["orientation"]>("orientation", "portrait"),
    margin: config.get<number>("margin", 32),
    highDpi: config.get<number>("highDpi", 2),
    header: parseBand(config.get<string>("header", "")),
    footer: parseBand(config.get<string>("footer", "")),
  };
}

async function saveDefaults(uri: vscode.Uri, options: ExportOptions): Promise<void> {
  const config = vscode.workspace.getConfiguration("markdownPdf", uri);
  const values = {
    ...options,
    header: formatBand(options.header),
    footer: formatBand(options.footer),
  };

  for (const [name, value] of Object.entries(values)) {
    if (config.get(name) === value) {
      continue;
    }
    // Write where the setting is already overridden, or the change would have no effect
    const scopes = config.inspect(name);
    const target =
      scopes?.workspaceFolderValue !== undefined
        ? vscode.ConfigurationTarget.WorkspaceFolder
        : scopes?.workspaceValue !== undefined
          ? vscode.ConfigurationTarget.Workspace
          : vscode.ConfigurationTarget.Global;
    await config.update(name, value, target);
  }
}

async function savePdf(
  document: vscode.TextDocument,
  base64: string,
  pageCount: number,
  post: (message: HostMessage) => void
): Promise<void> {
  const target = await vscode.window.showSaveDialog({
    defaultUri: defaultPdfUri(document),
    filters: { "PDF Document": ["pdf"] },
    saveLabel: "Export as PDF",
    title: "Export Markdown as PDF",
  });
  if (!target) {
    return;
  }

  try {
    await vscode.workspace.fs.writeFile(target, Buffer.from(base64, "base64"));
  } catch (error) {
    const message = `Could not write PDF file: ${messageOf(error)}`;
    post({ type: "status", message, error: true });
    void vscode.window.showErrorMessage(message);
    return;
  }

  const name = path.basename(target.fsPath);
  const pages = pageCount === 1 ? "1 page" : `${pageCount} pages`;
  post({ type: "status", message: `Exported ${name} (${pages}).` });

  const action = await vscode.window.showInformationMessage(
    `Successfully exported ${name} (${pages}).`,
    "Open PDF",
    "Reveal in Explorer"
  );
  if (action === "Open PDF") {
    await vscode.env.openExternal(target);
  } else if (action === "Reveal in Explorer") {
    await vscode.commands.executeCommand("revealFileInOS", target);
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isMarkdownDocument(document: vscode.TextDocument): boolean {
  const extension = path.extname(document.fileName).toLowerCase();
  return (
    document.languageId === "markdown" ||
    extension === ".md" ||
    extension === ".markdown"
  );
}

function defaultPdfUri(document: vscode.TextDocument): vscode.Uri | undefined {
  const baseName =
    document.uri.scheme === "untitled"
      ? "markdown-export.pdf"
      : `${path.parse(document.fileName).name}.pdf`;

  if (document.uri.scheme === "file") {
    return vscode.Uri.file(path.join(path.dirname(document.fileName), baseName));
  }

  return vscode.workspace.workspaceFolders?.[0]
    ? vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, baseName)
    : undefined;
}

function extractMermaidFences(
  markdown: string,
  sourceName: string
): { markdown: string; diagrams: string[]; sourceName: string } {
  const diagrams: string[] = [];
  const fencePattern = /^(`{3,}|~{3,})\s*mermaid[^\r\n]*\r?\n([\s\S]*?)^\1\s*$/gim;

  const prepared = markdown.replace(
    fencePattern,
    (_match, _fence: string, code: string) => {
      const index = diagrams.push(code.trim()) - 1;
      return `\n<div class="mermaid-pdf-diagram" data-mermaid-index="${index}"></div>\n`;
    }
  );

  return { markdown: prepared, diagrams, sourceName };
}

function exportPageHtml(
  context: vscode.ExtensionContext,
  webview: vscode.Webview,
  state: PageState
): string {
  const nonce = nonceValue();
  const scriptUri = webview.asWebviewUri(
    vscode.Uri.joinPath(context.extensionUri, "dist", "exportPage.js")
  );
  const stateJson = JSON.stringify(state).replace(/</g, "\\u003c");
  const bandRows = (name: string) =>
    ["Left", "Center", "Right"]
      .map(
        (side) =>
          `<div class="row"><label for="${name}${side}">${side}</label>` +
          `<input id="${name}${side}" name="${name}${side}" type="text" autocomplete="off"></div>`
      )
      .join("");

  // #ui comes before #document so ids inside the Markdown cannot shadow the page's own
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}' ${webview.cspSource}; font-src ${webview.cspSource} data:;">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Export PDF</title>
  <style>${pageCss}</style>
</head>
<body>
  <script type="application/json" id="state">${stateJson}</script>
  <div id="ui">
    <form id="options">
      <div id="fields">
        <h1>Export PDF</h1>
        <p id="fileName">${escapeHtml(state.sourceName)}</p>

        <fieldset>
          <legend>Page</legend>
          <div class="row"><label for="pageSize">Size</label>
            <select id="pageSize" name="pageSize">
              <option value="a4">A4</option>
              <option value="letter">Letter</option>
              <option value="legal">Legal</option>
            </select></div>
          <div class="row"><label for="orientation">Orientation</label>
            <select id="orientation" name="orientation">
              <option value="portrait">Portrait</option>
              <option value="landscape">Landscape</option>
            </select></div>
          <div class="row"><label for="margin">Margin (pt)</label>
            <input id="margin" name="margin" type="number" min="10" max="80" step="any" required></div>
        </fieldset>

        <fieldset>
          <legend>Header</legend>
          ${bandRows("header")}
        </fieldset>
        <fieldset>
          <legend>Footer</legend>
          ${bandRows("footer")}
          <p class="hint">Insert into the selected header or footer box:</p>
          <div id="inserts">
            <button type="button" data-insert="{title}">Title</button>
            <button type="button" data-insert="{file}">File name</button>
            <button type="button" data-insert="{date}">Date</button>
            <button type="button" data-insert="{page}">Page number</button>
            <button type="button" data-insert="{pages}">Page count</button>
          </div>
        </fieldset>

        <fieldset>
          <legend>Mermaid diagrams</legend>
          <div class="row"><label for="previewTheme">Theme</label>
            <select id="previewTheme" name="previewTheme">
              <option value="default">Default</option>
              <option value="neutral">Neutral</option>
              <option value="dark">Dark</option>
              <option value="forest">Forest</option>
              <option value="base">Base</option>
            </select></div>
          <div class="row"><label for="highDpi">Resolution</label>
            <select id="highDpi" name="highDpi">
              <option value="1">1x</option>
              <option value="2">2x</option>
              <option value="3">3x</option>
            </select></div>
        </fieldset>
      </div>
      <div id="actions">
        <p id="status" role="status">Loading...</p>
        <div id="buttons">
          <button type="submit" id="previewButton">Preview PDF</button>
          <button type="button" id="exportButton" class="primary">Export PDF...</button>
        </div>
        <button type="button" id="saveDefaults" class="link">Save options as defaults</button>
      </div>
    </form>
    <main id="preview" tabindex="0" aria-label="PDF preview"></main>
  </div>
  <article id="document" class="doc" aria-hidden="true"></article>
  <script type="module" nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);
}

function nonceValue(): string {
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let value = "";
  for (let i = 0; i < 32; i++) {
    value += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return value;
}
