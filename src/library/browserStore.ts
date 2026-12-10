// The library for the hosted copy: kept in this browser's IndexedDB. Plan §14.1.
// The local app (npm run dev) uses the library/ folder on disk instead (server/library-api.mjs).
import * as alphaTab from '@coderline/alphatab';
import { parseAsciiTab } from '../../tools/ascii-tab.mjs';
import { defaultTrack, scoreInstruments } from '../../tools/instruments.mjs';
import { NO_EXTRAS, type Instrument, type OwnRecording, type Recording, type SongEntry, type SongExtras } from '../api.ts';

const DB = 'woodshed';
const SONGS = 'songs';
const SCORES = 'scores';
/** Chord sheet and lyric line starts per song (plan §16.2). Added in version 2. */
const EXTRAS = 'extras';
/** Your own recording per song: { info, audio: Blob } (plan §20.1). Added in version 3. */
const RECORDINGS = 'recordings';
const MAX_UPLOAD = 25 * 1024 * 1024;

const FORMATS: Record<string, string> = {
  '.gp': 'Guitar Pro', '.gp3': 'Guitar Pro 3', '.gp4': 'Guitar Pro 4', '.gp5': 'Guitar Pro 5',
  '.gpx': 'Guitar Pro 6', '.xml': 'MusicXML', '.musicxml': 'MusicXML', '.mxl': 'MusicXML',
  '.cap': 'Capella', '.capx': 'Capella', '.tex': 'alphaTex', '.alphatex': 'alphaTex',
};

let opening: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 3);
    req.onupgradeneeded = () => {
      const names = req.result.objectStoreNames;
      if (!names.contains(SONGS)) req.result.createObjectStore(SONGS, { keyPath: 'id' });
      if (!names.contains(SCORES)) req.result.createObjectStore(SCORES);
      if (!names.contains(EXTRAS)) req.result.createObjectStore(EXTRAS);
      if (!names.contains(RECORDINGS)) req.result.createObjectStore(RECORDINGS);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      opening = null;
      reject(new Error('This browser is not letting the page save tabs (private window or blocked storage).'));
    };
  });
  return opening;
}

