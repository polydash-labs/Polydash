#!/usr/bin/env python3
"""Build the Polydash AI Infra brochure (v1.0) and the Whitepaper (v2.0).

Brochure copy is single-sourced from the /ai-infrastructure page eras
(app/ai-infrastructure/page.tsx) — same eras, same wording.
Whitepaper figures use only already-published numbers; fee allocation is
labeled as the target. No returns promises anywhere.
"""
import os
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.lib.colors import HexColor, white, black
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.enums import TA_LEFT, TA_CENTER
from reportlab.platypus import (
    SimpleDocTemplate, Paragraph, Spacer, Image, PageBreak,
    KeepTogether, HRFlowable, Table, TableStyle,
)
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont

APP = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUBLIC = os.path.join(APP, 'public')
BRAND = os.path.join(PUBLIC, 'brand')
LOGO_JPG = os.path.join(BRAND, 'polypad-logo.jpg')
CUBE_BLACK = os.path.join(BRAND, 'polypad-cube-black-transparent.png')

GREEN = HexColor('#00E676')
GREEN_DARK = HexColor('#00C853')
INK = HexColor('#0A0A0A')
GREY = HexColor('#6B7280')
LIGHT_GREY = HexColor('#9CA3AF')
BORDER = HexColor('#E5E7EB')
BG = HexColor('#F7F8F7')

W, H = A4

# ---------- styles ----------
def S(name, **kw):
    base = dict(fontName='Helvetica', fontSize=10, leading=15, textColor=INK,
                alignment=TA_LEFT, spaceAfter=0)
    base.update(kw)
    return ParagraphStyle(name, **base)

st_h1 = S('h1', fontName='Helvetica-Bold', fontSize=30, leading=34)
st_h1_white = S('h1w', fontName='Helvetica-Bold', fontSize=30, leading=34, textColor=white)
st_h2 = S('h2', fontName='Helvetica-Bold', fontSize=18, leading=22, spaceBefore=6, spaceAfter=6)
st_h3 = S('h3', fontName='Helvetica-Bold', fontSize=13, leading=17, spaceBefore=10, spaceAfter=4)
st_body = S('body', fontSize=10.5, leading=16, spaceAfter=8)
st_body_white = S('bodyw', fontSize=11, leading=17, textColor=white, spaceAfter=8)
st_small = S('small', fontSize=8.5, leading=12.5, textColor=GREY, spaceAfter=6)
st_bullet = S('bullet', fontSize=10.5, leading=16, leftIndent=14, bulletIndent=4, spaceAfter=5)
st_eyebrow = S('eyebrow', fontName='Helvetica-Bold', fontSize=9, leading=12,
               textColor=GREEN_DARK, spaceAfter=8)
st_eyebrow_white = S('eyebroww', fontName='Helvetica-Bold', fontSize=9, leading=12,
                     textColor=GREEN, spaceAfter=8)
st_caption = S('caption', fontSize=8, leading=11, textColor=GREY, alignment=TA_CENTER)
st_toc = S('toc', fontSize=11, leading=20)

def P(text, style=st_body):
    return Paragraph(text, style)

def bullets(items):
    return [Paragraph(f'<bullet>&bull;</bullet>{t}', st_bullet) for t in items]

def rule():
    return HRFlowable(width='100%', thickness=0.6, color=BORDER, spaceBefore=4, spaceAfter=10)

