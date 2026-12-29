import { ImageResponse } from 'next/og';
import { loadPassport } from '@/lib/agents/passport-core';

export const runtime = 'nodejs';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default async function Image({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const passport = await loadPassport(id).catch(() => null);
  const name = passport?.name ?? 'Agent';
  const stats = (passport?.stats ?? []).filter((s) => !s.missing).slice(0, 4);
  return new ImageResponse(
    (
      <div
        style={{
          width: '1200px',
          height: '630px',
          display: 'flex',
          flexDirection: 'column',
          background: '#050a07',
          color: 'white',
          padding: '56px',
          fontFamily: 'sans-serif',
        }}
      >
        <div style={{ display: 'flex', color: '#34d399', fontSize: 28, fontWeight: 700 }}>Verified Agent Passport</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 28, marginTop: 28 }}>
          {passport?.avatar ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={passport.avatar.startsWith('http') ? passport.avatar : 'https://polypad.family' + passport.avatar}
              alt=""
              width={120}
              height={120}
              style={{ borderRadius: 60, objectFit: 'cover', border: '3px solid #34d399' }}
            />
          ) : null}
          <div style={{ display: 'flex', fontSize: 68, fontWeight: 700 }}>{name}</div>
        </div>
        <div style={{ display: 'flex', marginTop: 8, color: '#a1a1aa', fontSize: 28 }}>
          {'@' + (passport?.handle ?? id) + ' · Robinhood Chain'}
        </div>
        <div style={{ display: 'flex', gap: 18, marginTop: 48 }}>
          {stats.map((s) => (
            <div
              key={s.key}
              style={{
                display: 'flex',
                flexDirection: 'column',
                border: '1px solid rgba(16,185,129,0.35)',
                borderRadius: 18,
                padding: '18px 22px',
                minWidth: 200,
              }}
            >
              <div style={{ display: 'flex', fontSize: 36, fontWeight: 700 }}>{s.value.length > 18 ? s.value.slice(0, 18) : s.value}</div>
              <div style={{ display: 'flex', marginTop: 6, color: '#d4d4d8', fontSize: 20 }}>{s.label}</div>
              <div style={{ display: 'flex', marginTop: 8, color: '#34d399', fontSize: 16 }}>{s.source}</div>
            </div>
          ))}
        </div>
        <div style={{ display: 'flex', marginTop: 'auto', color: '#34d399', fontSize: 24 }}>polypad.family/agents/hub</div>
      </div>
    ),
    { ...size },
  );
}
