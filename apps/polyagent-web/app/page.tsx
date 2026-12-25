import { Suspense } from "react";
import { CONNECTORS, connectorStatusLabel } from "@/lib/connectors";
import { chooseRelease, formatBytes, pickDownloads, releaseVersion, RELEASES_PAGE, type GithubRelease } from "@/lib/releases";

export const revalidate = 300;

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

const FEATURES = [
  { href: "/chat", title: "Chat", body: "Ask questions and get answers, with your conversation history kept on your machine." },
  { href: "/connectors", title: "Polypad tools", body: "It can use Polypad tools, and you can add other tool servers too." },
  { href: "/approvals", title: "A computer of its own", body: "It can run commands and browse the web on its own computer — but only after you approve it." },
  { href: "/routines", title: "Memory and routines", body: "Notes stay in a file on your computer, and routines can run on a schedule while the app is open — or on the server, even when the app is closed." },
  { href: "/pricing", title: "Approvals and a cost meter", body: "Anything that spends, sends, or posts waits for your OK, and you can see what each reply costs." },
  { href: "/credits/pay", title: "Agent wallet, read first", body: "It can read your agent wallet. Sending money from it is turned off for now." },
];

export default function HomePage() {
  return (
    <main>
      <section className="hero">
        <div className="hero-grid">
        <div className="hero-copy">
        <img
          className="wordmark"
          src="/wordmark-640.webp"
          srcSet="/wordmark-320.webp 320w, /wordmark-640.webp 640w, /wordmark.webp 960w"
          sizes="320px"
          alt="Poly"
          width={960}
          height={906}
          fetchPriority="high"
        />
        <p className="tagline">Live on Arbitrum and Robinhood Chain</p>
        <h1>Poly — your broker, with its own computer and workstation.</h1>
        <p className="lede">
          Chat like normal. When money needs to move, Poly shows a simple card — who it&apos;s for, what it costs, one tap to approve. It never holds your money.
        </p>
        <p className="hero-cta">
          <a className="btn btn-primary" href="/chat">Sign in / try hosted chat</a>
          <a className="btn" href="#download">Download the app</a>
        </p>
        <p className="note">An agent that asks before it spends. New accounts get $5 of free credits — <a href="/pricing">see credit packs from $10</a>.</p>
        <ul className="hero-trust">
          <li>Never holds your money</li>
          <li>Every fee shown before you sign</li>
          <li>One tap to approve, one tap to cancel</li>
        </ul>
        </div>
        <section className="broker-card hero-card" data-state="pending_approval" aria-label="Example transaction card">
          <header className="broker-card-head">
            <span className="broker-card-avatar" aria-hidden="true">P</span>
            <span className="broker-card-type">Pay</span>
            <span className="broker-card-status">Example card</span>
          </header>
          <p className="broker-card-hero">Pay Pilot Agent $25.00</p>
          <p className="broker-card-counterparty">
            Pilot Agent
            <span className="broker-badge">✓ Verified</span>
            <span className="broker-badge">Score 349 · New</span>
          </p>
          <dl className="broker-card-rows">
            <div><dt>Note</dt><dd>“the logo job”</dd></div>
            <div><dt>Network fee</dt><dd>Shown when you sign</dd></div>
            <div className="broker-row-fee"><dt>Poly fee</dt><dd>$0.00</dd></div>
            <div className="broker-row-total"><dt>You pay in total</dt><dd>$25.00</dd></div>
          </dl>
          <p className="broker-card-trust broker-trust-pass">✅ Verified agent on Polypad. Safety check passed.</p>
          <div className="broker-card-actions" aria-hidden="true">
            <span className="broker-approve" style={{ display: "grid", placeItems: "center" }}>Approve payment</span>
          </div>
          <footer className="broker-card-foot">You sign in your wallet. Poly never holds your money.</footer>
        </section>
        </div>
      </section>
      <nav className="home-tiles" aria-label="Quick links">
        {[
          { href: "/chat", label: "Chat", icon: "💬" },
          { href: "/connectors", label: "Connectors", icon: "🧩" },
          { href: "/credits", label: "Credits", icon: "🪙" },
          { href: "/routines", label: "Routines", icon: "⏰" },
          { href: "/approvals", label: "Approvals", icon: "✅" },
          { href: "/pricing", label: "Pricing", icon: "🏷️" },
          { href: "/credits/usage", label: "Usage", icon: "📊" },
          { href: "#download", label: "Download", icon: "⬇️" },
        ].map((tile) => (
          <a key={tile.label} className="home-tile" href={tile.href}>
            <span className="home-tile-icon" aria-hidden="true">{tile.icon}</span>
            <span>{tile.label}</span>
          </a>
        ))}
      </nav>
      <section id="screenshots" aria-label="See it in action">
        <h2>See it in action</h2>
        <div className="shots">
          <a className="shot" href="/chat">
            <span className="shot-visual">
              <span className="msg msg-user">
                <span className="msg-role">You</span>
                <span className="msg-text">What did my last reply cost?</span>
              </span>
              <span className="msg">
                <span className="msg-role">Poly · GPT-6.2 Sol</span>
                <span className="msg-text">0.4¢ — a short reply. You have 500 credits ($5.00) on your balance.</span>
                <span className="msg-cost">0.4¢ · GPT-6.2 Sol</span>
              </span>
            </span>
            <span className="shot-title">Chat</span>
            <span className="shot-cap">Ask a question, get an answer, keep the thread.</span>
            <span className="shot-link">Try hosted chat →</span>
          </a>
          <a className="shot" href="/approvals">
            <span className="shot-visual">
              <span className="mock-approval-title">Send 25 USDG</span>
              <span className="mock-approval-sub">Agent wallet · $100/day limit</span>
              <span className="mock-approval-btns">
                <span className="mock-btn mock-btn-deny">Deny</span>
                <span className="mock-btn">Approve</span>
              </span>
            </span>
            <span className="shot-title">Approvals</span>
            <span className="shot-cap">Spending, sending, or posting waits for your OK.</span>
            <span className="shot-link">How approvals work →</span>
          </a>
          <a className="shot" href="/pricing">
            <span className="shot-visual">
              <span className="balance-line">Balance: <strong>500 credits ($5.00)</strong></span>
              <span className="mock-row"><span>Last reply</span><span>0.4¢ · GPT-6.2 Sol</span></span>
              <span className="mock-row"><span>Free trial</span><span>$5 on sign-up</span></span>
            </span>
            <span className="shot-title">Cost meter</span>
            <span className="shot-cap">See what each reply costs before it adds up.</span>
            <span className="shot-link">See pricing →</span>
          </a>
        </div>
      </section>
      <Suspense
        fallback={
          <>
            <div className="downloads" id="download">
              <a className="download" href={RELEASES_PAGE}>
                <strong>macOS</strong>
                <span>Checking for the latest release…</span>
              </a>
              <a className="download" href={RELEASES_PAGE}>
                <strong>Windows</strong>
                <span>Checking for the latest release…</span>
              </a>
              <a className="download" href={RELEASES_PAGE}>
                <strong>Linux</strong>
                <span>Checking for the latest release…</span>
              </a>
            </div>
            <p className="note">Checking for the latest release…</p>
          </>
        }
      >
        <DownloadsSection />
      </Suspense>
      <p className="note">
        These macOS and Windows installers are not notarized or SmartScreen-signed. On a Mac, open System Settings, Privacy &amp; Security, then Open Anyway. On Windows, choose More info, then Run anyway.
      </p>

      <section id="features">
        <h2>What it does</h2>
        <div className="grid">
          {FEATURES.map((item) => (
            <a className="card card-link" key={item.title} href={item.href}>
              <h3>{item.title}</h3>
              <p>{item.body}</p>
            </a>
          ))}
        </div>
      </section>

      <section id="connectors">
        <h2>Connectors</h2>
        <p className="lede">X, GitHub, Slack, and Google connect in chat. Notion, Vercel, and Linear use desktop sign-in. Spotify is not set up yet.</p>
        <div className="grid">
          {CONNECTORS.map((item) => (
            <a className="card card-link" key={item.id} href={`/connectors#connector-${item.id}`}>
              <h3>{item.name}</h3>
              <p><strong>{connectorStatusLabel(item)}.</strong> {item.detail}</p>
            </a>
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
            <p>A read can run. A buy, a post, a signature, or a command that can leave the machine waits. Deny is the focused button. Wallet writes stay turned off until you opt in on a build of your own.</p>
            <p><a href="/approvals">Read how approval works</a></p>
          </article>
        </div>
      </section>
    </main>
  );
}

async function DownloadsSection() {
  const { release, error } = await loadRelease();
  const downloads = release ? pickDownloads(release.assets) : null;
  return (
    <>
      <div className="downloads" id="download">
        <Download os="macOS" asset={downloads?.mac ?? null} />
        <Download os="Windows" asset={downloads?.windows ?? null} />
        <Download os="Linux" asset={downloads?.linux ?? null} />
      </div>
      <p className="note">
        {release ? (
          <>
            Latest version {releaseVersion(release.tag_name) ?? release.tag_name} · Installers from{" "}
            <a href={release.html_url}>{release.tag_name}</a>.
          </>
        ) : error ? (
          <>
            Couldn&apos;t check for the latest release right now — see{" "}
            <a href={RELEASES_PAGE}>GitHub Releases</a>.
          </>
        ) : (
          <>
            No Poly release is published yet. Builds will appear on{" "}
            <a href={RELEASES_PAGE}>GitHub Releases</a> when a <span className="mono">polyagent-v</span> tag is pushed.
          </>
        )}
      </p>
    </>
  );
}

function Download({ os, asset }: { os: string; asset: { name: string; browser_download_url: string; size: number } | null }) {
  if (!asset) {
    return (
      <a className="download" href={RELEASES_PAGE}>
        <strong>{os}</strong>
        <span>No installer in the latest Poly release. See GitHub Releases.</span>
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
