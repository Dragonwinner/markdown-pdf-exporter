import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";
import hljsCss from "highlight.js/styles/github.min.css";
import html2canvas from "html2canvas";
import { jsPDF } from "jspdf";
import katex from "katex";
import katexCss from "katex/dist/katex.min.css";
import { marked } from "marked";
import mermaid from "mermaid";
import { Band, ExportOptions, HostMessage, MarkdownDocument, PageMessage, PageState } from "./types";

declare function acquireVsCodeApi(): { postMessage(message: PageMessage): void };

interface PageItem {
  node: Element;
  height: number;
}

interface BuiltPdf {
  base64: string;
  previews: string[];
}

const BAND_HEIGHT = 14;

const vscode = acquireVsCodeApi();
const ui = byId("ui");
const form = byId<HTMLFormElement>("options");
const article = byId("document");
const status = byId("status");
const preview = byId("preview");
const previewButton = byId<HTMLButtonElement>("previewButton");
const exportButton = byId<HTMLButtonElement>("exportButton");
const state: PageState = JSON.parse(byId("state").textContent ?? "");

for (const css of [katexCss, hljsCss]) {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);
}

// --- Options form -----------------------------------------------------------

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function field(name: string): HTMLInputElement | HTMLSelectElement {
  return form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement;
}

const SIDES = ["Left", "Center", "Right"];

function fillForm(options: ExportOptions): void {
  for (const name of ["pageSize", "orientation", "margin", "previewTheme", "highDpi"] as const) {
    field(name).value = String(options[name]);
  }
  for (const band of ["header", "footer"] as const) {
    SIDES.forEach((side, i) => (field(band + side).value = options[band][i]));
  }
}

function readForm(): ExportOptions {
  const band = (name: string) => SIDES.map((side) => field(name + side).value.trim()) as Band;
  return {
    pageSize: field("pageSize").value as ExportOptions["pageSize"],
    orientation: field("orientation").value as ExportOptions["orientation"],
    margin: Number(field("margin").value),
    previewTheme: field("previewTheme").value as ExportOptions["previewTheme"],
    highDpi: Number(field("highDpi").value),
    header: band("header"),
    footer: band("footer"),
  };
}

// Placeholder buttons insert into the header/footer box used last
let lastBandInput = field("footerCenter") as HTMLInputElement;
form.addEventListener("focusin", (event) => {
  const target = event.target as HTMLInputElement;
  if (/^(header|footer)/.test(target.name ?? "")) {
    lastBandInput = target;
  }
});
byId("inserts").addEventListener("click", (event) => {
  const text = (event.target as HTMLElement).dataset.insert;
  if (text) {
    lastBandInput.focus();
    lastBandInput.setRangeText(
      text,
      lastBandInput.selectionStart ?? 0,
      lastBandInput.selectionEnd ?? 0,
      "end"
    );
    markStale();
  }
});

// --- Preview and export -----------------------------------------------------

let current: BuiltPdf | undefined;
let stale = true;
let busy = false;

function update(message: string, error = false): void {
  status.textContent = message;
  status.classList.toggle("error", error);
}

function markStale(): void {
  stale = true;
  if (current && !busy) {
    preview.classList.add("stale");
    update("Preview is out of date.");
  }
}

function setBusy(value: boolean): void {
  busy = value;
  previewButton.disabled = value;
  exportButton.disabled = value;
}

function pageCountText(count: number): string {
  return count === 1 ? "1 page" : `${count} pages`;
}

let onDocument: { resolve(d: MarkdownDocument): void; reject(e: Error): void } | undefined;

function fetchDocument(): Promise<MarkdownDocument> {
  return new Promise((resolve, reject) => {
    onDocument = { resolve, reject };
    vscode.postMessage({ type: "getDocument" });
  });
}

/** Rebuilds the PDF if anything changed. Returns undefined if that failed. */
async function refresh(): Promise<BuiltPdf | undefined> {
  if (current && !stale) {
    return current;
  }
  if (!form.reportValidity()) {
    return undefined;
  }

  setBusy(true);
  preview.classList.add("stale");
  // Cleared first, so edits made while building mark the result stale again
  stale = false;
  try {
    update("Reading document...");
    const built = await buildPdf(await fetchDocument(), readForm());
    current = built;
    preview.replaceChildren(
      ...built.previews.map((url, i) => {
        const image = new Image();
        image.src = url;
        image.alt = `Page ${i + 1}`;
        return image;
      })
    );
    preview.classList.toggle("stale", stale);
    update(stale ? "Preview is out of date." : pageCountText(built.previews.length));
    return built;
  } catch (error) {
    stale = true;
    update(`Could not create the PDF: ${messageOf(error)}`, true);
    return undefined;
  } finally {
    setBusy(false);
  }
}

