import { PDFDocument, PageSizes, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { buildComplaintFilename } from "./complaintDocument.js";

const FONT_URLS = {
  regular: new URL("../../node_modules/dejavu-fonts-ttf/ttf/DejaVuSans.ttf", import.meta.url),
  bold: new URL("../../node_modules/dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf", import.meta.url),
  mono: new URL("../../node_modules/dejavu-fonts-ttf/ttf/DejaVuSansMono.ttf", import.meta.url),
  serif: new URL("../../node_modules/dejavu-fonts-ttf/ttf/DejaVuSerif.ttf", import.meta.url),
};

const A4_WIDTH = PageSizes.A4[0]; // 595.28
const A4_HEIGHT = PageSizes.A4[1]; // 841.89
const MARGIN_X = 46;
const TOP_MARGIN_PAGE_1 = 44;
const TOP_MARGIN_CONTINUATION = 64;
const BOTTOM_MARGIN = 58;
const CONTENT_WIDTH = A4_WIDTH - MARGIN_X * 2; // 503.28

const DEVANAGARI_TEXT_PATTERN = /[\u0900-\u097F\uA8E0-\uA8FF\u{11B00}-\u{11B5F}]/u;

const COLORS = {
  white: rgb(1, 1, 1),
  ink: rgb(0.125, 0.149, 0.125),
  inkSecondary: rgb(0.263, 0.294, 0.263),
  muted: rgb(0.42, 0.451, 0.412),
  accent: rgb(0.259, 0.42, 0.345),
  accentSoft: rgb(0.945, 0.961, 0.945),
  surfaceSoft: rgb(0.969, 0.973, 0.957),
  border: rgb(0.865, 0.886, 0.851),
  borderStrong: rgb(0.78, 0.808, 0.765),
  amberFill: rgb(0.988, 0.973, 0.929),
  amberBorder: rgb(0.91, 0.867, 0.761),
  amberInk: rgb(0.502, 0.42, 0.255),
};

let cachedFontBytesPromise = null;

function containsDevanagariText(value, visited = new Set()) {
  if (typeof value === "string") return DEVANAGARI_TEXT_PATTERN.test(value);
  if (!value || typeof value !== "object" || visited.has(value)) return false;
  visited.add(value);
  return Object.values(value).some((item) => containsDevanagariText(item, visited));
}

async function readFontAsset(url) {
  if (url.protocol === "file:") {
    const fsSpec = "node:fs/promises";
    const urlSpec = "node:url";
    const fsModule = await import(/* @vite-ignore */ fsSpec);
    const urlModule = await import(/* @vite-ignore */ urlSpec);
    return new Uint8Array(await fsModule.readFile(urlModule.fileURLToPath(url)));
  }
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Unable to load embedded document font (${response.status}).`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

async function loadDefaultFontBytes() {
  if (!cachedFontBytesPromise) {
    cachedFontBytesPromise = Promise.all([
      readFontAsset(FONT_URLS.regular),
      readFontAsset(FONT_URLS.bold),
      readFontAsset(FONT_URLS.mono),
      readFontAsset(FONT_URLS.serif),
    ]).then(([regular, bold, mono, serif]) => ({ regular, bold, mono, serif })).catch((error) => {
      cachedFontBytesPromise = null;
      throw error;
    });
  }
  return cachedFontBytesPromise;
}

export function sanitizePdfText(input) {
  if (input === null || input === undefined) return "";
  return String(input)
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "  ")
    // Strip ASCII control chars except newline (\n) and astral emoji/surrogates outside BMP if needed.
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, "");
}

function measureWidth(font, text, size) {
  try {
    return font.widthOfTextAtSize(text, size);
  } catch {
    // Fallback conservative estimate if a rare glyph fails metric lookup.
    return text.length * size * 0.6;
  }
}

function splitLongToken(font, token, size, maxWidth) {
  const parts = [];
  let current = "";
  for (const ch of Array.from(token)) {
    const candidate = current + ch;
    if (current && measureWidth(font, candidate, size) > maxWidth) {
      parts.push(current);
      current = ch;
    } else {
      current = candidate;
    }
  }
  if (current) parts.push(current);
  return parts;
}

export function wrapTextLines(font, text, size, maxWidth) {
  const normalized = sanitizePdfText(text);
  if (!normalized) return [];
  const paragraphs = normalized.split("\n");
  const lines = [];

  for (const paragraph of paragraphs) {
    if (!paragraph.trim()) {
      lines.push("");
      continue;
    }
    const tokens = paragraph.match(/\S+|\s+/g) || [paragraph];
    let currentLine = "";

    for (const token of tokens) {
      const isSpace = /^\s+$/.test(token);
      if (isSpace) {
        if (!currentLine) continue;
        const candidate = currentLine + " ";
        if (measureWidth(font, candidate, size) <= maxWidth) {
          currentLine = candidate;
        }
        continue;
      }

      const candidate = currentLine + token;
      if (measureWidth(font, candidate, size) <= maxWidth) {
        currentLine = candidate;
        continue;
      }

      if (currentLine.trim()) {
        lines.push(currentLine.trimEnd());
        currentLine = "";
      }

      if (measureWidth(font, token, size) <= maxWidth) {
        currentLine = token;
      } else {
        const chunks = splitLongToken(font, token, size, maxWidth);
        for (let i = 0; i < chunks.length - 1; i += 1) {
          lines.push(chunks[i]);
        }
        currentLine = chunks[chunks.length - 1] || "";
      }
    }

    if (currentLine.trim()) {
      lines.push(currentLine.trimEnd());
    }
  }

  return lines;
}

function truncateTextToWidth(font, text, size, maxWidth) {
  const clean = sanitizePdfText(text).replace(/\n+/g, " ").trim();
  if (measureWidth(font, clean, size) <= maxWidth) return clean;
  const ellipsis = "…";
  let result = "";
  for (const ch of Array.from(clean)) {
    const next = result + ch;
    if (measureWidth(font, next + ellipsis, size) > maxWidth) break;
    result = next;
  }
  return result + ellipsis;
}

function createLayoutContext(pdfDoc, fonts) {
  const pages = [];
  let page = null;
  let y = 0;

  function addPage(isFirst = false) {
    page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
    pages.push(page);
    y = A4_HEIGHT - (isFirst ? TOP_MARGIN_PAGE_1 : TOP_MARGIN_CONTINUATION);
    return page;
  }

  addPage(true);

  function remainingSpace() {
    return y - BOTTOM_MARGIN;
  }

  function ensureSpace(heightNeeded, onNewPage) {
    if (remainingSpace() < heightNeeded) {
      addPage(false);
      if (typeof onNewPage === "function") onNewPage();
      return true;
    }
    return false;
  }

  function drawWrappedLines({
    lines,
    x = MARGIN_X,
    font = fonts.regular,
    size = 9.5,
    lineHeight = 13.5,
    color = COLORS.inkSecondary,
    paragraphGap = 4,
    onPageBreak,
  }) {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (line === "") {
        y -= paragraphGap;
        continue;
      }
      if (remainingSpace() < lineHeight) {
        addPage(false);
        if (typeof onPageBreak === "function") onPageBreak();
      }
      y -= lineHeight;
      page.drawText(line, { x, y: y + 3, size, font, color });
    }
  }

  function drawSectionHeading(title, subtitle = "", minBodySpace = 36) {
    const subLines = subtitle ? wrapTextLines(fonts.regular, subtitle, 8.5, CONTENT_WIDTH) : [];
    const needed = 28 + subLines.length * 12 + minBodySpace;
    ensureSpace(needed);
    y -= 10;
    page.drawText(sanitizePdfText(title), {
      x: MARGIN_X,
      y: y - 10,
      size: 11,
      font: fonts.bold,
      color: COLORS.ink,
    });
    y -= 15;
    page.drawLine({
      start: { x: MARGIN_X, y },
      end: { x: MARGIN_X + CONTENT_WIDTH, y },
      thickness: 0.75,
      color: COLORS.border,
    });
    y -= 7;
    if (subLines.length) {
      drawWrappedLines({
        lines: subLines,
        font: fonts.regular,
        size: 8.5,
        lineHeight: 12,
        color: COLORS.muted,
      });
      y -= 3;
    }
  }

  function drawTable({ columns, rows, headerFontSize = 8, bodyFontSize = 8.5, cellPaddingX = 7, cellPaddingY = 6 }) {
    const headerLineHeight = 11;
    const bodyLineHeight = 11.5;

    function drawHeaderRow() {
      const headerHeight = headerLineHeight + cellPaddingY * 2;
      ensureSpace(headerHeight + 24);
      const topY = y;
      const bottomY = topY - headerHeight;
      page.drawRectangle({
        x: MARGIN_X,
        y: bottomY,
        width: CONTENT_WIDTH,
        height: headerHeight,
        color: COLORS.accentSoft,
        borderColor: COLORS.borderStrong,
        borderWidth: 0.6,
      });
      let colX = MARGIN_X;
      for (let i = 0; i < columns.length; i += 1) {
        const col = columns[i];
        if (i > 0) {
          page.drawLine({
            start: { x: colX, y: topY },
            end: { x: colX, y: bottomY },
            thickness: 0.5,
            color: COLORS.border,
          });
        }
        const label = truncateTextToWidth(fonts.bold, col.header, headerFontSize, col.width - cellPaddingX * 2);
        page.drawText(label, {
          x: colX + cellPaddingX,
          y: topY - cellPaddingY - 8.5,
          size: headerFontSize,
          font: fonts.bold,
          color: COLORS.accent,
        });
        colX += col.width;
      }
      y = bottomY;
    }

    drawHeaderRow();

    for (let r = 0; r < rows.length; r += 1) {
      const row = rows[r];
      const preparedCells = columns.map((col, idx) => {
        const cell = row[idx];
        const segments = Array.isArray(cell) ? cell : [cell];
        const renderedLines = [];
        for (const seg of segments) {
          if (!seg || !seg.text) continue;
          const font = seg.mono ? fonts.mono : seg.bold ? fonts.bold : fonts.regular;
          const size = seg.size || bodyFontSize;
          const color = seg.color || COLORS.inkSecondary;
          const wrapped = wrapTextLines(font, seg.text, size, col.width - cellPaddingX * 2);
          for (const line of wrapped) {
            renderedLines.push({
              text: line,
              font,
              size,
              color,
              lineHeight: seg.lineHeight || bodyLineHeight,
            });
          }
        }
        const contentHeight = renderedLines.reduce(
          (sum, line) => sum + (line.text === "" ? 4 : line.lineHeight),
          0,
        );
        return {
          lines: renderedLines,
          height: Math.max(16, contentHeight + cellPaddingY * 2),
        };
      });

      const rowHeight = Math.max(...preparedCells.map((c) => c.height));
      if (remainingSpace() < rowHeight) {
        addPage(false);
        drawHeaderRow();
      }

      const topY = y;
      const bottomY = topY - rowHeight;
      page.drawRectangle({
        x: MARGIN_X,
        y: bottomY,
        width: CONTENT_WIDTH,
        height: rowHeight,
        color: r % 2 === 1 ? COLORS.surfaceSoft : COLORS.white,
        borderColor: COLORS.border,
        borderWidth: 0.5,
      });

      let colX = MARGIN_X;
      for (let c = 0; c < columns.length; c += 1) {
        const col = columns[c];
        if (c > 0) {
          page.drawLine({
            start: { x: colX, y: topY },
            end: { x: colX, y: bottomY },
            thickness: 0.5,
            color: COLORS.border,
          });
        }
        let lineY = topY - cellPaddingY;
        for (const line of preparedCells[c].lines) {
          if (line.text === "") {
            lineY -= 4;
            continue;
          }
          lineY -= line.lineHeight;
          page.drawText(line.text, {
            x: colX + cellPaddingX,
            y: lineY + 2.5,
            size: line.size,
            font: line.font,
            color: line.color,
          });
        }
        colX += col.width;
      }

      y = bottomY;
    }

    y -= 8;
  }

  function drawCalloutBox({ title = "", lines = [], fill = COLORS.amberFill, border = COLORS.amberBorder, titleColor = COLORS.amberInk, textColor = COLORS.inkSecondary, fontSize = 8.5, lineHeight = 12 }) {
    const wrappedBlocks = lines.flatMap((item) => {
      const wrapped = wrapTextLines(fonts.regular, item, fontSize, CONTENT_WIDTH - 22);
      return wrapped.length ? wrapped : [];
    });
    const titleHeight = title ? 15 : 0;
    const totalHeight = 14 + titleHeight + wrappedBlocks.length * lineHeight;

    if (totalHeight <= remainingSpace()) {
      const topY = y;
      const bottomY = topY - totalHeight;
      page.drawRectangle({
        x: MARGIN_X,
        y: bottomY,
        width: CONTENT_WIDTH,
        height: totalHeight,
        color: fill,
        borderColor: border,
        borderWidth: 0.75,
      });
      let cursorY = topY - 12;
      if (title) {
        page.drawText(sanitizePdfText(title), {
          x: MARGIN_X + 10,
          y: cursorY,
          size: 8.5,
          font: fonts.bold,
          color: titleColor,
        });
        cursorY -= 14;
      }
      for (const line of wrappedBlocks) {
        if (line === "") {
          cursorY -= 4;
          continue;
        }
        page.drawText(line, {
          x: MARGIN_X + 10,
          y: cursorY,
          size: fontSize,
          font: fonts.regular,
          color: textColor,
        });
        cursorY -= lineHeight;
      }
      y = bottomY - 8;
      return;
    }

    // Multi-page fallback for long warning lists so nothing is ever clipped.
    if (title) {
      ensureSpace(26);
      page.drawText(sanitizePdfText(title), {
        x: MARGIN_X,
        y: y - 10,
        size: 8.5,
        font: fonts.bold,
        color: titleColor,
      });
      y -= 15;
    }
    drawWrappedLines({
      lines: wrappedBlocks,
      x: MARGIN_X + 8,
      font: fonts.regular,
      size: fontSize,
      lineHeight,
      color: textColor,
    });
    y -= 6;
  }

  return {
    get page() {
      return page;
    },
    get y() {
      return y;
    },
    set y(value) {
      y = value;
    },
    pages,
    addPage,
    remainingSpace,
    ensureSpace,
    drawWrappedLines,
    drawSectionHeading,
    drawTable,
    drawCalloutBox,
  };
}

/**
 * Generates an A4 portrait PDF entirely on the user's device from the shared
 * complaint document model. Returns { bytes: Uint8Array, filename: string, pageCount: number }.
 */
export async function generateComplaintPdf(model, options = {}) {
  if (!model || typeof model !== "object") {
    throw new Error("Document data is missing.");
  }
  if (containsDevanagariText(model)) {
    throw new Error(
      "Devanagari text (including Hindi and Marathi) cannot currently be shaped reliably in PDF export. No PDF was created. Download the TXT draft to preserve this text.",
    );
  }

  const fontBytes = options.fontBytes || (await loadDefaultFontBytes());
  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);

  const [regular, bold, mono, serif] = await Promise.all([
    pdfDoc.embedFont(fontBytes.regular, { subset: true }),
    pdfDoc.embedFont(fontBytes.bold, { subset: true }),
    pdfDoc.embedFont(fontBytes.mono, { subset: true }),
    pdfDoc.embedFont(fontBytes.serif || fontBytes.bold, { subset: true }),
  ]);
  const fonts = { regular, bold, mono, serif };

  pdfDoc.setTitle(sanitizePdfText(model.documentTitle || "CaseSaathi Draft Document"));
  pdfDoc.setSubject("CaseSaathi Draft Incident Statement");
  pdfDoc.setCreator("CaseSaathi Complaint Builder");
  pdfDoc.setProducer("CaseSaathi Local PDF Export");
  pdfDoc.setCreationDate(options.now instanceof Date ? options.now : new Date());

  const layout = createLayoutContext(pdfDoc, fonts);

  // 1. Top accent bar & formal heading block
  layout.page.drawRectangle({
    x: MARGIN_X,
    y: layout.y - 3,
    width: CONTENT_WIDTH,
    height: 3,
    color: COLORS.accent,
  });
  layout.y -= 16;

  layout.page.drawText(sanitizePdfText(model.kicker).toUpperCase(), {
    x: MARGIN_X,
    y: layout.y,
    size: 8,
    font: bold,
    color: COLORS.accent,
  });

  const statusText = sanitizePdfText(model.draftStatus || "Draft · not submitted").toUpperCase();
  const statusWidth = measureWidth(bold, statusText, 7.5);
  layout.page.drawRectangle({
    x: MARGIN_X + CONTENT_WIDTH - statusWidth - 12,
    y: layout.y - 3,
    width: statusWidth + 12,
    height: 14,
    color: COLORS.surfaceSoft,
    borderColor: COLORS.border,
    borderWidth: 0.5,
  });
  layout.page.drawText(statusText, {
    x: MARGIN_X + CONTENT_WIDTH - statusWidth - 6,
    y: layout.y + 0.5,
    size: 7.5,
    font: bold,
    color: COLORS.muted,
  });

  layout.y -= 18;
  const titleLines = wrapTextLines(serif, model.documentTitle, 17, CONTENT_WIDTH);
  layout.drawWrappedLines({
    lines: titleLines,
    font: serif,
    size: 17,
    lineHeight: 22,
    color: COLORS.ink,
  });
  layout.y -= 4;

  const subtitleText = `Case: ${model.caseTitle}${model.generatedAtLabel ? `  ·  Prepared: ${model.generatedAtLabel}` : ""}`;
  const subtitleLines = wrapTextLines(regular, subtitleText, 8.5, CONTENT_WIDTH);
  layout.drawWrappedLines({
    lines: subtitleLines,
    font: regular,
    size: 8.5,
    lineHeight: 12,
    color: COLORS.muted,
  });

  layout.y -= 6;

  // 2. Metadata grid (Prepared by, Prepared for, Case reference, Date range)
  layout.drawTable({
    columns: [
      { header: "PREPARED BY", width: CONTENT_WIDTH / 2 },
      { header: "PREPARED FOR", width: CONTENT_WIDTH / 2 },
    ],
    rows: [
      [
        [{ text: model.preparedBy, bold: true, color: COLORS.ink }],
        [{ text: model.preparedFor, bold: true, color: COLORS.ink }],
      ],
    ],
    headerFontSize: 7.5,
    bodyFontSize: 9,
  });
  layout.y += 8; // Join second metadata row seamlessly
  layout.drawTable({
    columns: [
      { header: "CASE REFERENCE", width: CONTENT_WIDTH / 2 },
      { header: "DATE RANGE PROVIDED", width: CONTENT_WIDTH / 2 },
    ],
    rows: [
      [
        [{ text: model.caseReference, mono: true, color: COLORS.ink }],
        [{ text: model.dateRange, bold: true, color: COLORS.ink }],
      ],
    ],
    headerFontSize: 7.5,
    bodyFontSize: 9,
  });

  // 3. Optional Additional Reporting Details (only when supplied)
  if (model.additionalReporting?.hasAny) {
    layout.drawSectionHeading("Additional reporting details", "", 64);
    for (const group of model.additionalReporting.groups) {
      layout.drawTable({
        columns: [
          { header: group.title.toUpperCase(), width: 175 },
          { header: "PROVIDED DETAIL", width: CONTENT_WIDTH - 175 },
        ],
        rows: group.fields.map((field) => [
          [{ text: field.label, bold: true, color: COLORS.inkSecondary }],
          [{ text: field.value, color: COLORS.ink }],
        ]),
        headerFontSize: 7.5,
        bodyFontSize: 8.5,
      });
    }
  }

  // 4. Section 1: Context
  layout.drawSectionHeading("1. Context");
  layout.drawWrappedLines({
    lines: wrapTextLines(regular, model.contextSummary, 9.5, CONTENT_WIDTH),
    font: regular,
    size: 9.5,
    lineHeight: 13.5,
    color: COLORS.inkSecondary,
  });
  if (model.caseDescription) {
    layout.y -= 4;
    layout.drawWrappedLines({
      lines: wrapTextLines(bold, "Case context notes:", 9, CONTENT_WIDTH),
      font: bold,
      size: 9,
      lineHeight: 13,
      color: COLORS.ink,
    });
    layout.drawWrappedLines({
      lines: wrapTextLines(regular, model.caseDescription, 9.5, CONTENT_WIDTH),
      font: regular,
      size: 9.5,
      lineHeight: 13.5,
      color: COLORS.inkSecondary,
    });
  }

  // 5. Section 2: Personal Statement
  layout.drawSectionHeading("2. Statement");
  layout.drawWrappedLines({
    lines: wrapTextLines(regular, model.userStatement, 9.5, CONTENT_WIDTH),
    font: regular,
    size: 9.5,
    lineHeight: 14,
    color: model.hasUserStatement ? COLORS.ink : COLORS.muted,
    paragraphGap: 6,
  });

  // 6. Section 3: Complete Timeline Summary
  layout.drawSectionHeading("3. Timeline summary");
  const timelineLead = `${model.timelineCount} timeline ${model.timelineCount === 1 ? "entry is" : "entries are"} currently associated with this case. Verify all reported dates and source details against the originals before relying on this count.`;
  layout.drawWrappedLines({
    lines: wrapTextLines(regular, timelineLead, 9, CONTENT_WIDTH),
    font: regular,
    size: 9,
    lineHeight: 13,
    color: COLORS.inkSecondary,
  });
  layout.y -= 5;

  if (model.timelineEntries?.length) {
    layout.drawTable({
      columns: [
        { header: "DATE / TIME", width: 118 },
        { header: "TIMELINE ENTRY", width: 280 },
        { header: "CERTAINTY", width: CONTENT_WIDTH - 398 },
      ],
      rows: model.timelineEntries.map((entry) => [
        [{ text: entry.dateText, color: COLORS.ink }],
        [
          { text: entry.label, bold: true, color: COLORS.ink },
          ...(entry.incidentTitle ? [{ text: `Incident: ${entry.incidentTitle}`, size: 8, color: COLORS.muted }] : []),
        ],
        [{ text: entry.certaintyLabel, color: COLORS.inkSecondary }],
      ]),
    });
  } else {
    layout.drawWrappedLines({
      lines: ["No timeline entries recorded."],
      font: regular,
      size: 9,
      lineHeight: 13,
      color: COLORS.muted,
    });
  }

  if (model.editableChronology) {
    layout.ensureSpace(44);
    layout.y -= 4;
    layout.drawWrappedLines({
      lines: ["Editable record chronology"],
      font: bold,
      size: 9,
      lineHeight: 13,
      color: COLORS.ink,
    });
    layout.drawWrappedLines({
      lines: wrapTextLines(regular, model.editableChronology, 8.5, CONTENT_WIDTH),
      font: regular,
      size: 8.5,
      lineHeight: 12,
      color: COLORS.inkSecondary,
      paragraphGap: 4,
    });
  }

  // 7. Section 4: Supporting Evidence Index
  layout.drawSectionHeading("4. Evidence index", "", model.evidenceIndex?.length ? 115 : 42);
  if (model.evidenceIndex?.length) {
    layout.drawTable({
      columns: [
        { header: "RECORD & IDENTIFIER", width: 185 },
        { header: "METADATA & STATUS", width: 140 },
        { header: "SHA-256 DIGEST", width: CONTENT_WIDTH - 325 },
      ],
      rows: model.evidenceIndex.map((item) => [
        [
          { text: `#${item.index} · ${item.originalFilename}`, bold: true, color: COLORS.ink },
          { text: `ID: ${item.evidenceId}`, mono: true, size: 7.2, color: COLORS.muted },
          ...(item.incidentTitle ? [{ text: `Incident: ${item.incidentTitle}`, size: 8, color: COLORS.inkSecondary }] : [{ text: "Incident: Unassociated", size: 8, color: COLORS.amberInk }]),
        ],
        [
          { text: `Type: ${item.fileType}`, size: 8 },
          { text: `Size: ${item.fileSize}`, size: 8 },
          ...(item.eventDate ? [{ text: `Event: ${item.eventDate}`, size: 8 }] : []),
          { text: `Imported: ${item.importedAt}`, size: 8 },
          { text: `Storage: ${item.storageStatus}`, size: 8 },
          { text: `Review: ${item.reviewStatus}`, size: 8 },
        ],
        [
          {
            text: item.sha256 || "Unavailable",
            mono: true,
            size: 7.5,
            lineHeight: 10.5,
            color: item.sha256 ? COLORS.ink : COLORS.muted,
          },
        ],
      ]),
    });
  } else {
    layout.drawWrappedLines({
      lines: ["No supporting records selected."],
      font: regular,
      size: 9,
      lineHeight: 13,
      color: COLORS.muted,
    });
    layout.y -= 4;
  }

  layout.drawCalloutBox({
    title: "Attachment & verification note",
    lines: [model.evidenceAttachmentNotice],
    fill: COLORS.surfaceSoft,
    border: COLORS.border,
    titleColor: COLORS.ink,
    textColor: COLORS.inkSecondary,
    fontSize: 8,
    lineHeight: 11.5,
  });

  // 8. Section 5: Items requiring review
  layout.drawSectionHeading("5. Items requiring review");
  if (model.reviewFlags?.length) {
    layout.drawCalloutBox({
      title: "Review warnings before sharing",
      lines: model.reviewFlags.map((flag) => `• ${flag}`),
      fill: COLORS.amberFill,
      border: COLORS.amberBorder,
      titleColor: COLORS.amberInk,
      textColor: COLORS.inkSecondary,
      fontSize: 8.5,
      lineHeight: 12,
    });
  }
  layout.drawWrappedLines({
    lines: model.standardReviewChecks.flatMap((check) => wrapTextLines(regular, `• ${check}`, 9, CONTENT_WIDTH)),
    font: regular,
    size: 9,
    lineHeight: 13,
    color: COLORS.inkSecondary,
  });

  // 9. User declaration / signature area & official disclaimer
  layout.ensureSpace(145);
  layout.drawSectionHeading("Declaration & official reporting notice");
  if (model.declaration.confirmed) {
    layout.drawWrappedLines({
      lines: wrapTextLines(regular, model.declaration.text, 9, CONTENT_WIDTH),
      font: regular,
      size: 9,
      lineHeight: 13,
      color: COLORS.inkSecondary,
    });
    layout.y -= 18;
  }

  const halfWidth = (CONTENT_WIDTH - 24) / 2;
  const sigTopY = layout.y;
  layout.page.drawLine({
    start: { x: MARGIN_X, y: sigTopY },
    end: { x: MARGIN_X + halfWidth, y: sigTopY },
    thickness: 0.7,
    color: COLORS.borderStrong,
  });
  layout.page.drawLine({
    start: { x: MARGIN_X + halfWidth + 24, y: sigTopY },
    end: { x: MARGIN_X + CONTENT_WIDTH, y: sigTopY },
    thickness: 0.7,
    color: COLORS.borderStrong,
  });
  layout.page.drawText("Signature of complainant / preparer", {
    x: MARGIN_X,
    y: sigTopY - 11,
    size: 8,
    font: regular,
    color: COLORS.muted,
  });
  layout.page.drawText(
    `Name: ${truncateTextToWidth(regular, model.declaration.signatoryName || "____________________________", 8, halfWidth)}`,
    {
      x: MARGIN_X + halfWidth + 24,
      y: sigTopY - 11,
      size: 8,
      font: regular,
      color: COLORS.inkSecondary,
    },
  );
  layout.y = sigTopY - 26;

  layout.page.drawText("Date: ________________________", {
    x: MARGIN_X,
    y: layout.y,
    size: 8,
    font: regular,
    color: COLORS.muted,
  });
  layout.page.drawText("Place: ________________________", {
    x: MARGIN_X + halfWidth + 24,
    y: layout.y,
    size: 8,
    font: regular,
    color: COLORS.muted,
  });
  layout.y -= 16;

  layout.drawCalloutBox({
    title: "Important notice",
    lines: [
      model.disclaimer,
      `National Cyber Crime Reporting Portal reference: ${model.officialReportingPortalUrl}`,
    ],
    fill: COLORS.surfaceSoft,
    border: COLORS.borderStrong,
    titleColor: COLORS.ink,
    textColor: COLORS.inkSecondary,
    fontSize: 8,
    lineHeight: 11.5,
  });

  // 10. Pass 2: Running headers (page 2+) and footers with page numbers (all pages)
  const totalPages = layout.pages.length;
  for (let i = 0; i < totalPages; i += 1) {
    const p = layout.pages[i];
    if (i > 0) {
      const headerY = A4_HEIGHT - 34;
      p.drawText("CaseSaathi · Draft incident statement", {
        x: MARGIN_X,
        y: headerY,
        size: 7.5,
        font: bold,
        color: COLORS.accent,
      });
      const rightHeader = truncateTextToWidth(
        regular,
        `${model.documentTitle} (Ref: ${model.caseReference})`,
        7.5,
        280,
      );
      const rightWidth = measureWidth(regular, rightHeader, 7.5);
      p.drawText(rightHeader, {
        x: MARGIN_X + CONTENT_WIDTH - rightWidth,
        y: headerY,
        size: 7.5,
        font: regular,
        color: COLORS.muted,
      });
      p.drawLine({
        start: { x: MARGIN_X, y: headerY - 8 },
        end: { x: MARGIN_X + CONTENT_WIDTH, y: headerY - 8 },
        thickness: 0.5,
        color: COLORS.border,
      });
    }

    const footerLineY = 42;
    p.drawLine({
      start: { x: MARGIN_X, y: footerLineY },
      end: { x: MARGIN_X + CONTENT_WIDTH, y: footerLineY },
      thickness: 0.5,
      color: COLORS.border,
    });
    p.drawText("User-prepared statement · Not an FIR or official record · Attach original evidence separately", {
      x: MARGIN_X,
      y: 29,
      size: 7.2,
      font: regular,
      color: COLORS.muted,
    });
    const pageLabel = `Page ${i + 1} of ${totalPages}`;
    const pageLabelWidth = measureWidth(bold, pageLabel, 7.5);
    p.drawText(pageLabel, {
      x: MARGIN_X + CONTENT_WIDTH - pageLabelWidth,
      y: 29,
      size: 7.5,
      font: bold,
      color: COLORS.inkSecondary,
    });
  }

  const bytes = await pdfDoc.save();
  return {
    bytes,
    filename: buildComplaintFilename("pdf", options.now),
    pageCount: totalPages,
  };
}
