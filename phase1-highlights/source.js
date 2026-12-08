/*
  ClipGen AI · Phase 1 · SOURCE HANDOFF (pure logic, no browser APIs, no network).

  The video FILE is the only thing MAKE SHORTS processes. This file holds the decisions around choosing it, so they can be tested without a browser:

    fmtSize        "12.3 MB", "1.84 GB"
    classifyFile   is the chosen file usable? ok | warn (large / unknown type) | block (empty, clearly not a video)
    sourceSteps    the three-step tracker shown with a recognised YouTube link: link → video file → MAKE SHORTS
    GUIDE          how to get a video file by officially supported means (checked against YouTube's own help pages, December 2026)

  Nothing here fetches anything, and nothing tells the person to use a downloader, a converter website or any workaround.
*/

export const LARGE_BYTES = 500 * 1048576;
export const HUGE_BYTES = 2 * 1073741824;
const VIDEO_EXT = new Set(['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', '3gp', 'mpg', 'mpeg', 'mts', 'm2ts']);

export function fmtSize(bytes) {
  const b = bytes === null || bytes === '' ? NaN : Number(bytes);
  if (!Number.isFinite(b) || b < 0) return 'unknown size';
  if (b < 1048576) return Math.max(1, Math.round(b / 1024)) + ' KB';
  if (b < 1073741824) return (b / 1048576).toFixed(1) + ' MB';
  return (b / 1073741824).toFixed(2) + ' GB';
}

const extOf = (name) => { const m = /\.([A-Za-z0-9]{1,5})$/.exec(String(name || '')); return m ? m[1].toLowerCase() : ''; };

/**
 * { name, type, size } → { level: 'ok' | 'warn' | 'block', text, sizeText }
 *   block: nothing can be made from it (empty file, or clearly an image / audio / document)
 *   warn:  usable, but said out loud (very large file, or a type the page cannot confirm)
 * A file is judged by its type first and its ending second. Nothing is read from the file here.
 */
export function classifyFile(f) {
  if (!f) return null;
  const size = Number(f.size), type = String(f.type || '').toLowerCase(), ext = extOf(f.name), sizeText = fmtSize(size);
  if (size === 0) return { level: 'block', sizeText, text: 'This file is empty (0 bytes), so there is nothing to make Shorts from. Choose another file.' };
  const clearlyNot = type && !type.startsWith('video/') && type !== 'application/octet-stream' && !VIDEO_EXT.has(ext);
  if (clearlyNot) return { level: 'block', sizeText, text: 'This does not look like a video file (' + (ext ? '.' + ext + ', ' : '') + type + '). Choose an MP4 or MOV video.' };
  const known = type.startsWith('video/') || VIDEO_EXT.has(ext);
  if (Number.isFinite(size) && size >= HUGE_BYTES) return { level: 'warn', sizeText, text: 'Very large file (' + sizeText + '). Only the part you choose is analysed, but a file this big has not been tested on a phone. If Safari stops or reloads, choose “First 1 minute” or a smaller file.' };
  if (Number.isFinite(size) && size >= LARGE_BYTES) return { level: 'warn', sizeText, text: 'Large file (' + sizeText + '). Only the part you choose is analysed, but files this big have not been tested on a phone. If Safari stops or reloads, choose a shorter part or a smaller file.' };
  if (!known) return { level: 'warn', sizeText, text: 'The page cannot tell whether this is a video (' + (ext ? '.' + ext : 'no file ending') + '). You can still try; if it fails, choose an MP4 or MOV file.' };
  return { level: 'ok', sizeText, text: '' };
}

/**
 * The tracker shown once a YouTube link is recognised.
 *   o: { file: {name,size}|null, fileLevel: 'ok'|'warn'|'block'|null, busy: boolean, link: parsed|null }
 * Returns [{ id, state: 'done' | 'todo' | 'wait' | 'active', label, detail }] in order: link, file, make.
 * The link step is only ever "recognised": it is never marked as a source.
 */
export function sourceSteps(o) {
  const link = o && o.link, file = o && o.file, lvl = o && o.fileLevel, busy = !!(o && o.busy);
  const usable = !!file && lvl !== 'block';
  return [
    { id: 'link', state: link ? 'done' : 'todo', label: 'YouTube link recognised', detail: link ? 'Video ID ' + link.id + '. For previewing only: its picture and sound stay inside YouTube’s player.' : 'Paste a link above.' },
    { id: 'file', state: usable ? 'done' : file ? 'todo' : 'active', label: 'Video file (this is what gets processed)', detail: usable ? file.name + ' · ' + fmtSize(file.size) : file ? 'That file cannot be used. Choose another.' : 'Not chosen yet. Choose the video as a file.' },
    { id: 'make', state: busy ? 'active' : usable ? 'active' : 'wait', label: 'MAKE SHORTS', detail: busy ? 'Working … keep this tab open.' : usable ? 'Ready. Tap MAKE SHORTS below.' : 'Waiting for the video file.' }
  ];
}

/** How to get a video FILE by officially supported means. Steps are for the page to render; `note` is the honest limit. */
export const GUIDE = [
  { id: 'own', title: 'A video you uploaded (YouTube Studio)',
    steps: ['Open YouTube Studio and sign in.', 'Tap “Content” and pick the video.', 'Open its menu (⋮) and choose “Download”.', 'Save the MP4, then choose it here with “Choose video file”.'],
    note: 'YouTube’s help page lists these steps for a computer and gives no iPhone steps, so “Download” may not appear on a phone. If it does not, use a computer, or Google Takeout (it exports all your uploads), and move the file to your phone. The file is an MP4 in 720p or 360p. YouTube lets you download only your own videos, not removed ones or ones with a copyright or Community Guidelines strike, and an individual video up to five times per day.' },
  { id: 'phone', title: 'A video already on your phone',
    steps: ['Tap “Choose video file”.', 'Pick it with “Choose Files” (not “Photo Library”), so Safari hands over your original file.'],
    note: 'Any ordinary video file works: MP4, MOV, M4V, MKV or WebM.' },
  { id: 'app', title: 'What does not work',
    steps: ['The link on its own: YouTube gives a web page no way to read a video’s picture and sound from its link, so the link can only be previewed.', 'The Download button inside the YouTube app (offline viewing): those videos are stored encrypted and play only inside the YouTube app, so there is no file for ClipGen.'],
    note: '' }
];

/** Plain-text form of the guide (used by tests and the report-free copy). */
export function guideText() { return GUIDE.map((g) => g.title + '\n' + g.steps.join('\n') + '\n' + g.note).join('\n\n'); }

/** Message for a file the browser cannot read when the run starts (for example an iCloud video that is still downloading, or one that was removed). */
export const UNREADABLE = 'Safari could not read this file. It may still be downloading from iCloud, or it was moved or removed. Wait until it is on this phone, then choose it again with “Replace file”.';