form.addEventListener("input", markStale);
form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!busy) {
    void refresh();
  }
});
exportButton.addEventListener("click", async () => {
  const built = await refresh();
  if (built) {
    vscode.postMessage({ type: "save", base64: built.base64, pageCount: built.previews.length });
  }
});
byId("saveDefaults").addEventListener("click", () => {
  if (form.reportValidity()) {
    vscode.postMessage({ type: "saveDefaults", options: readForm() });
  }
});

window.addEventListener("message", (event: MessageEvent<HostMessage>) => {
  const message = event.data;
  switch (message.type) {
    case "document":
      onDocument?.resolve(message.document);
      break;
    case "documentError":
      onDocument?.reject(new Error(message.message));
      break;
    case "documentChanged":
      markStale();
      break;
    case "status":
      update(message.message, message.error);
      break;
  }
});

fillForm(state.options);
void refresh();

// --- PDF generation ---------------------------------------------------------

async function buildPdf(source: MarkdownDocument, options: ExportOptions): Promise<BuiltPdf> {
  update('Processing mathematical equations (KaTeX)...');
  await tick();

  let md = source.markdown;
  const codeHolders: string[] = [];

  // 1. Protect fenced code blocks (```...``` and ~~~...~~~)
  md = md.replace(/^(`{3,}|~{3,})[^\r\n]*\r?\n([\s\S]*?)^\1\s*$/gm, (m) => {
    codeHolders.push(m);
    return '@@@CODE_BLOCK_' + (codeHolders.length - 1) + '@@@';
  });

  // 2. Protect inline code (`...`)
  md = md.replace(/(`[^`\n]+`)/g, (m) => {
    codeHolders.push(m);
    return '@@@CODE_BLOCK_' + (codeHolders.length - 1) + '@@@';
  });

  const mathHolders: string[] = [];

  // 3. Extract and render Display Math $$...$$
  md = md.replace(/\$\$([\s\S]+?)\$\$/g, (_, tex) => {
    try {
      const rendered = katex.renderToString(tex.trim(), {
        displayMode: true,
        output: 'html',
        throwOnError: false
      });
      const index = mathHolders.push('<div class="math-display">' + rendered + '</div>') - 1;
      return '\n<div data-pdf-math="' + index + '"></div>\n';
    } catch (e) {
      const fallback = '<pre class="math-error"><code>' + esc(tex) + '</code></pre>';
      const index = mathHolders.push(fallback) - 1;
      return '\n<div data-pdf-math="' + index + '"></div>\n';
    }
  });

  // 4. Extract and render Inline Math $...$
  md = md.replace(/(?<!\\)\$([^\n$]+?)(?<!\\)\$/g, (_, tex) => {
    try {
      const rendered = katex.renderToString(tex.trim(), {
        displayMode: false,
        output: 'html',
        throwOnError: false
      });
      const index = mathHolders.push('<span class="math-inline">' + rendered + '</span>') - 1;
      return '<span data-pdf-math="' + index + '"></span>';
    } catch (e) {
      const fallback = '<span>$' + esc(tex) + '$</span>';
      const index = mathHolders.push(fallback) - 1;
      return '<span data-pdf-math="' + index + '"></span>';
    }
  });

  // 5. Restore code blocks
  md = md.replace(/@@@CODE_BLOCK_(\d+)@@@/g, (_, idx) => codeHolders[Number(idx)] || '');

  update('Parsing Markdown content...');
  await tick();

  const markedHtml = await marked.parse(md, { gfm: true, breaks: false });

  article.innerHTML = DOMPurify.sanitize(markedHtml, {
    ADD_ATTR: [
      'data-mermaid-index', 'data-pdf-math', 'style', 'class',
      'aria-hidden', 'viewBox', 'width', 'height', 'd', 'fill', 'stroke', 'xmlns'
    ],
    ADD_TAGS: [
      'svg', 'path', 'g', 'rect', 'line', 'polygon', 'text', 'defs',
      'clipPath', 'use', 'math', 'semantics', 'mrow', 'mi', 'mo', 'mn',
      'msub', 'msup', 'mfrac', 'msqrt', 'mroot', 'mtext', 'mspace',
      'mover', 'munder', 'munderover', 'mtable', 'mtr', 'mtd'
    ],
    // Stylesheets inside the document could restyle the options page
    FORBID_TAGS: ['style'],
    ALLOW_UNKNOWN_PROTOCOLS: true
  });

  // Color fenced code whose language is named and supported; leave the rest plain
  article.querySelectorAll('pre > code[class*="language-"]').forEach(el => {
    const language = [...el.classList]
      .find(name => name.startsWith('language-'))!
      .slice('language-'.length);
    if (hljs.getLanguage(language)) {
      el.innerHTML = hljs.highlight(el.textContent ?? '', { language, ignoreIllegals: true }).value;
    }
  });

  // 6. Safe DOM-level math placeholder restoration (prevents regex replacement corruptions)
  const mathElements = article.querySelectorAll<HTMLElement>('[data-pdf-math]');
  mathElements.forEach(el => {
    const idx = Number(el.dataset.pdfMath);
    if (!isNaN(idx) && mathHolders[idx] !== undefined) {
      const temp = document.createElement('div');
      temp.innerHTML = mathHolders[idx];
      if (temp.firstElementChild) {
        el.replaceWith(temp.firstElementChild);
      }
    }
  });

  // --- Initialize Mermaid Engine ---
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: options.previewTheme,
    // Mermaid 12 defaults to ELK and a new look; keep the v11 rendering.
    layout: 'dagre',
    look: 'classic',
    flowchart: { wrappingWidth: 200, minNodeWidth: 0 },
    state: { wrappingWidth: 200, minNodeWidth: 0 },
    htmlLabels: false,
    suppressErrorRendering: true,
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
    themeVariables: {
      background: '#ffffff',
      primaryTextColor: '#111827',
      secondaryTextColor: '#111827',
      tertiaryTextColor: '#111827',
      lineColor: '#374151',
      textColor: '#111827'
    }
  });

  const blocks = [...article.querySelectorAll<HTMLElement>('[data-mermaid-index]')];
  if (blocks.length > 0) {
    update('Rendering ' + blocks.length + ' Mermaid diagram(s)...');
    await tick();

    for (let i = 0; i < blocks.length; i++) {
      update('Rendering diagram ' + (i + 1) + ' of ' + blocks.length + '...');
      await tick();

      const block = blocks[i];
      const diagram = source.diagrams[Number(block.dataset.mermaidIndex)];
      if (!diagram) continue;

      try {
        const renderId = 'mdpdf-diagram-' + i + '-' + Date.now();
        const rendered = await mermaid.render(renderId, diagram);
        block.innerHTML = rendered.svg;

        const svgEl = block.querySelector<SVGSVGElement>('svg');
        if (svgEl) {
          const dpiScale = options.highDpi;
          const png = await withTimeout(svgToPng(svgEl, dpiScale), 10000);
          if (png) {
            const img = document.createElement('img');
            const availableWidth = Math.max(1, block.clientWidth - 32);
            const printableHeight = 860;
            const fit = Math.min(1, availableWidth / png.width, printableHeight / png.height);

            img.src = png.url;
            img.alt = 'Mermaid Diagram ' + (i + 1);
            img.width = Math.max(1, Math.floor(png.width * fit));
            img.height = Math.max(1, Math.floor(png.height * fit));
            block.innerHTML = '';
            block.appendChild(img);
          }
        }
      } catch (err) {
        block.innerHTML =
          '<pre><code>' + esc(diagram) + '</code></pre>' +
          '<p style="color:#ef4444;font-weight:600">Diagram Render Warning: ' +
          esc(messageOf(err)) + '</p>';
      }
    }
  }

  update('Finalizing layout assets...');
  await waitForImages(article);
  await document.fonts?.ready;

  // --- Smart Pagination & jsPDF Assembly ---
  const pageSize = options.pageSize;
  const orientation = options.orientation;
  const margin = options.margin;

  const pdf = new jsPDF({
    orientation: orientation,
    unit: 'pt',
    format: pageSize,
    compress: true,
    putOnlyUsedFonts: true
  });

  const pw = pdf.internal.pageSize.getWidth();
  const ph = pdf.internal.pageSize.getHeight();
  const cw = pw - margin * 2;
  // Reserve a readable band for the header/footer even when margins are small
  const header = options.header.some(Boolean) ? options.header : undefined;
  const footer = options.footer.some(Boolean) ? options.footer : undefined;
  const topMargin = header ? Math.max(margin, 32) : margin;
  const bottomMargin = footer ? Math.max(margin, 32) : margin;
  const ch = ph - topMargin - bottomMargin;
  const placeholders: Record<string, string> = {
    title: article.querySelector('h1')?.textContent?.trim() ||
      source.sourceName.replace(/\.[^.]+$/, ''),
    file: source.sourceName,
    date: new Date().toLocaleDateString(),
    pages: ''
  };

  const articleRect = article.getBoundingClientRect();
  const captureWidth = Math.ceil(articleRect.width);
  const naturalPageHeight = Math.floor((captureWidth * ch) / cw);
  const articleStyle = getComputedStyle(article);
  const verticalPadding =
    parseFloat(articleStyle.paddingTop) + parseFloat(articleStyle.paddingBottom);
  const availableHeight = Math.max(1, naturalPageHeight - verticalPadding);

  const items = [...article.children].map(node => {
    const style = getComputedStyle(node);
    const marginY =
      Math.max(0, parseFloat(style.marginTop)) +
      Math.max(0, parseFloat(style.marginBottom));
    return {
      node,
      height: Math.ceil(node.getBoundingClientRect().height + marginY)
    };
  });

  const pages: PageItem[][] = [];
  let page: PageItem[] = [];
  let used = 0;

  for (const item of items) {
    if (page.length && used + item.height > availableHeight) {
      let carry: PageItem[] = [];
      const previous = page[page.length - 1];

      // Avoid orphan headings
      if (page.length > 1 && previous.node.matches('h1, h2, h3, h4, h5, h6')) {
        carry = [page.pop()!];
        used -= carry[0].height;
      }

      pages.push(page);
      page = carry;
      used = carry.reduce((sum, entry) => sum + entry.height, 0);
    }
    page.push(item);
    used += item.height;
  }

  if (page.length || pages.length === 0) {
    pages.push(page);
  }

  placeholders.pages = String(pages.length);

  const previews: string[] = [];
  let pageNumber = 0;
  for (const pageItems of pages) {
    update('Generating page ' + (pageNumber + 1) + ' of ' + pages.length + '...');
    await tick();

    const captureArticle = article.cloneNode(false) as HTMLElement;
    captureArticle.removeAttribute('id');
    captureArticle.setAttribute('aria-hidden', 'true');
    captureArticle.style.position = 'absolute';
    captureArticle.style.left = '0';
    captureArticle.style.top = '0';
    captureArticle.style.margin = '0';
    captureArticle.style.boxShadow = 'none';

    for (const item of pageItems) {
      captureArticle.appendChild(item.node.cloneNode(true));
    }

    document.body.appendChild(captureArticle);
    await waitForImages(captureArticle);

    let pageCanvas;
    try {
      const captureRect = captureArticle.getBoundingClientRect();
      pageCanvas = await html2canvas(captureArticle, {
        scale: 1.5,
        width: Math.ceil(captureRect.width),
        height: Math.ceil(captureRect.height),
        windowWidth: Math.max(
          document.documentElement.clientWidth,
          Math.ceil(captureRect.width)
        ),
        windowHeight: Math.max(
          document.documentElement.clientHeight,
          Math.ceil(captureRect.height)
        ),
        scrollX: 0,
        scrollY: 0,
        backgroundColor: '#ffffff',
        logging: false,
        useCORS: true,
        imageTimeout: 15000,
        ignoreElements: element => element === ui
      });
    } finally {
      captureArticle.remove();
    }

    if (pageNumber > 0) {
      pdf.addPage();
    }

    const fw = Math.min(cw, (ch * pageCanvas.width) / pageCanvas.height);
    const rh = (pageCanvas.height * fw) / pageCanvas.width;
    const xOffset = (pw - fw) / 2;

    pdf.addImage(
      pageCanvas.toDataURL('image/jpeg', 0.94),
      'JPEG',
      xOffset,
      topMargin,
      fw,
      rh,
      undefined,
      'FAST'
    );

    const preview = previewPage(pw, ph);
    preview.context.drawImage(pageCanvas, xOffset, topMargin, fw, rh);

    const bandValues = { ...placeholders, page: String(pageNumber + 1) };
    const drawBand = (band: Band, centerY: number) => {
      const canvas = renderBand(band, bandValues, cw);
      const y = centerY - BAND_HEIGHT / 2;
      pdf.addImage(canvas.toDataURL('image/png'), 'PNG', margin, y, cw, BAND_HEIGHT, undefined, 'FAST');
      preview.context.drawImage(canvas, margin, y, cw, BAND_HEIGHT);
    };
    if (header) drawBand(header, topMargin / 2);
    if (footer) drawBand(footer, ph - bottomMargin / 2);
    previews.push(preview.canvas.toDataURL('image/jpeg', 0.9));

    pageCanvas.width = 1;
    pageCanvas.height = 1;
    pageNumber++;
  }

  update('Encoding PDF...');
  await tick();
  const bytes = new Uint8Array(pdf.output('arraybuffer'));
  let bin = '';
  for (let s = 0; s < bytes.length; s += 32768) {
    bin += String.fromCharCode(...bytes.subarray(s, s + 32768));
  }
  return { base64: btoa(bin), previews };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Canvas is not available.");
  }
  return context;
}

