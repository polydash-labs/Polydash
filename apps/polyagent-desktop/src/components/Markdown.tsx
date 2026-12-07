import { useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { highlightCode } from "../lib/highlight";

function CodeBlock({ language, value }: { language: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const tokens = useMemo(() => highlightCode(value), [value]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      return;
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  }
  return (
    <div className="codeblock-wrap">
      <div className="codeblock-head">
        <span>{language || "code"}</span>
        <button className="ghost small" type="button" onClick={() => void copy()}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="codeblock">
        <code>
          {tokens.map((token, index) => (
            <span key={index} className={token.kind === "plain" ? undefined : `tok-${token.kind}`}>{token.text}</span>
          ))}
        </code>
      </pre>
    </div>
  );
}

export function Markdown({ text }: { text: string }) {
  return (
    <div className="body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a({ href, children }) {
            return (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            );
          },
          code({ className, children }) {
            const value = String(children).replace(/\n$/, "");
            if (!className) return <code>{value}</code>;
            const language = className.replace(/^language-/, "");
            return <CodeBlock language={language} value={value} />;
          },
          pre({ children }) {
            return <>{children}</>;
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
