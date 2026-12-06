import { CONNECTORS } from "@/lib/connectors";
import { chooseRelease, formatBytes, pickDownloads, RELEASES_PAGE, type GithubRelease } from "@/lib/releases";

export const revalidate = 300;

const REPO = "https://github.com/polydash-labs/Polydash";

async function loadRelease(): Promise<{ release: GithubRelease | null; error: string | null }> {
  try {
    const response = await fetch("https://api.github.com/repos/polydash-labs/Polydash/releases?per_page=40", {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "polyagent-web",
      },
      next: { revalidate: 300 },
    });
    if (!response.ok) return { release: null, error: `GitHub returned ${response.status}.` };
    const body = (await response.json()) as GithubRelease[];
    return { release: chooseRelease(body), error: null };
  } catch (error) {
    return { release: null, error: error instanceof Error ? error.message : "Could not reach GitHub." };
  }
}

export default async function HomePage() {
  const { release, error } = await loadRelease();
  const downloads = release ? pickDownloads(release.assets) : null;
  return (
    <main>
      <section className="hero">
        <img className="wordmark" src="/wordmark.webp" alt="Polyagent" width={960} height={900} />
        <p className="tagline">Live on Arbitrum and Robinhood Chain</p>
        <h1>An agent that asks before it spends.</h1>
        <p className="lede">
          Polyagent is a desktop app for one person. It chats with a model, calls tools, keeps notes on your machine, runs routines while it is open, and can read an on-chain agent wallet.
        </p>
      </section>
      <div className="downloads" id="download">
        <Download os="macOS" asset={downloads?.mac ?? null} />
        <Download os="Windows" asset={downloads?.windows ?? null} />
        <Download os="Linux" asset={downloads?.linux ?? null} />
      </div>
      <p className="note">
        {release ? (
          <>
            Installers from <a href={release.html_url}>{release.tag_name}</a>. Buttons follow the newest GitHub release whose tag starts with <span className="mono">polyagent-v</span>.
          </>
        ) : (
          <>
            No Polyagent release is published yet. {error ? `${error} ` : ""}
            Builds will appear on <a href={RELEASES_PAGE}>GitHub Releases</a> when a <span className="mono">polyagent-v</span> tag is pushed.
          </>
        )}
      </p>
      <p className="note">
        These macOS and Windows installers are not notarized or SmartScreen-signed. On a Mac, open System Settings, Privacy &amp; Security, then Open Anyway. On Windows, choose More info, then Run anyway.
      </p>

      <section id="features">
        <h2>What it does</h2>
        <div className="grid">
          <article className="card">
            <h3>Chat</h3>
            <p>Streaming replies, conversation history, and markdown with code blocks. The default model is xAI Grok over an OpenAI-compatible API. OpenAI, OpenRouter, and any other compatible base URL plug in the same way.</p>
          </article>
          <article className="card">
            <h3>Polypad tools</h3>
            <p>
              Connects to the Polypad MCP server at <span className="mono">https://polypad.family/api/mcp</span> through the polypad-agent SDK. The tool list is whatever that server returns. You can add other MCP servers over HTTP or stdio.
            </p>
          </article>
          <article className="card">
            <h3>A computer of its own</h3>
            <p>An E2B desktop sandbox behind one interface: shell, files, browser actions, and a live view. Without an E2B key the panel explains how to set one up. Nothing is started until you approve it.</p>
          </article>
          <article className="card">
            <h3>Memory and routines</h3>
            <p>Notes sit in a local SQLite file you can read and edit. Cron prompts run while the app is open or in the tray, and they raise a notification when they finish.</p>
          </article>
          <article className="card">
            <h3>Approvals and a cost meter</h3>
            <p>Sending, posting, spending, and signing stop for a dialog. The header shows tokens for the turn and, if you type provider rates in Settings, an estimate. The app does not invent a price.</p>
          </article>
          <article className="card">
            <h3>Agent wallet, read first</h3>
            <p>
              Reads an ERC-4337 wallet from the Polypad factory on Arbitrum One. Launches and staking stay on Robinhood Chain. Writes are off because <a href={`${REPO}/pull/66`}>PR #66</a> (a session-key cap fix) is not deployed.
            </p>
          </article>
        </div>
      </section>

      <section id="connectors">
        <h2>Connectors</h2>
        <p className="lede">Connect opens the browser. You approve, and the desktop app comes back signed in. Tokens stay in the OS keychain.</p>
        <div className="grid">
          {CONNECTORS.map((item) => (
            <article className="card" key={item.name}>
              <h3>{item.name}</h3>
              <p>{item.detail}</p>
            </article>
          ))}
        </div>
        <p><a href="/connectors">How connecting works</a></p>
      </section>

      <section>
        <h2>Before you install</h2>
        <div className="split">
          <article className="card prose">
            <h3>Privacy</h3>
            <p>Keys stay in the operating system keychain. Memory stays in a file on this computer. Chat text goes to the model provider you choose. Tool calls go to the MCP servers you enable. There is no analytics call home.</p>
            <p><a href="/privacy">Read the privacy notes</a></p>
          </article>
          <article className="card prose">
            <h3>Approvals</h3>
            <p>A read can run. A buy, a post, a signature, or a command that can leave the machine waits. Deny is the focused button. Wallet writes stay compiled off until you opt in on a build of your own.</p>
            <p><a href="/approvals">Read how approval works</a></p>
          </article>
        </div>
      </section>
    </main>
  );
}

function Download({ os, asset }: { os: string; asset: { name: string; browser_download_url: string; size: number } | null }) {
  if (!asset) {
    return (
      <a className="download" href={RELEASES_PAGE}>
        <strong>{os}</strong>
        <span>No installer in the latest Polyagent release. See GitHub Releases.</span>
      </a>
    );
  }
  return (
    <a className="download" href={asset.browser_download_url}>
      <strong>Download for {os}</strong>
      <span>
        {asset.name}
        {formatBytes(asset.size) ? ` · ${formatBytes(asset.size)}` : ""}
      </span>
    </a>
  );
}
