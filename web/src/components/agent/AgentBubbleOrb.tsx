import React from 'react';

export interface AgentBubbleOrbProps {
  size?: 'sm' | 'md';
  active?: boolean;
  className?: string;
}

/** Luminous swirling bubble orb representing Creative Agent in collapsed or compact states. */
export const AgentBubbleOrb: React.FC<AgentBubbleOrbProps> = ({
  size = 'md',
  active = false,
  className,
}) => (
  <span
    className={['otv-agent-orb', `otv-agent-orb--${size}`, className].filter(Boolean).join(' ')}
    data-active={active || undefined}
    aria-hidden="true"
  >
    <span className="otv-agent-orb-flow" />
    <span className="otv-agent-orb-bubble" />
    <span className="otv-agent-orb-gloss" />
  </span>
);
