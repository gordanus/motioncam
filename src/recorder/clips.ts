// Clip list. Milestone 4: clips are kept in memory for this session only
// (Blob + object URL). Milestone 5 replaces the sink with OPFS files and
// IndexedDB metadata so clips survive restarts.
import { createStore } from '../store';
import { clipFilename, type MimeChoice } from './mime';
import type { ClipMeta, ClipSink } from './recorder';

export interface Clip extends ClipMeta {
  url: string;
  filename: string;
}

export const clips = createStore<Clip[]>([]);

export function memorySink(_id: string, _startedAt: number, mime: MimeChoice): ClipSink {
  const parts: Blob[] = [];
  return {
    write(chunk) {
      parts.push(chunk);
    },
    finish(meta) {
      const blob = new Blob(parts, { type: mime.container });
      const clip: Clip = {
        ...meta,
        bytes: blob.size,
        url: URL.createObjectURL(blob),
        filename: clipFilename(meta.startedAt, mime.ext),
      };
      clips.set((list) => [clip, ...list]);
    },
  };
}

export function deleteClip(id: string): void {
  clips.set((list) => {
    const c = list.find((x) => x.id === id);
    if (c) URL.revokeObjectURL(c.url);
    return list.filter((x) => x.id !== id);
  });
}
