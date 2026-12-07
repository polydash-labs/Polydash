/**
 * Minimal Markdown renderer for hosted chat replies.
 *
 * Adapted from the desktop app's Markdown component
 * (apps/polyagent-desktop/src/components/Markdown.tsx), which renders the
 * same shapes with react-markdown + remark-gfm. The web app has no
 * Markdown dependency, so this is a small dependency-free version with
 * the same behaviour the chat needs: headings, bold, italic, inline
 * code, fenced code blocks, links (new tab), lists, blockquotes, and
 * paragraphs. Raw HTML in the text is escaped, never rendered.
 */

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function safeHref(href: string): string | null {
  const value = href.trim();
  if (/^(https?:\/\/|\/|mailto:)/i.test(value)) return escapeHtml(value).replace(/'/g, "&#39;");
  return null;
}

/** Inline formatting on already-escaped text: code, bold, italic, links. */
function renderInline(escaped: string): string {
  // Inline code first, so formatting inside backticks stays literal.
  const codeSpans: string[] = [];
  let text = escaped.replace(/`([^`\n]+)`/g, (_match, code: string) => {
    codeSpans.push(`<code>${code}</code>`);
    return `\u0000${codeSpans.length - 1}\u0000`;
  });
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_match, label: string, href: string) => {
    const safe = safeHref(href);
    return safe ? `<a href="${safe}" target="_blank" rel="noreferrer">${label}</a>` : label;
  });
  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  text = text.replace(/\u0000(\d+)\u0000/g, (_match, index: string) => codeSpans[Number(index)] ?? "");
  return text;
}

interface Block {
  key: number;
  html: string;
}

function renderBlocks(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let key = 0;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    // Fenced code block.
    if (line.trimStart().startsWith("```")) {
      const lang = line.trim().slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trimStart().startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1; // closing fence
      blocks.push({
        key: key++,
        html: `<pre class="codeblock"><code${lang ? ` class="language-${escapeHtml(lang)}"` : ""}>${escapeHtml(codeLines.join("\n"))}</code></pre>`,
      });
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ key: key++, html: `<h${heading[1].length}>${renderInline(escapeHtml(heading[2]))}</h${heading[1].length}>` });
      i += 1;
      continue;
    }
    // Unordered list run.
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ""));
        i += 1;
      }
      blocks.push({ key: key++, html: `<ul>${items.map((item) => `<li>${renderInline(escapeHtml(item))}</li>`).join("")}</ul>` });
      continue;
    }
    // Ordered list run.
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+[.)]\s+/, ""));
        i += 1;
      }
      blocks.push({ key: key++, html: `<ol>${items.map((item) => `<li>${renderInline(escapeHtml(item))}</li>`).join("")}</ol>` });
      continue;
    }
    // Blockquote run.
    if (/^\s*>\s?/.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoted.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      blocks.push({ key: key++, html: `<blockquote>${renderInline(escapeHtml(quoted.join(" ")))}</blockquote>` });
      continue;
    }
    if (line.trim() === "") {
      i += 1;
      continue;
    }
    // Paragraph: consecutive non-blank, non-special lines.
    const para: string[] = [line];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !lines[i].trimStart().startsWith("```") &&
      !/^(#{1,6})\s+/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+[.)]\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i])
    ) {
      para.push(lines[i]);
      i += 1;
    }
    blocks.push({ key: key++, html: `<p>${renderInline(escapeHtml(para.join(" ")))}</p>` });
  }
  return blocks;
}

export function Markdown({ text }: { text: string }) {
  const blocks = renderBlocks(text);
  return (
    <div className="md-body">
      {blocks.map((block) => (
        <div key={block.key} dangerouslySetInnerHTML={{ __html: block.html }} />
      ))}
    </div>
  );
}
