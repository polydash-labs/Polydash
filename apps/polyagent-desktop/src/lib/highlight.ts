/**
 * Tiny dependency-free syntax highlighter for fenced code blocks.
 * Tokenizes with one pass over comments, strings, numbers, keywords,
 * and function names. It is a readability aid, not a parser — unknown
 * languages fall back to the same generic keyword set.
 */

export type TokenKind = "plain" | "keyword" | "string" | "comment" | "number" | "function";

export interface HighlightToken {
  text: string;
  kind: TokenKind;
}

const KEYWORDS = new Set([
  "const", "let", "var", "function", "return", "if", "else", "for", "while",
  "do", "switch", "case", "break", "continue", "class", "extends", "new",
  "import", "from", "export", "default", "async", "await", "try", "catch",
  "finally", "throw", "typeof", "instanceof", "in", "of", "void", "delete",
  "this", "super", "static", "get", "set", "true", "false", "null", "undefined",
  "def", "fn", "struct", "impl", "pub", "mut", "match", "enum", "trait",
  "where", "use", "mod", "crate", "self", "Self", "type", "interface",
  "package", "func", "go", "chan", "defer", "range", "map", "select",
  "elif", "except", "finally", "lambda", "pass", "raise", "with", "as",
  "and", "or", "not", "is", "None", "print",
]);

const PATTERN = new RegExp(
  [
    "(?<comment>//[^\\n]*|/\\*[\\s\\S]*?\\*/|#[^\\n]*)",
    "(?<string>\"(?:\\\\.|[^\"\\\\\\n])*\"|'(?:\\\\.|[^'\\\\\\n])*'|`(?:\\\\.|[^`\\\\])*`)",
    "(?<number>\\b\\d[\\d_]*(?:\\.\\d+)?\\b)",
    "(?<word>[A-Za-z_$][\\w$]*)",
  ].join("|"),
  "g",
);

export function highlightCode(code: string): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  let last = 0;
  for (const match of code.matchAll(PATTERN)) {
    const index = match.index ?? 0;
    if (index > last) tokens.push({ text: code.slice(last, index), kind: "plain" });
    const text = match[0];
    const groups = match.groups ?? {};
    if (groups.comment != null) tokens.push({ text, kind: "comment" });
    else if (groups.string != null) tokens.push({ text, kind: "string" });
    else if (groups.number != null) tokens.push({ text, kind: "number" });
    else if (groups.word != null) {
      const after = code.slice(index + text.length);
      const isCall = /^\s*\(/.test(after);
      tokens.push({
        text,
        kind: KEYWORDS.has(text) ? "keyword" : isCall ? "function" : "plain",
      });
    } else {
      tokens.push({ text, kind: "plain" });
    }
    last = index + text.length;
  }
  if (last < code.length) tokens.push({ text: code.slice(last), kind: "plain" });
  return tokens.filter((token) => token.text.length > 0);
}