/** A blank page image whose drawing coordinates are PDF points. */
function previewPage(width: number, height: number) {
  const scale = 1200 / width;
  const canvas = document.createElement("canvas");
  canvas.width = 1200;
  canvas.height = Math.round(height * scale);
  const context = context2d(canvas);
  context.scale(scale, scale);
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  return { canvas, context };
}

// Drawn through a canvas because jsPDF's built-in fonts only cover Latin text
function renderBand(band: Band, values: Record<string, string>, width: number): HTMLCanvasElement {
  const [left, center, right] = band.map(part =>
    part.replace(/\{(title|file|date|page|pages)\}/g, (_, key: string) => values[key])
  );

  const scale = 4;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = BAND_HEIGHT * scale;
  const ctx = context2d(canvas);
  ctx.scale(scale, scale);
  ctx.font = '9px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
  ctx.fillStyle = '#4b5563';
  ctx.textBaseline = 'middle';

  // With a center text each part gets a third; otherwise left and right share the line
  const gap = 12;
  const roomBeside = (other: string) =>
    center ? width / 3 - gap : width - Math.min(ctx.measureText(other).width, width / 2) - gap;
  const fit = (text: string, maxWidth: number) => {
    if (ctx.measureText(text).width <= maxWidth) return text;
    const chars = [...text];
    while (chars.length && ctx.measureText(chars.join('') + '…').width > maxWidth) chars.pop();
    return chars.join('') + '…';
  };
  const draw = (text: string, align: CanvasTextAlign, position: number, maxWidth: number) => {
    if (!text) return;
    ctx.textAlign = align;
    ctx.fillText(fit(text, maxWidth), position, BAND_HEIGHT / 2);
  };
  draw(left, 'left', 0, right ? roomBeside(right) : center ? width / 3 - gap : width);
  draw(center, 'center', width / 2, left || right ? width / 3 : width);
  draw(right, 'right', width, left ? roomBeside(left) : center ? width / 3 - gap : width);

  return canvas;
}

