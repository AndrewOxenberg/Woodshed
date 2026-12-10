import { sharedOn } from './shared/config.ts';
// Library access. Plan §12.1 (local API on disk) and §14.1 (in the browser, hosted build).

export type Instrument = 'guitar' | 'bass' | 'drums' | 'other';

export interface SongEntry {
  id: string;
  kind: 'songsterr' | 'file';
  title: string;
  artist: string;
  tracks: number;
  defaultTrack: number;
  /** Track numbers by instrument. Plan §13.4. */
  instruments: Record<Instrument, number[]>;
  addedAt: string;
  format: string;
  link?: string;
  revisionId?: number;
  originalName?: string;
  note?: string;
  /** Shared library: who added it (§22.3). */
  addedBy?: string;
}

/** A YouTube recording synced to the song. Plan §18.1. */
export interface Recording {
  videoId: string;
  /** null: the original full mix. */
  feature: 'backing' | 'solo' | 'playthrough' | 'alternative' | null;
  /** Backing: the tracks left out. Solo: the tracks kept. */
  tracks: number[] | null;
  /** Seconds at which each bar starts, in playing order. */
  points: number[];
}

/** What the chords view and the recordings need beside the tab. Plan §16.2, §18. */
export interface SongExtras {
  /** Songsterr's own chord sheet, ChordPro text. */
  chordpro: string | null;
  /** Which lyric syllables start a line or verse, per track. */
  lyricLines: Record<number, { starts: number[]; stanzas: number[] }>;
  /** Missing on songs saved in the browser before §18. */
  videos?: Recording[];
}

export const NO_EXTRAS: SongExtras = { chordpro: null, lyricLines: {}, videos: [] };

/** Your own recording of a song, and how it lines up with the tab. Plan §20. */
export interface OwnRecording {
  name: string;
  type: string;
  size: number;
  /** "Pass n of the song starts this many ms into the recording", from tapping. */
  taps: { pass: number; ms: number }[];
  /** Nudge, added to every point. */
  offsetMs: number;
  addedAt: string;
}

export const MAX_RECORDING = 60 * 1024 * 1024;

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

