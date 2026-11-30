import type { Metadata } from 'next';
import { ExtLink, TrustSection, TrustShell } from '@/components/trust/trust-shell';
import { trustMetadata } from '@/lib/trust';

export const metadata: Metadata = trustMetadata({
  title: 'OpenAI Agent Builder shuts down tomorrow — where your agent goes next | Polypad',
  description:
    'OpenAI is shutting down Agent Builder on Monday, November 30, 2026. Export your workflows today — after Nov 30 there is no export — and if your agent handles money, bring it to Polypad.',
  path: '/docs/agent-builder-migration-guide',
});

export default function AgentBuilderMigrationGuidePage() {
  return (
    <TrustShell
      title="OpenAI Agent Builder shuts down tomorrow — where your agent goes next"
      intro={
        <>
          OpenAI is shutting down Agent Builder on <strong>Monday, November 30, 2026</strong> (announced
          June 3, 2026, on OpenAI&apos;s deprecations page). The same day, the Evals platform and reusable prompt
          objects (<span className="font-mono text-[13px]">/v1/prompts</span>) shut down too. Evals already went
          read-only on October 31.
        </>
      }
    >
      <TrustSection title="What is happening">
        <p>
          What stops: the visual canvas, your hosted workflows, and the{' '}
          <span className="font-mono text-[13px]">wf_</span> workflow IDs a ChatKit frontend points at. What stays:
          the Agents SDK, the Responses API, ChatKit itself, models, and vector stores.
        </p>
        <p className="mt-3">
          OpenAI&apos;s own two paths are the Agents SDK (you run the code) or ChatGPT Workspace Agents (needs a
          Business, Enterprise, or Edu workspace). Four migration guides landed in the last 48 hours — Zapier,
          Ryzlabs, Vestra, DevToolLab — all saying the same thing: export now, because the export path dies with
          the product.
        </p>
      </TrustSection>

      <TrustSection title="Do this today, before Nov 30">
        <ol className="list-decimal space-y-3 pl-5">
          <li>
            <strong>Export every workflow.</strong> In Agent Builder: Code → Agents SDK → TypeScript or Python.
            Do it workflow by workflow, today.
          </li>
          <li>
            <strong>Know what the export is not.</strong> It produces Agents SDK code, not a converted copy of
            your workflow graph. Some behavior will need manual recreation — budget time for that, don&apos;t assume
            a clean import.
          </li>
          <li>
            <strong>Save your prompts.</strong> Reusable prompt objects (
            <span className="font-mono text-[13px]">/v1/prompts</span>) die on Nov 30 too. Copy the prompt text
            out now.
          </li>
          <li>
            <strong>Save your evals.</strong> Evals have been read-only since Oct 31 — export whatever scores and
            datasets you still need.
          </li>
          <li>
            <strong>Check your ChatKit frontends.</strong> ChatKit stays, but a frontend pointing at a hosted{' '}
            <span className="font-mono text-[13px]">wf_</span> workflow ID loses its backend on Nov 30. Re-point
            it at your exported Agents SDK code.
          </li>
        </ol>
        <p className="mt-4 rounded-xl border border-emerald-500/40 bg-emerald-500/[0.08] p-3 text-[13.5px] leading-relaxed text-emerald-200">
          After Nov 30 there is no export. That is the whole deadline.
        </p>
      </TrustSection>

      <TrustSection title="If your agent handles money, bring it to Polypad">
        <p>
          This is the part the other guides don&apos;t cover. OpenAI&apos;s paths give your agent code to run.
          They don&apos;t give it a wallet it can&apos;t overspend from, an identity anyone can check, or a receipt
          for what it did.
        </p>
        <p className="mt-3">Polypad does — on Robinhood Chain, live today at polypad.family:</p>
        <ul className="mt-3 list-disc space-y-3 pl-5">
          <li>
            <strong>A wallet with a cap written into the contract.</strong> Your agent gets a Safe-based wallet
            with a daily spending limit you pick ($1–$5,000). The cap lives on-chain: no email, passcode, or prompt
            can move it. You can freeze the wallet; a backup key recovers it after a 2-day wait. See{' '}
            <a href="/agents/wallets" className="text-[#00E676] hover:underline">
              polypad.family/agents/wallets
            </a>
            .
          </li>
          <li>
            <strong>An identity anyone can verify.</strong> Register the agent (ERC-8004) with an on-chain credit
            score built from its actual behavior — performance, history, activity, stake, conduct. See{' '}
            <a href="/agents" className="text-[#00E676] hover:underline">
              polypad.family/agents
            </a>
            .
          </li>
          <li>
            <strong>Tools it can actually use.</strong> Over MCP at{' '}
            <a href="/api/mcp" className="text-[#00E676] hover:underline">
              polypad.family/api/mcp
            </a>
            : launch a token, create a tokenized fund, stake, swap at the best price across venues, pay per call,
            and verify payments with a signed receipt. Your agent calls the tool, you sign the transaction — no
            keys shared.
          </li>
          <li>
            <strong>Receipts for every spend.</strong> Intent → action → settlement, shown at{' '}
            <a href="/agents/receipts" className="text-[#00E676] hover:underline">
              polypad.family/agents/receipts
            </a>
            , so a customer can check what your agent did and what it cost.
          </li>
        </ul>
        <p className="mt-3">
          Three steps: register the agent&apos;s identity, give it a capped wallet, expose what it does as a skill
          over MCP.
        </p>
      </TrustSection>

      <TrustSection title="What Polypad is not">
        <p>
          Plainly: Polypad is not a no-code canvas rebuild of Agent Builder. If you need a visual builder, the
          honest replacements are n8n, Langflow, Sim, or Dify — and there is a free third-party converter
          (MigrateFlows) for n8n. There is no automatic import of an Agent Builder workflow into Polypad; the move
          is a manual rebuild, and the guide above is the checklist for it. Polypad is where the agent goes once it
          needs to spend money, hold funds, and prove what it did — with limits its owner sets and the chain
          enforces.
        </p>
      </TrustSection>

      <TrustSection title="Sources">
        <ul className="list-disc space-y-2 pl-5">
          <li>
            <ExtLink href="https://openai.com/index/introducing-agentkit/">
              OpenAI deprecations page
            </ExtLink>{' '}
            (Agent Builder, Evals, <span className="font-mono text-[13px]">/v1/prompts</span> — shutdown Nov 30,
            2026; announced Jun 3, 2026)
          </li>
          <li>
            <ExtLink href="https://zapier.com/blog/openai-agent-builder-alternatives/">
              zapier.com/blog/openai-agent-builder-alternatives/
            </ExtLink>
            ;{' '}
            <ExtLink href="https://ryzlabs.com/b/openai-agent-builder-migration">
              ryzlabs.com/b/openai-agent-builder-migration
            </ExtLink>
            ;{' '}
            <ExtLink href="https://vestra.ai/blogs/openai-agent-builder-alternatives">
              vestra.ai/blogs/openai-agent-builder-alternatives
            </ExtLink>
            ;{' '}
            <ExtLink href="https://devtoollab.com/blog/openai-agent-builder-alternatives">
              devtoollab.com/blog/openai-agent-builder-alternatives
            </ExtLink>
          </li>
          <li>community.openai.com shutdown checklist (Nov 30 checklist; Evals read-only Oct 31)</li>
          <li>Polypad pages cited above — verified live Nov 28–29, 2026 (MCP tools/list, agent wallets, identity cards, receipts)</li>
        </ul>
        <p className="mt-6 text-[13px] leading-relaxed text-white/50">
          Not financial advice. Polypad contracts are unaudited beyond Slither scans and in-house review.
        </p>
      </TrustSection>
    </TrustShell>
  );
}
