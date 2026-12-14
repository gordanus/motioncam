// Clips screen: saved recordings (OPFS + IndexedDB), newest first.
// Each card: thumbnail, time, length, size; Play / Share / Download / Keep /
// Delete. Retention (automatic clean-up) runs in storage/library.ts.
//
// Cards are keyed by clip id and updated in place: the list changes every few
// seconds while a clip is recording, and rebuilding everything would stop a
// video someone is watching.
import { clipFilename } from '../recorder/mime';
import type { StopReason } from '../recorder/recorder';
import {
  clips,
  deleteClip,
  getThumb,
  readClipFile,
  setKeep,
  storageError,
  storageInfo,
  thumbVersion,
  type ClipRecord,
} from '../storage/library';
import { settings } from '../settings';
import { h, type Screen } from './dom';

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function fmtDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
}

const reasonText: Record<StopReason, string> = {
  'motion-ended': 'motion ended',
  'max-length': 'max length — continues in next clip',
  disarmed: 'disarmed',
  'stream-ended': 'camera stopped',
  error: 'recording error',
};

/** Web Share with files (Android: Viber, WhatsApp, Drive, ...). */
const canShareFiles = typeof navigator.canShare === 'function';

async function exportFile(rec: ClipRecord): Promise<File> {
  // OPFS names files by id; give the copy a readable name and a plain type.
  const f = await readClipFile(rec.file);
  return new File([f], clipFilename(rec.startedAt, rec.mime.ext), { type: rec.mime.container });
}

