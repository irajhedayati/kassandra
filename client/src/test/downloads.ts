/**
 * `captureDownloads()` records the files the app hands to the browser (an
 * object URL on a clicked `<a download>`, see `saveFile` in api/export.ts)
 * instead of letting jsdom ignore them. Call it in the test (or `beforeEach`);
 * it undoes itself when the test ends.
 *
 *   const downloads = captureDownloads();
 *   ...
 *   expect(downloads[0]!.fileName).toBe('ks.t-2026-12-14.csv');
 *   expect(await downloads[0]!.blob.text()).toBe('k,v\n1,a');
 */
import { onTestFinished, vi } from 'vitest';

export interface CapturedDownload {
  fileName: string;
  blob: Blob;
}

export function captureDownloads(): CapturedDownload[] {
  const downloads: CapturedDownload[] = [];
  const blobs = new Map<string, Blob>();
  vi.stubGlobal(
    'URL',
    Object.assign(class extends URL {}, {
      createObjectURL: (blob: Blob) => {
        const url = `blob:test/${blobs.size}`;
        blobs.set(url, blob);
        return url;
      },
      revokeObjectURL: () => {},
    }),
  );
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    const blob = blobs.get(this.getAttribute('href') ?? '');
    if (blob && this.download) downloads.push({ fileName: this.download, blob });
  });
  onTestFinished(() => click.mockRestore());
  return downloads;
}
