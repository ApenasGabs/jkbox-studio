import { buildReactionParticles, type LiveReaction } from '../lib/liveReactions';

export interface LiveReactionsOverlayProps {
  reactions: readonly LiveReaction[];
  enabled: boolean;
}

/**
 * Full-viewport GPU-composited party reactions overlay for the Kiosk TV screen.
 * Works seamlessly across Standard, Cinema, and Desktop Immersive (Lyrics/Video) modes,
 * respecting `reactionsEnabled` and `prefers-reduced-motion` with a safe DOM node cap.
 */
export const LiveReactionsOverlay = ({ reactions, enabled }: LiveReactionsOverlayProps) => {
  if (!enabled || reactions.length === 0) return null;

  const particles = buildReactionParticles(reactions);
  if (particles.length === 0) return null;

  return (
    <div
      aria-hidden="true"
      data-testid="live-reactions-overlay"
      className="pointer-events-none fixed inset-0 z-30 select-none overflow-hidden"
    >
      {particles.map((particle) => (
        <div
          key={particle.id}
          data-testid="live-reaction-particle"
          data-reaction-id={particle.id}
          data-burst={particle.isBurst ? 'true' : 'false'}
          style={particle.style}
          className="animate-float-reaction absolute flex flex-col items-center gap-1"
        >
          <div className="relative flex items-center justify-center">
            {particle.isBurst && (
              <span
                aria-hidden="true"
                className="reaction-burst-aura pointer-events-none absolute -inset-2 rounded-full bg-gradient-to-tr from-accent/35 to-accent-2/35"
              />
            )}
            <span
              className={`relative text-4xl leading-none sm:text-5xl lg:text-6xl ${
                particle.isBurst ? 'reaction-emoji-burst' : 'reaction-emoji'
              }`}
            >
              {particle.emoji}
            </span>
          </div>
          {particle.senderName && (
            <span className="max-w-36 truncate rounded-full border border-white/15 bg-zinc-950/75 px-2.5 py-0.5 text-xs font-semibold text-zinc-100 shadow-md backdrop-blur-sm sm:max-w-44 sm:text-sm">
              {particle.senderName}
            </span>
          )}
        </div>
      ))}
    </div>
  );
};