function tick() {
  return new Promise(resolve => setTimeout(resolve, 25));
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([
    promise,
    new Promise<null>(resolve => setTimeout(() => resolve(null), ms))
  ]);
}

async function svgToPng(
  svgEl: SVGSVGElement,
  scale: number
): Promise<{ url: string; width: number; height: number } | null> {
  try {
    const box = svgEl.viewBox?.baseVal;
    const sw = box?.width || svgEl.getBoundingClientRect().width || 800;
    const sh = box?.height || svgEl.getBoundingClientRect().height || 600;
    const w = Math.ceil(sw) * scale;
    const h = Math.ceil(sh) * scale;

    const clone = svgEl.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', String(Math.ceil(sw)));
    clone.setAttribute('height', String(Math.ceil(sh)));
    clone.style.backgroundColor = '#ffffff';
    clone.style.colorScheme = 'light';

    const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    bg.setAttribute('width', '100%');
    bg.setAttribute('height', '100%');
    bg.setAttribute('fill', '#ffffff');
    clone.insertBefore(bg, clone.firstChild);

    const svgStr = new XMLSerializer().serializeToString(clone);
    const dataUrl =
      'data:image/svg+xml;base64,' +
      btoa(unescape(encodeURIComponent(svgStr)));

    return new Promise(resolve => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          resolve({
            url: canvas.toDataURL('image/png'),
            width: sw,
            height: sh
          });
        } else {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = dataUrl;
    });
  } catch {
    return null;
  }
}

function waitForImages(root: HTMLElement) {
  return Promise.all(
    [...root.querySelectorAll('img')].map(
      img =>
        img.complete
          ? Promise.resolve()
          : new Promise<unknown>(resolve => {
              img.onload = resolve;
              img.onerror = resolve;
            })
    )
  );
}

function esc(text: string): string {
  return text.replace(
    /[&<>"']/g,
    char =>
      (({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
      } as Record<string, string>)[char])
  );
}