function run<T>(stores: string[], mode: IDBTransactionMode, work: (tx: IDBTransaction) => IDBRequest<T> | void): Promise<T> {
  return db().then((d) => new Promise<T>((resolve, reject) => {
    const tx = d.transaction(stores, mode);
    const req = work(tx);
    tx.oncomplete = () => resolve(req ? req.result : (undefined as T));
    tx.onerror = () => reject(tx.error ?? new Error('Saving failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('Saving failed.'));
  }));
}

async function save(entry: SongEntry, score: Uint8Array, extras: SongExtras = NO_EXTRAS) {
  await run([SONGS, SCORES, EXTRAS], 'readwrite', (tx) => {
    tx.objectStore(SONGS).put(entry);
    tx.objectStore(SCORES).put(score, entry.id);
    tx.objectStore(EXTRAS).put(extras, entry.id);
  });
}

/** An uploaded tab's YouTube video, kept with its other extras (§25.1). */
export async function saveVideos(id: string, videos: Recording[]): Promise<SongExtras> {
  const old = await run<SongExtras | undefined>([EXTRAS], 'readonly', (tx) => tx.objectStore(EXTRAS).get(id));
  const extras = { ...NO_EXTRAS, ...old, videos };
  await run([EXTRAS], 'readwrite', (tx) => {
    tx.objectStore(EXTRAS).put(extras, id);
  });
  return extras;
}

export async function getExtras(id: string): Promise<SongExtras> {
  const extras = await run<SongExtras | undefined>([EXTRAS], 'readonly', (tx) => tx.objectStore(EXTRAS).get(id));
  if (extras?.videos) return extras;
  // Saved in this browser before chord sheets and recordings (§21.2): fetch them once, quietly.
  const fresh = await refreshExtras(id).catch(() => null);
  return fresh ?? extras ?? NO_EXTRAS;
}

/** The import function's answer for the song's own revision, keeping only the extras. */
async function refreshExtras(id: string): Promise<SongExtras | null> {
  const entry = await run<SongEntry | undefined>([SONGS], 'readonly', (tx) => tx.objectStore(SONGS).get(id));
  if (!entry || entry.kind !== 'songsterr' || !entry.link) return null;
  // The same revision as the saved tab, or the server would fetch the newest one.
  const link = entry.revisionId && !/\/r\d+\/?$/.test(entry.link) ? `${entry.link.replace(/\/$/, '')}/r${entry.revisionId}` : entry.link;
  const res = await fetch('/api/songsterr', { method: 'POST', headers: importHeaders(), body: JSON.stringify({ link }) });
  const body = (await res.json().catch(() => ({}))) as Partial<SongsterrReply>;
  if (!res.ok || body.entry?.id !== id || !body.extras) return null;
  const extras = { ...NO_EXTRAS, ...body.extras };
  await run([EXTRAS], 'readwrite', (tx) => {
    tx.objectStore(EXTRAS).put(extras, id);
  });
  return extras;
}

export async function listSongs(): Promise<SongEntry[]> {
  const all = await run<SongEntry[]>([SONGS], 'readonly', (tx) => tx.objectStore(SONGS).getAll());
  return all.sort((a, b) => String(b.addedAt).localeCompare(String(a.addedAt)));
}

export async function getSong(id: string): Promise<SongEntry> {
  const entry = await run<SongEntry | undefined>([SONGS], 'readonly', (tx) => tx.objectStore(SONGS).get(id));
  if (!entry) throw new Error('That tab is not in the library on this browser.');
  return entry;
}

export async function getScore(id: string): Promise<Uint8Array> {
  const bytes = await run<Uint8Array | ArrayBuffer | undefined>([SCORES], 'readonly', (tx) => tx.objectStore(SCORES).get(id));
  if (!bytes) throw new Error('That tab is not in the library on this browser.');
  return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
}

export async function deleteSong(id: string): Promise<{ ok: true }> {
  await run([SONGS, SCORES, EXTRAS, RECORDINGS], 'readwrite', (tx) => {
    tx.objectStore(SONGS).delete(id);
    tx.objectStore(SCORES).delete(id);
    tx.objectStore(EXTRAS).delete(id);
    tx.objectStore(RECORDINGS).delete(id);
  });
  return { ok: true };
}

const slug = (s: string) =>
  s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'tab';

async function shortHash(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes as BufferSource));
  return Array.from(digest.slice(0, 4), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Same rules as the local API: native formats kept as they are, a text tab converted to Guitar Pro. */
export async function uploadFile(file: File): Promise<{ entry: SongEntry }> {
  const { entry, stored } = await readUpload(file);
  await save(entry, stored);
  return { entry };
}

/** Read an uploaded tab file into a library entry and the bytes to keep. Also used by the shared library. */
export async function readUpload(file: File): Promise<{ entry: SongEntry; stored: Uint8Array }> {
  if (file.size > MAX_UPLOAD) throw new Error('File is too large (25 MB limit).');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!bytes.length) throw new Error('The file is empty.');
  const dot = file.name.lastIndexOf('.');
  const ext = dot >= 0 ? file.name.slice(dot).toLowerCase() : '';

  let score: alphaTab.model.Score;
  let stored: Uint8Array = bytes;
  let format = FORMATS[ext] ?? 'Score file';
  let note: string | undefined;
  try {
    // Quiet: a text tab fails here by design (alphaTab tries it as alphaTex) before the text-tab reader runs.
    const quiet = new alphaTab.Settings();
    quiet.core.logLevel = alphaTab.LogLevel.None;
    score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, quiet);
  } catch {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    if (text.includes(String.fromCharCode(0))) {
      throw new Error(`Could not read ${file.name}. Supported: Guitar Pro, MusicXML, alphaTex, plain-text tabs.`);
    }
    let parsed;
    try {
      parsed = parseAsciiTab(text);
    } catch (e) {
      throw new Error(`Could not read ${file.name}. ${(e as Error).message}`);
    }
    score = parsed.score;
    stored = new alphaTab.exporter.Gp7Exporter().export(score, parsed.settings);
    format = 'Text tab';
    note = `Rhythm estimated from note spacing: ${parsed.stats.bars} bars, ${parsed.stats.notes} notes, ${parsed.stats.tempo} BPM.`;
  }

  const title = score.title?.trim() || (dot > 0 ? file.name.slice(0, dot) : file.name);
  const entry: SongEntry = {
    id: `file-${slug(title)}-${await shortHash(bytes)}`,
    kind: 'file',
    title,
    artist: score.artist?.trim() ?? '',
    tracks: score.tracks.length,
    defaultTrack: defaultTrack(scoreInstruments(score), score.tracks.length),
    instruments: scoreInstruments(score) as Record<Instrument, number[]>,
    addedAt: new Date().toISOString(),
    format,
    originalName: file.name,
    note,
  };
  return { entry, stored };
}