function download(file: File): void {
  // Saves a copy to the phone's Downloads folder — the clip then exists
  // outside the browser and survives clearing site data.
  const url = URL.createObjectURL(file);
  const a = h('a', { href: url, download: file.name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function describe(c: ClipRecord): string {
  const parts = [fmtDuration(c.durationMs), fmtBytes(c.bytes), c.mime.ext.toUpperCase()];
  if (c.preRollMs) parts.push(`${Math.round(c.preRollMs / 1000)} s before motion`);
  if (c.status === 'recording') parts.push('recording…');
  else if (c.status === 'interrupted') parts.push('interrupted — app closed while recording');
  else if (c.reason) parts.push(reasonText[c.reason]);
  return parts.join(' · ');
}

function fmtWhen(t: number): string {
  return new Date(t).toLocaleString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

interface Card {
  el: HTMLElement;
  update(c: ClipRecord): void;
  loadThumb(): void;
  dispose(): void;
}

function createCard(initial: ClipRecord): Card {
  let rec = initial;
  let thumbUrl: string | null = null;
  let videoUrl: string | null = null;
  let confirmTimer: ReturnType<typeof setTimeout> | null = null;

  const img = h('img', { class: 'thumb', alt: '' });
  const title = h('strong');
  const meta = h('span', { class: 'muted small' });
  const player = h('div', { class: 'player' });

  const closePlayer = () => {
    player.replaceChildren();
    if (videoUrl) URL.revokeObjectURL(videoUrl);
    videoUrl = null;
    playBtn.textContent = 'Play';
  };

  const playBtn = h(
    'button',
    {
      class: 'btn',
      onclick: async () => {
        if (videoUrl) return closePlayer();
        try {
          videoUrl = URL.createObjectURL(await readClipFile(rec.file));
          const v = h('video', { src: videoUrl, controls: true, autoplay: true, playsInline: true });
          player.replaceChildren(v);
          playBtn.textContent = 'Close';
        } catch (err) {
          player.replaceChildren(h('p', { class: 'error-text' }, `Cannot open this clip: ${String(err)}`));
        }
      },
    },
    'Play',
  );

  const shareBtn = h(
    'button',
    {
      class: 'btn',
      hidden: !canShareFiles,
      onclick: async () => {
        const file = await exportFile(rec);
        if (!navigator.canShare({ files: [file] })) return download(file); // type not shareable here
        try {
          await navigator.share({ files: [file], title: file.name });
        } catch (err) {
          // AbortError = the share sheet was closed; anything else: offer the file instead.
          if (!(err instanceof DOMException && err.name === 'AbortError')) download(file);
        }
      },
    },
    'Share',
  );

  const downloadBtn = h('button', { class: 'btn', onclick: async () => download(await exportFile(rec)) }, 'Download');

  const keepBtn = h('button', {
    class: 'btn keep',
    'aria-pressed': 'false',
    onclick: () => void setKeep(rec.id, !rec.keep),
  });

  // Two-tap delete instead of a confirm() dialog.
  const deleteBtn = h(
    'button',
    {
      class: 'btn danger',
      onclick: async () => {
        if (!confirmTimer) {
          deleteBtn.textContent = 'Tap again to delete';
          confirmTimer = setTimeout(() => {
            confirmTimer = null;
            deleteBtn.textContent = 'Delete';
          }, 3000);
          return;
        }
        clearTimeout(confirmTimer);
        confirmTimer = null;
        closePlayer();
        await deleteClip(rec.id);
      },
    },
    'Delete',
  );

  const actions = h('div', { class: 'row' }, playBtn, shareBtn, downloadBtn, keepBtn, deleteBtn);
  const el = h(
    'article',
    { class: 'clip' },
    h('div', { class: 'clip-head' }, img, h('div', { class: 'clip-info' }, title, meta)),
    actions,
    player,
  );

  const card: Card = {
    el,
    update(c) {
      rec = c;
      title.textContent = fmtWhen(c.startedAt);
      meta.textContent = describe(c);
      el.classList.toggle('recording', c.status === 'recording');
      el.classList.toggle('kept', c.keep);
      keepBtn.textContent = c.keep ? '★ Kept' : '☆ Keep';
      keepBtn.setAttribute('aria-pressed', String(c.keep));
      keepBtn.title = c.keep ? 'Never deleted automatically. Tap to allow clean-up.' : 'Protect from automatic clean-up';
      actions.hidden = c.status === 'recording'; // file is locked while being written
    },
    loadThumb() {
      void getThumb(rec.id).then((blob) => {
        if (!blob) return;
        if (thumbUrl) URL.revokeObjectURL(thumbUrl);
        thumbUrl = URL.createObjectURL(blob);
        img.src = thumbUrl;
      });
    },
    dispose() {
      closePlayer();
      if (thumbUrl) URL.revokeObjectURL(thumbUrl);
      if (confirmTimer) clearTimeout(confirmTimer);
    },
  };
  card.update(initial);
  card.loadThumb();
  return card;
}

export const clipsScreen: Screen = (root) => {
  const cards = new Map<string, Card>();
  const list = h('div', { class: 'screen-list' });
  const summary = h('p', { class: 'muted' });
  const empty = h('p', null, 'No clips yet. Arm the camera and walk past it.');
  const errorBox = h('p', { class: 'notice error' });
  const usage = h('p', { class: 'muted small' });
  const persistBox = h(
    'p',
    { class: 'notice', hidden: true },
    'Chrome has not granted permanent storage, so it may delete clips if the phone runs very low on space. Installing the app (Chrome menu → Install app / Add to Home screen) usually fixes this.',
  );

  const render = () => {
    const cs = clips.get();
    const seen = new Set<string>();
    cs.forEach((c, i) => {
      seen.add(c.id);
      let card = cards.get(c.id);
      if (!card) {
        card = createCard(c);
        cards.set(c.id, card);
      } else {
        card.update(c);
      }
      // Keep DOM order = list order without re-creating nodes.
      if (list.children[i] !== card.el) list.insertBefore(card.el, list.children[i] ?? null);
    });
    for (const [id, card] of cards) {
      if (seen.has(id)) continue;
      card.dispose();
      card.el.remove();
      cards.delete(id);
    }
    empty.hidden = cs.length > 0;
    const total = cs.reduce((n, c) => n + c.bytes, 0);
    const kept = cs.filter((c) => c.keep).length;
    summary.textContent = cs.length
      ? `${cs.length} clip${cs.length === 1 ? '' : 's'} · ${fmtBytes(total)}${kept ? ` · ${kept} kept` : ''}`
      : '';
    const si = storageInfo.get();
    const s = settings.get();
    usage.textContent = si
      ? `App storage: ${fmtBytes(si.usage)} used, ${fmtBytes(Math.max(0, si.quota - si.usage))} available. ` +
        `Oldest clips are deleted automatically above ${s.maxStorageGB} GB` +
        (s.maxAgeDays ? ` or after ${s.maxAgeDays} days` : '') +
        `; ★ kept clips are never deleted (change limits in Settings).`
      : '';
    persistBox.hidden = si?.persisted !== false;
    const err = storageError.get();
    errorBox.hidden = !err;
    errorBox.textContent = err?.message ?? '';
  };

  root.append(
    h(
      'section',
      { class: 'screen' },
      h('h2', null, 'Clips'),
      h(
        'p',
        { class: 'notice' },
        'Clips are saved inside this app on this phone — not in the gallery. Clearing the browser’s site data or uninstalling the app deletes them. Use Share or Download to get a copy out.',
      ),
      persistBox,
      errorBox,
      summary,
      usage,
      empty,
      list,
    ),
  );
  render();

  let lastThumbs = thumbVersion.get();
  const unsubs = [
    clips.subscribe(render),
    storageError.subscribe(render),
    storageInfo.subscribe(render),
    settings.subscribe(render),
    thumbVersion.subscribe((v) => {
      for (const id of Object.keys(v)) if (v[id] !== lastThumbs[id]) cards.get(id)?.loadThumb();
      lastThumbs = v;
    }),
  ];
  return () => {
    unsubs.forEach((u) => u());
    for (const card of cards.values()) card.dispose();
  };
};
