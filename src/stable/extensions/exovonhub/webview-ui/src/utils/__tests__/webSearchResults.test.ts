import { describe, expect, it } from 'vitest';
import { parseWebSearchResults } from '../webSearchResults';

describe('parseWebSearchResults', () => {
  it('parses bullet sources including titles with parentheses and deduplicates URLs', () => {
    const raw = `Sources:
- Exovon (AI Coding Platform) (https://exovon.com/docs)
  Some snippet text.

- Exovon (AI Coding Platform) (https://exovon.com/docs)
- Astrolabe Local IDE (https://www.astrolabe.dev/guide)
  Another snippet.`;

    const results = parseWebSearchResults(raw);
    expect(results).toEqual([
      {
        title: 'Exovon (AI Coding Platform)',
        url: 'https://exovon.com/docs',
        host: 'exovon.com',
      },
      {
        title: 'Astrolabe Local IDE',
        url: 'https://www.astrolabe.dev/guide',
        host: 'astrolabe.dev',
      },
    ]);
  });

  it('parses DuckDuckGo Abstract + URL and RelatedInformation bullets', () => {
    const raw = `Abstract (Wikipedia): Rust is a general-purpose programming language.
URL: https://en.wikipedia.org/wiki/Rust_(programming_language)

Related Information:
- Official Rust Site (https://www.rust-lang.org/)`;

    const results = parseWebSearchResults(raw);
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      title: 'Wikipedia',
      url: 'https://en.wikipedia.org/wiki/Rust_(programming_language)',
      host: 'en.wikipedia.org',
    });
    expect(results[1]).toMatchObject({
      title: 'Official Rust Site',
      url: 'https://www.rust-lang.org/',
      host: 'rust-lang.org',
    });
  });

  it('parses JSON results/data arrays and Markdown links', () => {
    const jsonResults = parseWebSearchResults(
      JSON.stringify({
        results: [
          { title: 'Docs', url: 'https://docs.example.com/a' },
          { title: 'Blog', url: 'https://blog.example.com/b' },
        ],
      }),
    );
    expect(jsonResults.map((r) => r.host)).toEqual(['docs.example.com', 'blog.example.com']);

    const mdResults = parseWebSearchResults('See [Release Notes](https://github.com/org/repo/releases) for details.');
    expect(mdResults).toEqual([
      {
        title: 'Release Notes',
        url: 'https://github.com/org/repo/releases',
        host: 'github.com',
      },
    ]);
  });
});
