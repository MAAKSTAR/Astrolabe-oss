import { describe, expect, it } from 'vitest';
import {
  decodePartialJsonStringField,
  StreamingFileWriteObserver,
} from '../tools/streamingFileArgs';

describe('decodePartialJsonStringField', () => {
  it('decodes partial JSON escapes and ignores incomplete trailing escapes', () => {
    const raw = '{"relativePath":"src/app.ts","content":"line1\\nline2\\r\\t\\"hi\\"\\\\\\u003cdiv\\u00';
    expect(decodePartialJsonStringField(raw, ['content'])).toBe('line1\nline2\r\t"hi"\\<div');

    expect(decodePartialJsonStringField('{"content":"abc\\', ['content'])).toBe('abc');
    expect(decodePartialJsonStringField('{"content":"abc\\u0', ['content'])).toBe('abc');
    expect(decodePartialJsonStringField('{"content":"abc\\u003c"}', ['content'])).toBe('abc<');
  });

  it('ignores matching keys embedded inside earlier string literals', () => {
    const raw = '{"searchBlock":"const x = {\\"replaceBlock\\": \\"fake\\"};","replaceBlock":"real\\n';
    expect(decodePartialJsonStringField(raw, ['replaceBlock'])).toBe('real\n');
  });
});

describe('StreamingFileWriteObserver', () => {
  it('streams structured createFile chunks once relativePath closes', () => {
    const observer = new StreamingFileWriteObserver();

    expect(
      observer.observeStructuredCalls([
        { index: 0, id: 'c1', name: 'createFile', arguments: '{"relativePath":"src/ap' },
      ]),
    ).toEqual([]);

    const first = observer.observeStructuredCalls([
      { index: 0, id: 'c1', name: 'createFile', arguments: '{"relativePath":"src/app.ts","content":"const a' },
    ]);
    expect(first).toEqual([
      {
        streamToolKey: 'c1',
        toolName: 'createFile',
        relativePath: 'src/app.ts',
        content: 'const a',
        mode: 'full',
        isComplete: false,
      },
    ]);

    // Unchanged snapshot emits nothing
    expect(
      observer.observeStructuredCalls([
        { index: 0, id: 'c1', name: 'createFile', arguments: '{"relativePath":"src/app.ts","content":"const a' },
      ]),
    ).toEqual([]);

    const done = observer.observeStructuredCalls([
      { index: 0, id: 'c1', name: 'createFile', arguments: '{"relativePath":"src/app.ts","content":"const a = 1;"}' },
    ]);
    expect(done).toEqual([
      {
        streamToolKey: 'c1',
        toolName: 'createFile',
        relativePath: 'src/app.ts',
        content: 'const a = 1;',
        mode: 'full',
        isComplete: true,
      },
    ]);
  });

  it('extracts applyPatch searchBlock and streaming replaceBlock', () => {
    const observer = new StreamingFileWriteObserver();
    const res = observer.observeStructuredCalls([
      {
        index: 0,
        id: 'p1',
        name: 'applyPatch',
        arguments: '{"relativePath":"src/index.ts","searchBlock":"const x = 1;","replaceBlock":"const x = 2;\\nconst y',
      },
    ]);
    expect(res).toEqual([
      {
        streamToolKey: 'p1',
        toolName: 'applyPatch',
        relativePath: 'src/index.ts',
        searchBlock: 'const x = 1;',
        content: 'const x = 2;\nconst y',
        mode: 'patch',
        isComplete: false,
      },
    ]);
  });

  it('switches live target between entries in multiReplaceFiles edits array', () => {
    const observer = new StreamingFileWriteObserver();

    const step1 = observer.observeStructuredCalls([
      {
        index: 0,
        id: 'm1',
        name: 'multiReplaceFiles',
        arguments: '{"edits":[{"relativePath":"src/one.ts","startLine":2,"endLine":3,"replacementContent":"first\\nline',
      },
    ]);
    expect(step1[0]).toMatchObject({
      relativePath: 'src/one.ts',
      mode: 'lines',
      startLine: 2,
      endLine: 3,
      content: 'first\nline',
      isComplete: false,
    });

    const step2 = observer.observeStructuredCalls([
      {
        index: 0,
        id: 'm1',
        name: 'multiReplaceFiles',
        arguments:
          '{"edits":[{"relativePath":"src/one.ts","startLine":2,"endLine":3,"replacementContent":"first\\nline"},' +
          '{"relativePath":"src/two.ts","searchBlock":"old()","replaceBlock":"new()\\nmore',
      },
    ]);
    expect(step2[0]).toMatchObject({
      relativePath: 'src/two.ts',
      mode: 'patch',
      searchBlock: 'old()',
      content: 'new()\nmore',
      isComplete: false,
    });
  });

  it('extracts text-embedded <call:...>, <tool_name>, and <tool_call> streams', () => {
    const observer = new StreamingFileWriteObserver();

    const kv = observer.observeTextStream(
      '<thought>ok</thought>\n<call:createFile(relativePath="src/a.ts", content="export const x = 1;\\n',
    );
    expect(kv).toHaveLength(1);
    expect(kv[0]).toMatchObject({
      toolName: 'createFile',
      relativePath: 'src/a.ts',
      content: 'export const x = 1;\n',
      mode: 'full',
      isComplete: false,
    });

    const triple = observer.observeTextStream(
      '<call:createFile(relativePath="src/a.ts", content="export const x = 1;\\n")\n' +
      '<call:createFile(relativePath="src/b.py", content="""def hi():\n    return 1',
    );
    expect(triple.some((t) => t.relativePath === 'src/b.py' && t.content === 'def hi():\n    return 1')).toBe(true);

    const toolName = observer.observeTextStream(
      '<tool_name>write_file</tool_name>{"relativePath":"src/c.ts","content":"console.log(1);',
    );
    expect(toolName).toHaveLength(1);
    expect(toolName[0]).toMatchObject({
      toolName: 'write_file',
      relativePath: 'src/c.ts',
      content: 'console.log(1);',
      mode: 'full',
      isComplete: false,
    });

    const toolCall = observer.observeTextStream(
      '<tool_call>{"name":"edit_file","arguments":{"relativePath":"src/d.ts","searchBlock":"a","replaceBlock":"b',
    );
    expect(toolCall).toHaveLength(1);
    expect(toolCall[0]).toMatchObject({
      toolName: 'edit_file',
      relativePath: 'src/d.ts',
      searchBlock: 'a',
      content: 'b',
      mode: 'patch',
      isComplete: false,
    });
  });
});
