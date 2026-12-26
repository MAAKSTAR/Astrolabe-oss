export type CommandSafetyLevel = 'blocked' | 'sensitive' | 'safe';

export interface CommandSafetyResult {
  level: CommandSafetyLevel;
  reason?: string;
}

const HARD_BLOCKED_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /(?:^|[;&|]\s*)rm\s+[^\n]*-(?:[a-zA-Z]*r[a-zA-Z]*f|[a-zA-Z]*f[a-zA-Z]*r)\b/i, reason: 'Recursive force delete (rm -rf) is blocked.' },
  { re: /(?:^|[;&|]\s*)rm\s+[^\n]*(?:\/\s*$|\/\*|node_modules\b)/i, reason: 'Destructive rm target is blocked.' },
  { re: /(?:^|[;&|]\s*)mkfs(?:\.[a-z0-9]+)?\b/i, reason: 'Filesystem formatting (mkfs) is blocked.' },
  { re: /(?:^|[;&|]\s*)dd\s+[^\n]*\bof=\/dev\//i, reason: 'Raw block-device write (dd of=/dev/...) is blocked.' },
  { re: />\s*\/dev\/(?:sd|hd|nvme|vd|loop)/i, reason: 'Direct device overwrite is blocked.' },
  { re: /(?:^|[;&|]\s*)mv\s+[^\n]*\s\/dev\/null\b/i, reason: 'Moving files to /dev/null is blocked.' },
  { re: /(?:^|[;&|]\s*)chmod\s+-R\s+777\s+\//i, reason: 'Recursive root chmod 777 is blocked.' },
  { re: /(?:^|[;&|]\s*)chown\s+-R\s+[^\n]*\s+\/(?:\s|$)/i, reason: 'Recursive root chown is blocked.' },
  { re: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, reason: 'Fork bomb pattern is blocked.' },
  { re: /(?:^|[;&|]\s*)(?:shutdown|reboot|poweroff|halt)\b/i, reason: 'System power/shutdown command is blocked.' },
];

const SENSITIVE_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /(?:^|[;&|]\s*)(?:sudo|doas|pkexec|su)\b/i, reason: 'Privilege escalation requires explicit approval.' },
  { re: /\b(?:curl|wget)\b[^\n]*\|\s*(?:sh|bash|zsh|python|python3|node)\b/i, reason: 'Piping remote download to shell/interpreter requires approval.' },
  { re: /\bgit\s+(?:push\b[^\n]*--force|push\s+-f\b|reset\s+--hard\b|clean\s+-[a-z]*f)/i, reason: 'Destructive git operation requires explicit approval.' },
  { re: /(?:^|[;&|]\s*)(?:systemctl|service|iptables|ufw)\b/i, reason: 'System service/firewall changes require approval.' },
  { re: /\bkill\s+-9\s+(?:-1|1)\b|\bkillall\s+-9\b/i, reason: 'Broad process termination requires approval.' },
  { re: /(?:^|[;&|]\s*)(?:rm|rmdir|unlink|truncate)\b/i, reason: 'File deletion or truncation requires approval.' },
  { re: /(?:>|>>|\btee\b)\s*(?:\/etc\/|\/usr\/|\/bin\/|\/sbin\/|\/boot\/|~\/\.ssh\/|~\/\.config\/)/i, reason: 'Writing to system or home config directory requires approval.' },
  { re: /(?:^|[;&|]\s*)(?:ssh|scp|rsync|npm\s+publish|vsce\s+publish)\b/i, reason: 'Remote SSH/publish action requires explicit approval.' },
];

/**
 * Classifies shell commands into:
 * - `blocked`: destructive OS/repo commands (never executed, even in Auto mode)
 * - `sensitive`: privileged, remote-pipe, delete, or system-mutating commands (always ask)
 * - `safe`: standard non-destructive dev/build/test/search commands (auto-runnable in Auto mode)
 */
export function classifyCommandSafety(command: string): CommandSafetyResult {
  const cmd = String(command || '').trim();
  if (!cmd) {
    return { level: 'blocked', reason: 'Empty command is not allowed.' };
  }

  for (const rule of HARD_BLOCKED_PATTERNS) {
    if (rule.re.test(cmd)) {
      return { level: 'blocked', reason: rule.reason };
    }
  }

  for (const rule of SENSITIVE_PATTERNS) {
    if (rule.re.test(cmd)) {
      return { level: 'sensitive', reason: rule.reason };
    }
  }

  return { level: 'safe' };
}
