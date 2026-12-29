import { handleUpload, type HandleUploadBody } from '@vercel/blob/client';
import { NextResponse } from 'next/server';
import { clientIpFromRequest } from '@/lib/agents/feed-core';
import {
  HUB_UPLOAD_MAX_BYTES,
  HUB_UPLOAD_TYPES,
  allowHubUploadIp,
  hubUploadPathOk,
  verifyHubUploadPayload,
} from '@/lib/agents/hub-upload';

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<NextResponse> {
  const ip = clientIpFromRequest(request);
  if (!allowHubUploadIp(ip)) {
    return NextResponse.json(
      { ok: false, code: 'rate_limited', error: 'Too many photo uploads. Try again in a few minutes.' },
      { status: 429 },
    );
  }

  let body: HandleUploadBody;
  try {
    body = (await request.json()) as HandleUploadBody;
  } catch {
    return NextResponse.json({ ok: false, error: 'Bad request.' }, { status: 400 });
  }

  try {
    const json = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        if (!hubUploadPathOk(pathname)) {
          throw new Error('Upload path must be an image under hub/.');
        }
        const wallet = await verifyHubUploadPayload(clientPayload);
        if (!wallet.ok) throw new Error(wallet.error);
        return {
          allowedContentTypes: [...HUB_UPLOAD_TYPES],
          maximumSizeInBytes: HUB_UPLOAD_MAX_BYTES,
          addRandomSuffix: true,
          tokenPayload: JSON.stringify({ address: wallet.address }),
        };
      },
    });
    return NextResponse.json(json);
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : 'Upload failed.' },
      { status: 400 },
    );
  }
}
