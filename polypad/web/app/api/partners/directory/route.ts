import { prisma } from '@/lib/db';
import { cleanLine, safeHttpUrl } from '@/lib/sanitize';
import { fail, json } from '@/lib/agents-api/core';
import { isValidPartnerCode, suggestPartnerCode, type DirectoryListing } from '@/lib/partners';

export const dynamic = 'force-dynamic';

/**
 * Public partner directory.
 *
 * GET -> { partners: DirectoryListing[] } — approved rows only. Pending
 * submissions never render here.
 *
 * POST { projectName, projectUrl, description, logoUrl?, code?, contactEmail? }
 *   -> submits a directory listing for review. Stored PENDING; nothing
 *   renders until a human approves (approval UI is a follow-up — the status
 *   field is flipped directly in the database for v1). If `code` names an
 *   existing Polypartner code, the listing fields on that row are updated and
 *   its status is left as-is; otherwise a new pending Partner row is created
 *   with a code derived from the project name.
 * Logo: the form uploads via the existing durable S3 store
 * (POST /api/upload/logo, presigned POST) and sends back its public URL, or
 * the submitter pastes a hosted logo URL. No file is ever written to
 * serverless disk.
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function publicListing(row: { code: string; agentName: string; operatorUrl: string; logoUrl: string | null; description: string | null }): DirectoryListing {
  return { code: row.code, name: row.agentName, url: row.operatorUrl, logoUrl: row.logoUrl, description: row.description ?? '' };
}

export async function GET() {
  try {
    const rows = await prisma.partner.findMany({
      where: { status: 'approved', description: { not: null } },
      orderBy: { createdAt: 'asc' },
      select: { code: true, agentName: true, operatorUrl: true, logoUrl: true, description: true },
    });
    return json({ partners: rows.filter((r) => (r.description ?? '').trim().length > 0).map(publicListing) });
  } catch (e) {
    console.error('partners directory list failed', e);
    return fail(500, 'server_error', 'Could not list directory partners.');
  }
}

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return fail(400, 'invalid_json', 'Send a JSON body.');
    const projectName = cleanLine(body.projectName, 48);
    const projectUrl = safeHttpUrl(body.projectUrl, 256);
    const description = cleanLine(body.description, 280);
    const logoUrl = safeHttpUrl(body.logoUrl, 512);
    const contactEmail = typeof body.contactEmail === 'string' && body.contactEmail.trim() ? body.contactEmail.trim() : null;
    const code = typeof body.code === 'string' ? body.code.trim().toLowerCase() : '';
    const errors: string[] = [];
    if (projectName.length < 2) errors.push('projectName is required (2-48 characters).');
    if (!projectUrl) errors.push('projectUrl must be an http(s) URL where the project can be reached.');
    if (description.length < 10) errors.push('description is required (10-280 characters).');
    if (body.logoUrl && !logoUrl) errors.push('logoUrl must be an http(s) URL.');
    if (code && !isValidPartnerCode(code)) errors.push('code must match [a-z0-9_-]{1,24}.');
    if (contactEmail && (!EMAIL_RE.test(contactEmail) || contactEmail.length > 254)) errors.push('contactEmail must be a valid email address.');
    if (errors.length) return fail(400, 'invalid_params', 'Some fields are invalid.', { details: errors });

    if (code) {
      const existing = await prisma.partner.findUnique({ where: { code }, select: { id: true, status: true } });
      if (!existing) return fail(404, 'code_not_found', 'No Polypartner with that code. Leave the code blank to submit as a new listing.');
      const updated = await prisma.partner.update({
        where: { id: existing.id },
        data: { logoUrl: logoUrl ?? undefined, description, contactEmail: contactEmail ?? undefined },
        select: { code: true, status: true },
      });
      return json({ code: updated.code, status: updated.status, note: 'Listing updated. It stays in review until approved.' });
    }

    // New listing: derive a code from the project name; suffix until unique.
    let candidate = suggestPartnerCode(projectName);
    for (let n = 2; n <= 20; n++) {
      const taken = await prisma.partner.findUnique({ where: { code: candidate }, select: { id: true } });
      if (!taken) break;
      candidate = `${suggestPartnerCode(projectName).slice(0, 21)}-${n}`;
    }
    const row = await prisma.partner.create({
      data: { code: candidate, agentName: projectName, operatorUrl: projectUrl!, contactEmail, status: 'pending', logoUrl, description },
    });
    return json({ code: row.code, status: row.status, note: 'Submitted for review. Listings publish only after approval.' }, 201);
  } catch (e) {
    console.error('partners directory submit failed', e);
    return fail(500, 'server_error', 'Could not submit the directory listing.');
  }
}
