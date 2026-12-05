import { describe, expect, it } from 'vitest';
import {
  applySlashReplacement,
  buildSlashOptions,
  detectSlashQuery,
} from '../slashCommandMatch';

describe('slashCommandMatch', () => {
  it('detects /query at start or after whitespace and ignores nested paths or URLs', () => {
    expect(detectSlashQuery('/', 1)).toEqual({ start: 0, end: 1, query: '' });
    expect(detectSlashQuery('please use /react', 17)).toEqual({ start: 11, end: 17, query: 'react' });
    expect(detectSlashQuery('/home/maakstar', 14)).toBeNull();
    expect(detectSlashQuery('https://exovon.in/docs', 22)).toBeNull();
  });

  it('removes /query cleanly without collapsing spaces', () => {
    expect(applySlashReplacement('run /fe fix bugs', { start: 4, end: 7 }, '')).toEqual({
      nextValue: 'run fix bugs',
      nextCursor: 4,
    });
  });

  it('filters and ranks user-invocable skills and built-in slash actions', () => {
    const options = buildSlashOptions({
      query: 'aud',
      skills: [
        {
          id: 'sql-audit',
          name: 'sql-audit',
          description: 'Review database queries',
          scope: 'project',
          skillFilePath: '/ws/.exovon/skills/sql-audit/SKILL.md',
          userInvocable: true,
        },
        {
          id: 'hidden-internal',
          name: 'hidden-internal',
          description: 'Should not show in slash menu',
          scope: 'project',
          skillFilePath: '/ws/.exovon/skills/hidden-internal/SKILL.md',
          userInvocable: false,
        },
      ],
    });

    expect(options.some((o) => o.id === 'sql-audit')).toBe(true);
    expect(options.some((o) => o.id === 'hidden-internal')).toBe(false);
  });
});
