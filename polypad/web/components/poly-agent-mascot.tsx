// Poly Agent — the Creature.
//
// DECORATIVE ONLY. This is a static image: no click, no chat, no link,
// no hover action. Like Grok's and Muse's characters, it is here to bring
// personality to the page, not to do anything.
//
// Images live in public/poly-agent/ (transparent-background cutouts):
//   main     — the Creature, neutral
//   happy    — near wins / success copy
//   thinking — near explainer content
// The circular poly-agent-avatar-chat.png is for tiny avatars only.

const SRC = {
  main: '/poly-agent/poly-agent-avatar-transparent.png',
  happy: '/poly-agent/poly-agent-avatar-happy-transparent.png',
  thinking: '/poly-agent/poly-agent-avatar-thinking-transparent.png',
} as const;

export type PolyAgentMood = keyof typeof SRC;

export function PolyAgentMascot({
  mood = 'main',
  className = '',
}: {
  mood?: PolyAgentMood;
  className?: string;
}) {
  return (
    <img
      src={SRC[mood]}
      alt=""
      aria-hidden="true"
      draggable={false}
      className={className}
    />
  );
}
