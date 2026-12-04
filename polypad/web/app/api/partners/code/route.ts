import { prisma } from '@/lib/db';
import { cleanLine, safeHttpUrl } from '@/lib/sanitize';
import { fail, json } from '@/lib/agents-api/core';
import { grantCreditsTx, keySubject } from '@/lib/credits/ledger';
import { PARTNER_GRANT_CENTS, isValidPartnerCode, partnerGrantReason, partnerRef } from '@/lib/partners';

export const dynamic = 'force-dynamic';

/**
 * Polypartner code claim. The code IS the ERC-8021 ref (stamped
 * `polypad,<code>` on prepared transactions) — claiming one registers it so
 * volume can attribute back to the partner. Uniqueness is enforced by the
 * Partner.code unique index; the code is shown next to the API key it was
 * issued with. Claiming a code also grants 5,000 Polycredits to the key's
 * credit account (same transaction as the Partner row, so a code is never
 * claimed without its grant and a retry after success 409s instead of
 * double-granting). No income, revenue share, or payout is promised here or
 * anywhere on the program page — attribution + tools + this grant only.
 *
 * POST { code, keyId, agentName, operatorUrl, contactEmail? } -> 201
 *   { code, ref, partnerId, status, creditsGrantedCents, balanceAfterCents }
 *   (status is the *directory listing* status, pending until a human
 *   approves; the code itself is usable once claimed).
 * GET ?code=<code> -> { code, available } — live availability check.
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export async function GET(req: Request) {
  const code = new URL(req.url).searchParams.get('code') ?? '';
  if (!isValidPartnerCode(code)) {
    return fail(400, 'invalid_code', 'Code must match [a-z0-9_-]{1,24}.');
  }
  try {
    const existing = await prisma.partner.findUnique({ where: { code }, select: { id: true } });
    return json({ code, available: !existing });
  } catch (e) {
    console.error('partners code availability failed', e);
    return fail(500, 'server_error', 'Could not check code availability.');
  }
}

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return fail(400, 'invalid_json', 'Send a JSON body.');
    const code = String(body.code ?? '').trim().toLowerCase();
    const agentName = cleanLine(body.agentName, 48);
    const operatorUrl = safeHttpUrl(body.operatorUrl, 256);
    const contactEmail = typeof body.contactEmail === 'string' && body.contactEmail.trim() ? body.contactEmail.trim() : null;
    const keyId = typeof body.keyId === 'string' ? body.keyId : '';
    const errors: string[] = [];
    if (!isValidPartnerCode(code)) errors.push('code must match [a-z0-9_-]{1,24}.');
    if (agentName.length < 2) errors.push('agentName is required (2-48 characters).');
    if (!operatorUrl) errors.push('operatorUrl must be an http(s) URL where the operator can be reached.');
    if (!keyId) errors.push('keyId is required — claim the code with the API key it belongs to.');
    if (contactEmail && (!EMAIL_RE.test(contactEmail) || contactEmail.length > 254)) errors.push('contactEmail must be a valid email address.');
    if (errors.length) return fail(400, 'invalid_params', 'Some fields are invalid.', { details: errors });

    const key = await prisma.agentApiKey.findUnique({ where: { id: keyId }, select: { id: true, partner: { select: { id: true } } } });
    if (!key) return fail(404, 'key_not_found', 'No API key with that id. Create a key first, then claim a code.');
    if (key.partner) return fail(409, 'key_has_code', 'This API key already has a Polypartner code.');
    const taken = await prisma.partner.findUnique({ where: { code }, select: { id: true } });
    if (taken) return fail(409, 'code_taken', 'That code is already claimed. Pick another.');

    // Partner row + 5,000 Polycredit grant land in ONE transaction: a code
    // is never claimed without its grant, and a concurrent duplicate claim
    // rolls the whole thing back (P2002 below → 409, no grant, no row).
    const { row, balanceAfterCents } = await prisma.$transaction(async (tx) => {
      const partner = await tx.partner.create({
        data: { code, agentName, operatorUrl: operatorUrl!, contactEmail, keyId, status: 'pending' },
      });
      const grant = await grantCreditsTx(tx, {
        subject: keySubject(keyId),
        amountCents: PARTNER_GRANT_CENTS,
        kind: 'grant',
        reason: partnerGrantReason(code),
      });
      return { row: partner, balanceAfterCents: grant.balanceAfterCents };
    });
    return json(
      {
        code: row.code,
        ref: partnerRef(row.code),
        partnerId: row.id,
        status: row.status,
        creditsGrantedCents: PARTNER_GRANT_CENTS,
        balanceAfterCents,
      },
      201,
    );
  } catch (e) {
    // Lost race on the unique code / one-code-per-key: the transaction
    // rolled back, so no grant landed — report it as a conflict, not a 500.
    if ((e as { code?: unknown })?.code === 'P2002') {
      return fail(409, 'code_taken', 'That code is already claimed, or this key already has a code.');
    }
    console.error('partners code claim failed', e);
    return fail(500, 'server_error', 'Could not claim the Polypartner code.');
  }
}
