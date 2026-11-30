import { parseQuiz } from "./InteractiveQuiz.js";

type Escape = (value: string) => string;

function inline(value: string, escape: Escape): string {
  let result = "";
  let previous = 0;
  const tokens = /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|\[[^\]\n]+\]\([^)\n]+\))/g;
  for (const match of value.matchAll(tokens)) {
    const token = match[0];
    const index = match.index!;
    result += escape(value.slice(previous, index));
    if (token.startsWith("`")) result += `<button type="button" class="inline-copy" data-action="copy-inline" title="Copiar fragmento"><code>${escape(token.slice(1, -1))}</code></button>`;
    else if (token.startsWith("[")) {
      const split = token.indexOf("](");
      const label = escape(token.slice(1, split));
      const target = token.slice(split + 2, -1).replace(/^<|>$/g, "");
      const supported = /\.(pdf|docx|sql|md|txt|csv|tsv|json|xml|ya?ml|log|rs|ts|js|css|html|py)$/i.test(target.replace(/#page=[1-9][0-9]{0,5}$/i, ""));
      const local = !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target) || target.startsWith("nexo-file:");
      result += supported && local
        ? `<button type="button" class="message-file-link" data-action="open-project-file" data-path="${escape(target)}" title="Abrir en el panel de archivos">${label}</button>`
        : `<span class="markdown-reference" title="${escape(target)}">${label}</span>`;
    }
    else if (token.startsWith("**") || token.startsWith("__"))
      result += `<strong>${inline(token.slice(2, -2), escape)}</strong>`;
    else result += `<em>${inline(token.slice(1, -1), escape)}</em>`;
    previous = index + token.length;
  }
  return result + escape(value.slice(previous));
}

export function renderMessageMarkup(value: string, escape: Escape, quizKey?: string): string {
  const lines = value.replace(/\r\n?/g, "\n").split("\n");
  const blocks: string[] = [];
  let paragraph: string[] = [];
  let quizIndex = 0;
  const flush = () => {
    if (paragraph.length) blocks.push(`<p>${inline(paragraph.join("\n"), escape)}</p>`);
    paragraph = [];
  };
  const quizSlot = (raw: string) => {
    if (!quizKey) return '<p class="quiz-card" role="status">Preparando test…</p>';
    return '<div data-quiz-key="' + escape(quizKey + ":" + quizIndex++) + '" data-quiz-content="' + escape(raw) + '"></div>';
  };
  const plain = value.trim();
  if (plain.startsWith("{") && parseQuiz(plain)) return quizSlot(plain);
  const listItem = /^( *)([-+*]|\d+[.)]) +(.+)$/;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const fence = /^\s{0,3}(`{3,}|~{3,})\s*([\w+-]{0,24})\s*$/.exec(line);
    const title = /^\s{0,3}(#{1,6})\s+(.+)$/.exec(line);
    const item = listItem.exec(line);
    if (fence) {
      flush();
      const code: string[] = [];
      const closed = new RegExp(`^\\s{0,3}${fence[1][0]}{${fence[1].length},}\\s*$`);
      while (index + 1 < lines.length && !closed.test(lines[index + 1]))
        code.push(lines[++index]);
      const complete = index + 1 < lines.length;
      if (complete) index++;
      const language = fence[2].toLowerCase();
      const raw = code.join("\n");
      if (language === "nexo-quiz" || (complete && (!language || language === "json") && parseQuiz(raw))) {
        if (complete && raw.length <= 120_000) blocks.push(quizSlot(raw));
        else blocks.push('<p class="quiz-card" role="status">' + (quizKey ? "El test quedó incompleto. Puedes pedir que se genere de nuevo." : "Preparando test…") + '</p>');
        continue;
      }
      const executable = complete && /^(sh|bash|zsh|shell)$/i.test(fence[2]) && code.join("").trim();
      const actions = complete ? `<span class="code-actions"><button type="button" data-action="copy-code">Copiar</button>${executable ? '<button type="button" data-action="run-code">Ejecutar en inexo</button>' : ""}</span>` : "";
      blocks.push(`<figure class="code-block"><figcaption>${escape(fence[2] || "Código")}${actions}</figcaption><pre tabindex="0"><code>${escape(code.join("\n"))}</code></pre></figure>`);
    } else if (title) {
      flush();
      const level = Math.min(title[1].length + 2, 6);
      blocks.push(`<h${level}>${inline(title[2], escape)}</h${level}>`);
    } else if (item) {
      flush();
      const tag = /^\d/.test(item[2]) ? "ol" : "ul";
      const entries = [`<li>${inline(item[3], escape)}</li>`];
      while (index + 1 < lines.length) {
        const next = listItem.exec(lines[index + 1]);
        if (!next || /^\d/.test(next[2]) !== (tag === "ol")) break;
        entries.push(`<li>${inline(next[3], escape)}</li>`);
        index++;
      }
      const start = tag === "ol" ? ` start="${Number.parseInt(item[2], 10)}"` : "";
      blocks.push(`<${tag}${start}>${entries.join("")}</${tag}>`);
    } else if (/^> ?/.test(line)) {
      flush();
      const quote = [line.replace(/^> ?/, "")];
      while (index + 1 < lines.length && /^> ?/.test(lines[index + 1]))
        quote.push(lines[++index].replace(/^> ?/, ""));
      blocks.push(`<blockquote>${inline(quote.join("\n"), escape)}</blockquote>`);
    } else if (line.trim()) paragraph.push(line);
    else flush();
  }
  flush();
  return blocks.join("");
}
