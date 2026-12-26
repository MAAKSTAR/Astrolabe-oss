export interface SkillFileIconProps {
  variant?: 'project' | 'user' | 'builtin' | 'agents' | string;
  className?: string;
}

/**
 * Crisp Markdown (SKILL.md / AGENTS.md) document icon with subtle scope tinting.
 */
export function SkillFileIcon({ variant = 'user', className = 'w-5 h-5 shrink-0' }: SkillFileIconProps) {
  const tone =
    variant === 'project'
      ? { stroke: 'text-emerald-400/80', badge: 'text-emerald-300', fill: 'fill-emerald-500/10' }
      : variant === 'agents'
        ? { stroke: 'text-amber-400/80', badge: 'text-amber-300', fill: 'fill-amber-500/10' }
        : { stroke: 'text-sky-400/80', badge: 'text-sky-300', fill: 'fill-sky-500/10' };

  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className={`${className} ${tone.stroke}`}
      aria-hidden="true"
    >
      <path
        d="M6.5 2.75H14.2L19.25 7.8V19.25C19.25 20.3546 18.3546 21.25 17.25 21.25H6.5C5.39543 21.25 4.5 20.3546 4.5 19.25V4.75C4.5 3.64543 5.39543 2.75 6.5 2.75Z"
        className={tone.fill}
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <path
        d="M14 2.9V7.5C14 8.05228 14.4477 8.5 15 8.5H19.1"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <text
        x="11.9"
        y="16.4"
        textAnchor="middle"
        fontSize="6.4"
        fontWeight="700"
        letterSpacing="-0.2"
        fill="currentColor"
        className={`font-mono ${tone.badge}`}
      >
        MD
      </text>
    </svg>
  );
}
