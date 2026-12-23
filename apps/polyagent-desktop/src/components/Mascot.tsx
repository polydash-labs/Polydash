export function Mascot({
  mood = "idle",
  size = 168,
}: {
  mood?: "idle" | "think";
  size?: number;
}) {
  const src = size < 80 ? "/mascot-avatar.webp?v=2" : mood === "think" ? "/mascot-green.webp" : "/mascot.webp";
  return (
    <div className={`mascot mascot-${mood}`} style={{ width: size }} aria-hidden>
      <img src={src} alt="" width={size} height={size} />
      {mood === "idle" && size >= 80 && (
        <>
          <span className="lid left" />
          <span className="lid right" />
        </>
      )}
    </div>
  );
}

export function Confetti({ token }: { token: number }) {
  if (token === 0) return null;
  if (typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return null;
  return (
    <div className="confetti" key={token} aria-hidden>
      {Array.from({ length: 22 }, (_, index) => (
        <span key={index} style={{ ["--i" as string]: index }} />
      ))}
    </div>
  );
}
