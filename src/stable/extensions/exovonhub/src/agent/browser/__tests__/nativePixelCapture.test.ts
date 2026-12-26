import { describe, expect, it } from 'vitest';
import { captureUrlWithHeadlessChrome, findChromeExecutable, readPngDimensions } from '../nativePixelCapture';

describe('nativePixelCapture helpers', () => {
  it('reads PNG width and height from valid IHDR header and rejects invalid buffers', () => {
    const valid = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(valid, 0);
    valid.writeUInt32BE(1280, 16);
    valid.writeUInt32BE(840, 20);

    expect(readPngDimensions(valid)).toEqual({ width: 1280, height: 840 });
    expect(readPngDimensions(Buffer.from('not-a-png'))).toBeNull();
    expect(readPngDimensions(Buffer.alloc(12))).toBeNull();
  });

  it('returns null cleanly when no candidate executable exists or non-http url is passed', async () => {
    expect(findChromeExecutable(['/nonexistent/chrome-bin'])).toBeNull();
    const res = await captureUrlWithHeadlessChrome({ url: 'file:///tmp/test.html' });
    expect(res).toBeNull();
  });
});