// ---- the import password (§21.3) -----------------------------------------------------------

const KEY = 'woodshed.importKey';

/** The import function asked for its password. */
export class PasswordNeeded extends Error {
  /** Read by the page; class names do not survive the build's minifier. */
  readonly needPassword = true;
}

export function setImportPassword(password: string) {
  try {
    localStorage.setItem(KEY, password);
  } catch {
    // private window: asked again next time
  }
}

function importHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  try {
    const key = localStorage.getItem(KEY);
    if (key) headers['X-Woodshed-Key'] = key;
  } catch {
    // no storage: no password sent
  }
  return headers;
}

interface SongsterrReply {
  entry: Omit<SongEntry, 'addedAt'>;
  gp: string;
  extras?: SongExtras;
  track: number | null;
  problems: string[];
  unknown: number;
  error?: string;
}

/** The server fetches and converts (browsers can't read Songsterr's pages); the song is kept here. */
export async function importSongsterr(link: string) {
  const res = await fetch('/api/songsterr', {
    method: 'POST',
    headers: importHeaders(),
    body: JSON.stringify({ link }),
  });
  const body = (await res.json().catch(() => ({}))) as Partial<SongsterrReply> & { needPassword?: boolean };
  if (res.status === 401 && body.needPassword) throw new PasswordNeeded(body.error ?? 'This site needs the import password.');
  if (!res.ok || !body.entry || !body.gp) throw new Error(body.error ?? `Import failed (${res.status}).`);
  const bin = atob(body.gp);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const entry: SongEntry = { ...body.entry, addedAt: new Date().toISOString() };
  await save(entry, bytes, body.extras ?? NO_EXTRAS);
  return { entry, track: body.track ?? null, problems: body.problems ?? [], unknown: body.unknown ?? 0 };
}

// ---- your own recording (plan §20.1) -------------------------------------------------------

interface StoredRecording {
  info: OwnRecording;
  audio: Blob;
}

const readStored = (id: string) => run<StoredRecording | undefined>([RECORDINGS], 'readonly', (tx) => tx.objectStore(RECORDINGS).get(id));

export async function getRecording(id: string): Promise<OwnRecording | null> {
  return (await readStored(id))?.info ?? null;
}

export async function getRecordingAudio(id: string): Promise<Blob> {
  const stored = await readStored(id);
  if (!stored) throw new Error('This song has no recording.');
  return stored.audio;
}

export async function saveRecording(id: string, file: File): Promise<OwnRecording> {
  const info: OwnRecording = { name: file.name, type: file.type || 'audio/mpeg', size: file.size, taps: [], offsetMs: 0, addedAt: new Date().toISOString() };
  const audio = new Blob([await file.arrayBuffer()], { type: info.type });
  await run([RECORDINGS], 'readwrite', (tx) => {
    tx.objectStore(RECORDINGS).put({ info, audio } satisfies StoredRecording, id);
  });
  return info;
}

export async function saveRecordingSync(id: string, sync: Pick<OwnRecording, 'taps' | 'offsetMs'>): Promise<OwnRecording> {
  const stored = await readStored(id);
  if (!stored) throw new Error('This song has no recording.');
  const info = { ...stored.info, taps: sync.taps, offsetMs: sync.offsetMs };
  await run([RECORDINGS], 'readwrite', (tx) => {
    tx.objectStore(RECORDINGS).put({ ...stored, info }, id);
  });
  return info;
}

export async function deleteRecording(id: string): Promise<{ ok: true }> {
  await run([RECORDINGS], 'readwrite', (tx) => {
    tx.objectStore(RECORDINGS).delete(id);
  });
  return { ok: true };
}
