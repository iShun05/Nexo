import { escapeHtml } from "./Activity.js";
import { renderMessageMarkup } from "./MessageMarkup.js";

export type SelectionEdit = {
  path: string;
  start: number;
  end: number;
  line: number;
  original: string;
  anchorBefore: string;
  anchorAfter: string;
};

export function proposedReplacement(text: string): string | undefined {
  const fenced = /^[ \t]*\x60{3,}(?:nexo-edit|json)[ \t]*\r?\n([\s\S]*?)^[ \t]*\x60{3,}[ \t]*\r?$/gim;
  const wrapped = /^[ \t]*\x60{3,}markdown[ \t]*\r?\n[ \t]*nexo-edit[ \t]*\r?\n([\s\S]*?)^[ \t]*\x60{3,}[ \t]*\r?$/gim;
  const blocks = [...text.matchAll(fenced), ...text.matchAll(wrapped)];
  if (blocks.length !== 1 || blocks[0][1].length > 100_000) return;
  try {
    const { replacement } = JSON.parse(blocks[0][1]);
    if (typeof replacement === "string" && !replacement.includes("\0")) return replacement;
  } catch {}
}

export function parseCsv(text: string, separator: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let closed = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (char === '"') { quoted = false; closed = true; }
      else cell += char;
    } else if (char === separator || char === "\r" || char === "\n") {
      row.push(cell);
      cell = "";
      closed = false;
      if (char !== separator) {
        if (char === "\r" && text[i + 1] === "\n") i++;
        rows.push(row);
        row = [];
      }
    } else if (char === '"' && !cell && !closed) {
      quoted = true;
    } else {
      if (closed || char === '"') throw new Error("Comillas sin escapar en la tabla.");
      cell += char;
    }
  }
  if (quoted) throw new Error("Hay una celda entre comillas sin cerrar.");
  if (row.length || cell || closed || !rows.length) rows.push([...row, cell]);
  return rows;
}

function serializeCsv(rows: string[][], separator: string, newline: string, trailing: boolean) {
  return rows.map(row => row.map(cell => cell.includes(separator) || /["\r\n]/.test(cell)
    ? '"' + cell.replace(/"/g, '""') + '"' : cell).join(separator)).join(newline) + (trailing ? newline : "");
}

export function formatJson(text: string) {
  JSON.parse(text);
  const tokens = text.match(/"(?:\\.|[^"\\])*"|[{}\[\],:]|[^\s{}\[\],:]+/g) || [];
  let depth = 0;
  const indent = () => "\n" + "  ".repeat(depth);
  let output = "";
  let prior = "";
  for (const token of tokens) {
    if (token === "}" || token === "]") {
      depth--;
      if (prior !== "{" && prior !== "[") output += indent();
    } else if ((prior === "{" || prior === "[" || prior === ",") && token !== ",") {
      output += indent();
    }
    output += token === ":" ? ": " : token;
    if (token === "{" || token === "[") depth++;
    prior = token;
  }
  return output + (text.endsWith("\n") ? "\n" : "");
}

export function renderEditorPreview(path: string, text: string, container: HTMLElement, apply: (text: string) => void) {
  container.replaceChildren();
  if (/\.md$/i.test(path)) {
    container.classList.add("message-markdown");
    container.innerHTML = renderMessageMarkup(text, escapeHtml);
    for (const action of container.querySelectorAll("button")) action.disabled = true;
    return;
  }
  const separator = /\.tsv$/i.test(path) ? "\t" : ",";
  const rows = parseCsv(text, separator);
  if (rows.length > 150 || rows.some(row => row.length > 30)) {
    throw new Error("La tabla visual admite hasta 150 filas y 30 columnas. Puedes editar tablas mayores como texto.");
  }
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const trailing = /[\r\n]$/.test(text);
  const table = document.createElement("table");
  const body = table.createTBody();
  rows.forEach((row, rowIndex) => {
    const line = body.insertRow();
    row.forEach((value, column) => {
      const cell = line.insertCell();
      const input = document.createElement("textarea");
      input.rows = 1;
      input.value = value;
      input.setAttribute("aria-label", "Fila " + (rowIndex + 1) + ", columna " + (column + 1));
      input.oninput = () => {
        row[column] = input.value;
        apply(serializeCsv(rows, separator, newline, trailing));
      };
      cell.append(input);
    });
  });
  container.append(table);
}

export function showTextComparison(original: string, updated: string, firstLabel: string, secondLabel: string) {
  const row = document.createElement("div");
  row.className = "editor-comparison";
  for (const [label, text] of [[firstLabel, original], [secondLabel, updated]]) {
    const figure = document.createElement("figure");
    const caption = document.createElement("figcaption");
    caption.textContent = label;
    const pre = document.createElement("pre");
    pre.textContent = text;
    figure.append(caption, pre);
    row.append(figure);
  }
  return row;
}

export type CodeFold = { start: number; end: number };

export function codeFolds(text: string, path: string): CodeFold[] {
  const lines = text.split("\n");
  const folds: CodeFold[] = [];
  if (/\.md$/i.test(path)) {
    const headings: { line: number; level: number }[] = [];
    let fence: { line: number; marker: string } | undefined;
    for (let index = 0; index < lines.length; index++) {
      const marker = /^\s{0,3}([\x60]{3,}|~{3,})/.exec(lines[index])?.[1];
      if (fence) {
        if (marker?.[0] === fence.marker[0] && marker.length >= fence.marker.length && lines[index].trim() === marker) {
          folds.push({ start: fence.line, end: index });
          fence = undefined;
        }
        continue;
      }
      if (marker) {
        fence = { line: index, marker };
        continue;
      }
      const heading = /^\s{0,3}(#{1,6})\s+/.exec(lines[index]);
      if (!heading) continue;
      const level = heading[1].length;
      while (headings.length && headings.at(-1)!.level >= level) {
        const { line } = headings.pop()!;
        if (index - 1 > line) folds.push({ start: line, end: index - 1 });
      }
      headings.push({ line: index, level });
    }
    for (const { line } of headings) {
      if (lines.length - 1 > line) folds.push({ start: line, end: lines.length - 1 });
    }
  } else if (/\.(rs|tsx?|jsx?|mjs|cjs|py|sh|rb|ya?ml|toml|json|html|xml|css|scss|swift|java|go|c|cpp|h|sql)$/i.test(path)) {
    const blocks: { line: number; indent: number }[] = [];
    let previous: { line: number; indent: number } | undefined;
    for (let index = 0; index < lines.length; index++) {
      if (!lines[index].trim()) continue;
      const leading = /^[\t ]*/.exec(lines[index])![0];
      let indent = 0;
      for (const character of leading) indent += character === "\t" ? 4 - indent % 4 : 1;
      while (blocks.length && blocks.at(-1)!.indent >= indent) {
        const { line } = blocks.pop()!;
        if (previous && previous.line > line) folds.push({ start: line, end: previous.line });
      }
      if (previous && indent > previous.indent) blocks.push(previous);
      previous = { line: index, indent };
    }
    for (const { line } of blocks) {
      if (previous && previous.line > line) folds.push({ start: line, end: previous.line });
    }
  }
  return folds.sort((a, b) => a.start - b.start);
}