/** The local library API on disk, for npm run dev. */
const local = {
  listSongs: () => fetch('/api/library').then((r) => json<SongEntry[]>(r)),
  getSong: (id: string) => fetch(`/api/library/${id}`).then((r) => json<SongEntry>(r)),
  async getScore(id: string): Promise<Uint8Array> {
    const res = await fetch(`/api/library/${id}/score`);
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? 'Could not load the tab.');
    return new Uint8Array(await res.arrayBuffer());
  },
  getExtras: (id: string) => fetch(`/api/library/${id}/extras`).then((r) => json<SongExtras>(r)),
  getRecording: (id: string) => fetch(`/api/library/${id}/recording`).then((r) => json<OwnRecording | null>(r)),
  async getRecordingAudio(id: string): Promise<Blob> {
    const res = await fetch(`/api/library/${id}/recording/audio`);
    if (!res.ok) throw new Error('Could not load the recording.');
    return res.blob();
  },
  saveRecording: (id: string, file: File) =>
    fetch(`/api/library/${id}/recording?name=${encodeURIComponent(file.name)}`, { method: 'PUT', body: file }).then((r) => json<OwnRecording>(r)),
  saveRecordingSync: (id: string, sync: Pick<OwnRecording, 'taps' | 'offsetMs'>) =>
    fetch(`/api/library/${id}/recording/sync`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sync) })
      .then((r) => json<OwnRecording>(r)),
  deleteRecording: (id: string) => fetch(`/api/library/${id}/recording`, { method: 'DELETE' }).then((r) => json<{ ok: true }>(r)),
  saveVideos: (id: string, videos: Recording[]) =>
    fetch(`/api/library/${id}/videos`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(videos) })
      .then((r) => json<SongExtras>(r)),
  uploadFile: (file: File) =>
    fetch(`/api/library/files?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file })
      .then((r) => json<{ entry: SongEntry }>(r)),
  importSongsterr: (link: string) =>
    fetch('/api/library/songsterr', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ link }) })
      .then((r) => json<{ entry: SongEntry; track: number | null; problems: string[]; unknown: number }>(r)),
  deleteSong: (id: string) => fetch(`/api/library/${id}`, { method: 'DELETE' }).then((r) => json<{ ok: true }>(r)),
};

// The hosted build keeps its library in the browser (plan §14.1), or in the shared library when
// that is switched on (§22.1); loaded only there.
const browser = () => (sharedOn ? import('./library/sharedStore.ts') : import('./library/browserStore.ts'));
const hosted = !import.meta.env.DEV;

/** Where songs are kept: the shared library, this browser (hosted build) or library/ on disk (npm run dev). */
export const libraryWhere: 'shared' | 'browser' | 'disk' = !hosted ? 'disk' : sharedOn ? 'shared' : 'browser';

export const listSongs = () => (hosted ? browser().then((b) => b.listSongs()) : local.listSongs());
export const getSong = (id: string) => (hosted ? browser().then((b) => b.getSong(id)) : local.getSong(id));
export const getScore = (id: string) => (hosted ? browser().then((b) => b.getScore(id)) : local.getScore(id));
export const getExtras = (id: string): Promise<SongExtras> =>
  (hosted ? browser().then((b) => b.getExtras(id)) : local.getExtras(id)).catch(() => NO_EXTRAS);
export const getRecording = (id: string): Promise<OwnRecording | null> =>
  (hosted ? browser().then((b) => b.getRecording(id)) : local.getRecording(id)).catch(() => null);
export const getRecordingAudio = (id: string) => (hosted ? browser().then((b) => b.getRecordingAudio(id)) : local.getRecordingAudio(id));
export const saveRecording = (id: string, file: File) => {
  if (file.size > MAX_RECORDING) return Promise.reject(new Error('That file is too large (60 MB limit).'));
  return hosted ? browser().then((b) => b.saveRecording(id, file)) : local.saveRecording(id, file);
};
export const saveRecordingSync = (id: string, sync: Pick<OwnRecording, 'taps' | 'offsetMs'>) =>
  (hosted ? browser().then((b) => b.saveRecordingSync(id, sync)) : local.saveRecordingSync(id, sync));
export const deleteRecording = (id: string) => (hosted ? browser().then((b) => b.deleteRecording(id)) : local.deleteRecording(id));
/** An uploaded tab's YouTube video, replacing the last ([] removes it). Plan §25. */
export const saveVideos = (id: string, videos: Recording[]): Promise<SongExtras> =>
  (hosted ? browser().then((b) => b.saveVideos(id, videos)) : local.saveVideos(id, videos));
export const uploadFile = (file: File) => (hosted ? browser().then((b) => b.uploadFile(file)) : local.uploadFile(file));
export const importSongsterr = (link: string) =>
  (hosted ? browser().then((b) => b.importSongsterr(link)) : local.importSongsterr(link));
export const deleteSong = (id: string) => (hosted ? browser().then((b) => b.deleteSong(id)) : local.deleteSong(id));

/**
 * The track a song opens on: the one last used, unless that was drums and drums were not asked
 * for, then the song's default (its most popular guitar track). Plan §19.3.
 */
export function openingTrack(song: SongEntry, remembered: number | undefined, wantDrums = false): number {
  if (remembered === undefined || remembered < 0 || remembered >= song.tracks) return song.defaultTrack;
  if (!wantDrums && song.instruments.drums.includes(remembered)) return song.defaultTrack;
  return remembered;
}

/** The hosted copy's import function asked for its password (§21.3). */
export const isPasswordNeeded = (e: unknown) => !!(e as { needPassword?: boolean } | null)?.needPassword;
export const setImportPassword = (password: string) => import('./library/browserStore.ts').then((b) => b.setImportPassword(password));

/** Shared library only (§22.3). */
export const reportSong = (id: string, reason: string) => import('./library/sharedStore.ts').then((s) => s.reportSong(id, reason));
export const addsLeft = () => (sharedOn ? import('./library/sharedStore.ts').then((s) => s.addsLeft()) : Promise.resolve(null));