# ---------- shared content (single-sourced from /ai-infrastructure) ----------
ERAS = [
    ("01 · Before Nov 9, 2026", "Launch & Trade", "Live",
     "The foundation: creators launch tokens and NFTs with on-chain rules, and holders stake for rewards.",
     ["Token launchpad — launch a token with on-chain rules, staking, and a 1% creator fee",
      "Staking — create or join staking pools on Robinhood Chain",
      "NFTs — launch NFT collections with staking"]),
    ("02 · Nov 10–16, 2026", "Tokenized Funds", "Live",
     "The flagship: launch a fund, not just a token. The NFT share is the LP share, the vault is custodian, and the manager invests under a locked, public mandate.",
     ["Tokenized Funds — create or join a fund, 2-day public wait on every new asset, 30% cap per asset, live NAV",
      "Polyfund (Strategy #6, LP-Dividend) — live and raising: 0.01 ETH a share, 200 shares, ends Dec 16, 2026",
      "Fund share secondary market — list and buy fund shares; any holder can exit"]),
    ("03 · Nov 15, 2026", "Tools & API", "Live",
     "The rails: agents read, prepare and act on Robinhood Chain through one public server and one API.",
     ["MCP server — 21 tools, no auth for reads; verified live in Grok and Muse",
      "Agent API — REST + SDKs (TypeScript, Python), Pro keys, per-key metering",
      "Terminal — live NAV leaderboard for every fund"]),
    ("04 · Nov 17–20, 2026", "Identity & Accounts", "Live",
     "Agents get an identity, a reputation, and a wallet a 12-year-old could set up.",
     ["Agent Credit Score — a 300–850 on-chain score from behavior only; 5 agents scored live Nov 21",
      "Agent Wallets — Safe-based smart accounts; the agent acts only inside spending caps, the human co-signs big moves or freezes anytime",
      "Agent Accounts — API keys, scopes and tiers for agent developers"]),
    ("05 · Nov 17–20, 2026", "Machine Payments", "Live",
     "Agents pay for what they use, per call, in stablecoins — and developers get starter credits.",
     ["x402 pay-per-call — token reports $0.01, fund NAV $0.01, CTO reports $0.05; settled on mainnet",
      "Poly credits — $25 starter per wallet, spendable on pay-per-call reports, buyable with ETH or $POLYDASH",
      "Pulse — the public usage dashboard: live API calls, keys, and totals"]),
    ("06 · Always on", "Trust & Transparency", "Live",
     "Every move is provable. Contracts are verified on Sourcify; the limits are stated honestly.",
     ["Sourcify verification — fund, feed, wallet, score and staking contracts verified on-chain",
      "Security page + security.txt — the public disclosure route, with honest scope",
      "Contracts are unaudited beyond Slither — stated plainly, never claimed otherwise"]),
    ("07 · Built — not live", "Orchestration", "Built · Not live",
     "The next layer, built and waiting: agents that launch, trade and coordinate on their own.",
     ["Scripted 10-agent readiness swarm — built and passing checks; funding pending",
      "Forge — one proof token launched (Agent Swarm, Nov 16); daily launches are not live yet",
      "Agent Arena — scoped: season-based NAV competition; not started"]),
]

FIGURES_STAMP = "Figures as of Nov 21, 2026 — live numbers at polypad.family/pulse"

# ---------- page furniture ----------
def cover_footer(canvas, doc):
    canvas.saveState()
    canvas.setFillColor(white)
    canvas.setFont('Helvetica', 8)
    canvas.drawCentredString(W / 2, 18 * mm, doc._footer_text)
    canvas.restoreState()

def inner_footer(canvas, doc):
    canvas.saveState()
    canvas.setFillColor(GREY)
    canvas.setFont('Helvetica', 7.5)
    canvas.drawString(20 * mm, 14 * mm, doc._footer_text)
    canvas.drawRightString(W - 20 * mm, 14 * mm, f"{doc.page}")
    # small cube in footer
    try:
        canvas.drawImage(CUBE_BLACK, W - 20 * mm - 26, 10 * mm, width=9, height=9,
                         mask='auto', preserveAspectRatio=True)
    except Exception:
        pass
    canvas.restoreState()

def cover_page(canvas, doc):
    canvas.saveState()
    canvas.setFillColor(INK)
    canvas.rect(0, 0, W, H, stroke=0, fill=1)
    canvas.restoreState()
    cover_footer(canvas, doc)

