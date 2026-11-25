import { escapeHtml } from "./Activity.js";

export function highlightSource(text: string, language: "sql" | "md") {
  if (language === "md") {
    return text.split("\n").map(line => {
      const escaped = escapeHtml(line);
      return /^\s{0,3}(?:#{1,6}\s|>|~~[~]|[\x60]{3})/.test(line)
        ? '<span class="source-accent">' + escaped + '</span>' : escaped;
    }).join("\n");
  }
  const tokens = /(--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|\\.|[^'\\])*'|"(?:\"\"|\\.|[^"\\])*"|\b(?:SELECT|FROM|WHERE|JOIN|LEFT|RIGHT|INNER|OUTER|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|ALTER|DROP|TABLE|PRIMARY|KEY|REFERENCES|AND|OR|NOT|NULL|AS|IS|GRANT|REVOKE|ORDER|BY|GROUP|HAVING|LIMIT|DISTINCT|WITH|UNION)\b)/gi;
  let index = 0;
  let html = "";
  for (const match of text.matchAll(tokens)) {
    const value = match[0];
    const kind = value.startsWith("--") || value.startsWith("/*") ? "comment" :
      value.startsWith("'") || value.startsWith('"') ? "string" : "accent";
    html += escapeHtml(text.slice(index, match.index)) + '<span class="source-' + kind + '">' + escapeHtml(value) + '</span>';
    index = match.index! + value.length;
  }
  return html + escapeHtml(text.slice(index));
}

export function documentProblem(text: string, path: string): { line: number; message: string } | undefined {
  if (/\.json$/i.test(path)) {
    try { JSON.parse(text); }
    catch (error) {
      const message = String(error);
      const line = /\bline (\d+)/i.exec(message)?.[1];
      const position = /\bposition (\d+)/i.exec(message)?.[1];
      if (line || position) return {
        line: line ? Number(line) : text.slice(0, Number(position)).split("\n").length,
        message: "El JSON no tiene una sintaxis válida.",
      };
      return { line: 1, message: "El JSON no tiene una sintaxis válida. No se pudo localizar la línea exacta." };
    }
  }
  if (/\.md$/i.test(path)) {
    let fence: { line: number; marker: string } | undefined;
    const lines = text.split("\n");
    for (const [index, line] of lines.entries()) {
      const marker = /^\s{0,3}([\x60]{3,}|~{3,})/.exec(line)?.[1];
      if (!marker) continue;
      if (!fence) fence = { line: index + 1, marker };
      else if (marker[0] === fence.marker[0] && marker.length >= fence.marker.length && line.trim() === marker) fence = undefined;
    }
    if (fence) return { line: fence.line, message: "Bloque de código Markdown sin cerrar." };
  }
}
