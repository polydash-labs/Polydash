import Image from 'next/image'

export default function TokenAvatar({ symbol, size = 48 }: { symbol: string; size?: number }) {
  const isPolydash = symbol.toUpperCase().includes('POLYDASH')
  return (
    <span
      className="shrink-0 rounded-full bg-polydash-green flex items-center justify-center ring-2 ring-polydash-green/30"
      style={{ width: size, height: size }}
    >
      {isPolydash ? (
        <Image src="/polydash-mark-white.png" alt="POLYDASH token" width={size / 2} height={size / 2} />
      ) : (
        <span className="font-bold text-polydash-green" style={{ fontSize: size / 2.6 }}>
          {symbol.slice(0, 2).toUpperCase() || '?'}
        </span>
      )}
    </span>
  )
}