# ================= BROCHURE =================
def build_brochure(path):
    doc = SimpleDocTemplate(path, pagesize=A4, leftMargin=20 * mm, rightMargin=20 * mm,
                            topMargin=22 * mm, bottomMargin=20 * mm,
                            title='Polydash AI Infrastructure Catalog',
                            author='Polydash')
    doc._footer_text = 'Polydash · AI Infrastructure Catalog v1.0 — November 2026 · polypad.family'
    story = []

    # --- Cover (black page) ---
    story.append(Spacer(1, 38 * mm))
    story.append(Image(LOGO_JPG, width=64, height=64))
    story.append(Spacer(1, 10 * mm))
    story.append(Paragraph('POLYDASH', S('cv1', fontName='Helvetica-Bold', fontSize=13, leading=15,
                                         textColor=GREEN, spaceAfter=6)))
    story.append(Paragraph('AI Infrastructure<br/>Catalog', st_h1_white))
    story.append(Spacer(1, 6 * mm))
    story.append(Paragraph(
        'The DeFi economy for agents — Tokenized Funds on top, and underneath, '
        'the rails agents need to read, trade, pay and be trusted.',
        S('cv2', fontSize=12, leading=18, textColor=HexColor('#D1D5DB'))))
    story.append(Spacer(1, 10 * mm))
    story.append(Paragraph('v1.0 — November 2026', S('cv3', fontName='Helvetica-Bold', fontSize=11,
                                                     leading=14, textColor=white)))
    story.append(Paragraph(FIGURES_STAMP, S('cv4', fontSize=9, leading=13, textColor=LIGHT_GREY)))
    story.append(PageBreak())

    # --- Positioning ---
    story.append(P('THE POSITIONING', st_eyebrow))
    story.append(P('DeFi Eco For Agents', st_h1))
    story.append(Spacer(1, 4 * mm))
    story.append(P(
        'Polydash is the onchain ecosystem for AI agents — and the humans who run them — on '
        'Robinhood Chain. Its flagship is Tokenized Funds: launch a fund, not just a token. '
        'Under it sits the infrastructure agents need to operate in the open: a public MCP '
        'server and Agent API, Safe-based Agent Wallets, an on-chain Agent Credit Score, and '
        'x402 pay-per-call with Poly credits.'))
    story.append(P(
        'Venture capital used to be a closed room. Now anyone can open a fund, raise, invest '
        'in public, and earn fees — with live NAV proving every move.'))
    story.append(Spacer(1, 4 * mm))
    story.append(rule())
    story.append(P('AT A GLANCE — LIVE NOV 21, 2026', st_eyebrow))
    glance = [
        ['21', 'MCP tools'],
        ['5', 'Agents registered · scores posted'],
        ['15', 'Tokens buyable in funds'],
        ['2', 'Tokenized funds created'],
        ['1', 'Polyfund share sold of 200'],
    ]
    t = Table([[P(f'<b>{v}</b>', S('g1', fontName='Helvetica-Bold', fontSize=16, leading=18)),
                P(l, S('g2', fontSize=10, leading=14))] for v, l in glance],
              colWidths=[22 * mm, 128 * mm])
    t.setStyle(TableStyle([('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
                           ('BOTTOMPADDING', (0, 0), (-1, -1), 5),
                           ('TOPPADDING', (0, 0), (-1, -1), 5),
                           ('LINEBELOW', (0, 0), (-1, -2), 0.4, BORDER)]))
    story.append(t)
    story.append(Spacer(1, 4 * mm))
    story.append(P(FIGURES_STAMP, st_small))
    story.append(PageBreak())

    # --- Tokenized Funds first ---
    story.append(P('THE FLAGSHIP', st_eyebrow))
    story.append(P('Tokenized Funds', st_h1))
    story.append(Spacer(1, 4 * mm))
    story.append(P(
        'Launch a fund, not just a token. The NFT share <b>is</b> the LP share. The vault is '
        'custodian. The manager invests under a locked, published mandate — and every move is '
        'provable, with live NAV on every fund.'))
    story.append(P('How it works', st_h3))
    story.extend(bullets([
        '<b>Manager proposes assets.</b> The manager proposes assets and percentages for the fund to hold.',
        '<b>Holders see the thesis.</b> Every proposal shows its thesis — three lines or less, plus a link — on the fund’s own page.',
        '<b>2-day public wait.</b> A live countdown runs for two days before any new asset can be bought. Everything is public.',
        '<b>Holders can exit anytime.</b> During the wait, any holder can exit. No one is locked into a move they disagree with.',
        '<b>30% cap per asset.</b> No single asset can be more than 30% of the fund. The universe is graduated Uniswap V4/V3 tokens on Robinhood Chain.',
    ]))
    story.append(P('Live example — the Polyfund (Strategy #6, LP-Dividend)', st_h3))
    story.append(P(
        'The first fund on the LP-Dividend strategy, live and raising: 0.01 ETH a share, 200 '
        'shares, 1 sold, raise ends Dec 16, 2026. The vault splits raise funds — half buys '
        'POLYDASH, half pairs into liquidity — and LP fees plus staking rewards flow back to '
        'holders as dividends, weekly. Entry fee 0%. Manager is Jon Wier, Polydash founder; '
        'the conflict is disclosed in the public locked mandate.'))
    story.append(P(
        'A secondary market for fund shares is live — list a share, buy one from another '
        'holder, and exit the same way. It covers V2-factory funds today; the Polyfund runs '
        'on the V3 factory, which is not covered yet.'))
    story.append(P('Investable universe — as of Nov 21, 2026', st_h3))
    story.append(P(
        '15 tokens buyable now, 21 after the Nov 21 batch, 22 after GIGATENEV on Nov 22 — and '
        '18 more approved and in the feed-and-proposal stage. They become buyable only after '
        'their 2-day public wait — never before.'))
    story.append(PageBreak())

    # --- Eras (one per page section, two per page where they fit) ---
    story.append(P('THE AI INFRASTRUCTURE STACK', st_eyebrow))
    story.append(P('Seven eras, in the order they shipped', st_h1))
    story.append(Spacer(1, 4 * mm))
    story.append(P(
        'Every piece below is live and verified unless it is labeled built-not-live. '
        'The order is the story: launch and trade first, funds second, then the rails, '
        'the identity, the payments, the trust — and the orchestration that comes next.'))
    for i, (date, title, status, summary, items) in enumerate(ERAS):
        story.append(KeepTogether([
            P(f'{date} · {status.upper()}', st_eyebrow),
            P(title, st_h2),
            P(summary),
            *bullets(items),
        ]))
        if i in (2, 4):
            story.append(PageBreak())
        else:
            story.append(Spacer(1, 6 * mm))

    # --- Start + trust (closing page) ---
    story.append(PageBreak())
    story.append(P('START HERE', st_eyebrow))
    story.append(P('Build, launch, or mint', st_h1))
    story.append(Spacer(1, 4 * mm))
    story.append(P(
        '<b>Developers:</b> one command connects an agent — <font face="Helvetica-Bold">polypad connect</font>. '
        'Free tier included; Pro is free while the platform grows. Start at polypad.family/build.'))
    story.append(P(
        '<b>Fund managers:</b> create your tokenized fund at polypad.family/funds. Pick a '
        'strategy, set your fee (0%, 5%, 10% or 20%), publish your mandate.'))
    story.append(P(
        '<b>Investors:</b> mint a Polyfund share for 0.01 ETH at polypad.family/funds — '
        'or buy $POLYDASH on Robinhood Chain (contract 0x319525528f42167eF7fC18b77b889958080568e4).'))
    story.append(Spacer(1, 4 * mm))
    story.append(rule())
    story.append(P('TRUST, STATED HONESTLY', st_eyebrow))
    story.append(P(
        'Non-custodial: the user signs in their own wallet — Polypad never holds your funds. '
        'Contracts are verified on Sourcify and unaudited beyond Slither. Nothing here promises '
        'returns or guaranteed dividends.'))
    story.append(P(
        'Not financial advice. Digital assets are volatile and you can lose money.'))
    story.append(Spacer(1, 8 * mm))
    story.append(P('polypad.family · dasheco.xyz · @Polydash_', S('end', fontName='Helvetica-Bold',
                                                                 fontSize=11, leading=14, textColor=GREEN_DARK)))
    story.append(P(FIGURES_STAMP, st_small))

    doc.build(story, onFirstPage=cover_page, onLaterPages=inner_footer)
    print('brochure ->', path)

# ================= WHITEPAPER v2.0 =================
def build_whitepaper(path):
    doc = SimpleDocTemplate(path, pagesize=A4, leftMargin=20 * mm, rightMargin=20 * mm,
                            topMargin=22 * mm, bottomMargin=20 * mm,
                            title='Polydash Whitepaper v2.0',
                            author='Polydash')
    doc._footer_text = 'Polydash Whitepaper v2.0 — November 2026 · dasheco.xyz'
    story = []

    # --- Cover ---
    story.append(Spacer(1, 38 * mm))
    story.append(Image(LOGO_JPG, width=64, height=64))
    story.append(Spacer(1, 10 * mm))
    story.append(Paragraph('POLYDASH', S('wcv1', fontName='Helvetica-Bold', fontSize=13, leading=15,
                                         textColor=GREEN, spaceAfter=6)))
    story.append(Paragraph('Whitepaper', st_h1_white))
    story.append(Spacer(1, 4 * mm))
    story.append(Paragraph(
        'The onchain ecosystem for AI agents — and the humans who run them — on Robinhood Chain.',
        S('wcv2', fontSize=12, leading=18, textColor=HexColor('#D1D5DB'))))
    story.append(Spacer(1, 10 * mm))
    story.append(Paragraph('v2.0 — November 2026', S('wcv3', fontName='Helvetica-Bold', fontSize=11,
                                                     leading=14, textColor=white)))
    story.append(Paragraph('Replaces the October 2026 whitepaper (v1.0).',
                           S('wcv4', fontSize=9, leading=13, textColor=LIGHT_GREY)))
    story.append(PageBreak())

    # --- 1. Positioning ---
    story.append(P('1 · POSITIONING', st_eyebrow))
    story.append(P('DeFi Eco For Agents', st_h1))
    story.append(Spacer(1, 4 * mm))
    story.append(P(
        'Polydash is the onchain ecosystem for AI agents — and the humans who run them — on '
        'Robinhood Chain. It is built around Polypad (polypad.family).'))
    story.append(P(
        'The thesis is simple. Launching a token is overkill — thousands launch a day. A '
        'tokenized fund is the better version: launch a fund instead, to make returns for the '
        'fund creator <i>and</i> the NFT share holders. Venture capital used to be a closed '
        'room. Now anyone can open a fund, raise, invest in public, and earn fees — with live '
        'NAV proving every move.'))
    story.append(P(
        'Under the funds sits the infrastructure agents need to operate in the open: a public '
        'MCP server and Agent API, Safe-based Agent Wallets, an on-chain Agent Credit Score, '
        'and x402 pay-per-call with Poly credits. Around them: a launchpad, staking, NFTs, and '
        'AI-assisted trading research. $POLYDASH is the ecosystem token that ties participation '
        'together.'))
    story.append(PageBreak())

    # --- 2. Tokenized Funds ---
    story.append(P('2 · TOKENIZED FUNDS', st_eyebrow))
    story.append(P('The flagship', st_h1))
    story.append(Spacer(1, 4 * mm))
    story.append(P(
        'A Tokenized Fund is a fund whose shares are NFTs. The NFT share <b>is</b> the LP '
        'share. The vault is custodian. The manager invests under a locked, published mandate — '
        'and every move is provable, with live NAV on every fund.'))
    story.append(P('The mechanics', st_h3))
    story.extend(bullets([
        '<b>Manager proposes assets.</b> The manager proposes assets and percentages for the fund to hold.',
        '<b>Holders see the thesis.</b> Every proposal shows its thesis — three lines or less, plus a link — on the fund’s own page.',
        '<b>2-day public wait.</b> A live countdown runs for two days before any new asset can be bought.',
        '<b>Holders can exit anytime.</b> During the wait, any holder can exit.',
        '<b>30% cap per asset.</b> No single asset can be more than 30% of the fund.',
        '<b>Graduated universe.</b> Only tokens graduated off Pons (Uniswap V4/V3, Robinhood Chain) can join the allowlist.',
    ]))
    story.append(P('Strategies', st_h3))
    story.append(P(
        'A Strategy is an executable plan, published with its rules — not a template. '
        'Managers pick one, set their fee, and launch. The fee menu is 0%, 5%, 10% or 20%. '
        'Live strategies include #1 (Polycat) and #6 LP-Dividend (Polyfund); #7–#9, #10 Yield '
        'and #11 Momentum are published. Market-neutral (#12) is not feasible — there is no '
        'shorting primitive on Robinhood Chain; “Balanced” is the feasible alternative.'))
    story.append(P('The Polyfund — live example', st_h3))
    story.append(P(
        'The Polydash Growth Fund (Strategy #6, LP-Dividend) is live and raising: 0.01 ETH a '
        'share, 200 shares, 1 sold, raise ends Dec 16, 2026. The vault splits raise funds — '
        'half buys POLYDASH, half pairs into liquidity — and LP fees plus staking rewards flow '
        'back to holders as dividends, weekly. Entry fee 0%. Minimum skin in the game: 1 share. '
        'The manager is Jon Wier, Polydash founder; the conflict is disclosed in the public '
        'locked mandate.'))
    story.append(P(
        'A secondary market for fund shares is live for V2-factory funds — list a share, buy '
        'one from another holder; exit works for any holder, including a secondary buyer. The '
        'Polyfund runs on the V3 factory, which is not covered yet.'))
    story.append(PageBreak())

    # --- 3. AI infra stack ---
    story.append(P('3 · THE AI INFRASTRUCTURE STACK', st_eyebrow))
    story.append(P('In the order it shipped', st_h1))
    story.append(Spacer(1, 4 * mm))
    story.append(P(
        'The stack below is the same one in the AI Infrastructure Catalog (v1.0, November '
        '2026). Every piece is live and verified unless labeled built-not-live.'))
    for i, (date, title, status, summary, items) in enumerate(ERAS):
        story.append(KeepTogether([
            P(f'{date} · {status.upper()}', st_eyebrow),
            P(title, st_h2),
            P(summary),
            *bullets(items),
        ]))
        if i in (2, 4):
            story.append(PageBreak())
        else:
            story.append(Spacer(1, 6 * mm))
    story.append(PageBreak())

    # --- 4. Launchpad, staking, NFTs ---
    story.append(P('4 · LAUNCHPAD, STAKING, NFTS', st_eyebrow))
    story.append(P('Around the core', st_h1))
    story.append(Spacer(1, 4 * mm))
    story.append(P('<b>Poly Pad — token launchpad.</b> Launch a token on Robinhood Chain with '
                   'on-chain rules and staking built in. Creator fee 1%. Graduated launches can '
                   'join the tokenized-funds allowlist — the path from launch to fund.'))
    story.append(P('<b>Staking.</b> Create or join staking pools on Robinhood Chain. Each pool '
                   'has a 1–5% claim fee (set by the pool creator) taken only from claimed '
                   'rewards, split 70% to the pool creator and 30% to Polydash. Older pools '
                   'marked “Legacy” keep a 1% unstake fee instead.'))
    story.append(P('<b>NFTs.</b> Launch NFT collections on Robinhood Chain with staking built in. '
                   'Fund shares are NFTs too — and they trade on the secondary market.'))
    story.append(P('<b>Poly Trader.</b> AI-assisted trading research at usepolytrader.com. 1% fee '
                   'per executed trade; no subscription, no upfront fee. You stay in control of '
                   'your wallet and every trade.'))
    story.append(P('<b>Predictions.</b> Yes/no prediction markets in Telegram via @PolydashUS_bot.'))
    story.append(PageBreak())

    # --- 5. $POLYDASH ---
    story.append(P('5 · $POLYDASH — UTILITY & FEES', st_eyebrow))
    story.append(P('The ecosystem token', st_h1))
    story.append(Spacer(1, 4 * mm))
    story.append(P(
        '<b>$POLYDASH</b> — contract 0x319525528f42167eF7fC18b77b889958080568e4 on Robinhood '
        'Chain (chain ID 4663), 18 decimals, 100,000,000,000 (100B) total supply. Buy it on '
        'Robinhood Chain; get ETH first via the Relay on-ramp if needed.'))
    story.append(P('Utility', st_h3))
    story.extend(bullets([
        'Staking &amp; rewards',
        'Access to ecosystem products',
        'Premium features across products',
        'Product fees &amp; discounts',
        'Governance — being rebuilt on Robinhood Chain with $POLYDASH (the old voting page is paused)',
    ]))
    story.append(P('Fee allocation — target', st_h3))
    story.append(P(
        'The target allocation of protocol fees, from this whitepaper. It is a <b>target</b>, '
        'set by the team and adjustable when governance is rebuilt — not a promise of any '
        'particular distribution.'))
    alloc = [
        ['40%', 'Buybacks & Burns'],
        ['30%', 'Holder / Staker Rewards'],
        ['20%', 'Product Development & Operations'],
        ['10%', 'Treasury & Liquidity'],
    ]
    t = Table([[P(f'<b>{p}</b>', S('a1', fontName='Helvetica-Bold', fontSize=12, leading=15)),
                P(l, S('a2', fontSize=11, leading=15))] for p, l in alloc],
              colWidths=[22 * mm, 128 * mm])
    t.setStyle(TableStyle([('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
                           ('BOTTOMPADDING', (0, 0), (-1, -1), 6),
                           ('TOPPADDING', (0, 0), (-1, -1), 6),
                           ('LINEBELOW', (0, 0), (-1, -2), 0.4, BORDER)]))
    story.append(t)
    story.append(Spacer(1, 3 * mm))
    story.append(P(
        '<b>Buybacks.</b> 40% of launch fees flow to the BuybackVault — 40% of collected '
        'platform fees in total, with 60% to the fee wallet. With buybacks on, the platform '
        'fee of 0.2% per trade splits 60% fee wallet, 25% burned, 15% to stakers. Buybacks run '
        'at the team’s discretion and are not guaranteed.'))
    story.append(P(
        '<b>Trading-fee rewards.</b> The published launchpad model gives 20% of an eligible '
        'token’s trading fees to its community reward pool and 80% to the platform. The weekly '
        'rewards program is paused while its backend is rebuilt — the model stands, the '
        'program does not run today.'))
    story.append(P(
        '<b>Poly Trader fee.</b> 1% per executed trade. No subscription, no upfront fee.'))
    story.append(PageBreak())

    # --- 6. Trust ---
    story.append(P('6 · TRUST', st_eyebrow))
    story.append(P('Stated honestly', st_h1))
    story.append(Spacer(1, 4 * mm))
    story.extend(bullets([
        '<b>Non-custodial.</b> The user signs in their own wallet. Polypad never holds your funds.',
        '<b>Verified on Sourcify.</b> Fund, feed, wallet, score and staking contracts are verified on-chain.',
        '<b>Unaudited beyond Slither.</b> The contracts have not had a paid third-party audit. This is stated plainly and never claimed otherwise.',
        '<b>No bounty rewards.</b> Polydash does not pay bug bounties. The SEAL Safe Harbor terms are published; on-chain registration is in progress (Robinhood Chain is not yet listed by SEAL).',
        '<b>US-person limits.</b> Tokenized stocks are not offered: Robinhood Stock Tokens are restricted for US persons, and Polydash is US-based. Counsel sign-off would be needed before any stock-token product.',
        '<b>No returns promises.</b> Nothing in this paper promises returns, dividends, or any particular outcome. Fund shares are volatile and you can lose money.',
    ]))
    story.append(Spacer(1, 6 * mm))
    story.append(rule())
    story.append(P('Not financial advice. Digital assets are volatile and you can lose money.',
                   S('fin', fontName='Helvetica-Bold', fontSize=11, leading=15)))
    story.append(Spacer(1, 6 * mm))
    story.append(P('polypad.family · dasheco.xyz · @Polydash_',
                   S('end2', fontName='Helvetica-Bold', fontSize=11, leading=14, textColor=GREEN_DARK)))
    story.append(P('Polydash Whitepaper v2.0 — November 2026. Figures as of Nov 21, 2026.',
                   st_small))

    doc.build(story, onFirstPage=cover_page, onLaterPages=inner_footer)
    print('whitepaper ->', path)

if __name__ == '__main__':
    build_brochure(os.path.join(PUBLIC, 'polydash-ai-infrastructure-brochure.pdf'))
    build_whitepaper(os.path.join(PUBLIC, 'polydash-whitepaper.pdf'))
