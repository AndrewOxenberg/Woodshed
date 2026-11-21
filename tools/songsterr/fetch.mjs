// Fetch a Songsterr tab by link and save the raw data. Plan §11.
import { mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { popularTrack, trackForLink } from '../instruments.mjs';

const CDN = 'https://dqsljvtekg760.cloudfront.net';
const ORIGIN = 'https://www.songsterr.com';
const CLIENT = 'woodshed-importer/0.1';
const PAUSE_MS = 300; // §11.2: one request at a time, with a pause

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** §11.1: song id, optional track index, optional revision id. */
export function parseLink(link) {
  let url;
  try {
    url = new URL(link);
  } catch {
    throw new Error(`Not a URL: ${link}`);
  }
  if (!/(^|\.)songsterr\.com$/.test(url.hostname)) {
    throw new Error(`Not a Songsterr link: ${url.hostname}`);
  }
  const m = url.pathname.match(/-s(\d+)(?:t(\d+))?(?:\/r(\d+))?\/?$/);
  if (!m) throw new Error(`No song id in link: ${url.pathname}`);
  return {
    songId: Number(m[1]),
    trackIndex: m[2] !== undefined ? Number(m[2]) : null,
    revisionId: m[3] !== undefined ? Number(m[3]) : null,
    // "-bass-tab-" and "-drum-tab-" links mean that instrument's track. Plan §13.4.
    kind: /-bass-tab-s\d+/.test(url.pathname) ? 'bass' : /-drum-tab-s\d+/.test(url.pathname) ? 'drums' : null,
    pageUrl: `${url.origin}${url.pathname}`,
  };
}

/** Songsterr said "too many requests" to every try (plan §24). */
export const TOO_MANY =
  "Songsterr is turning away requests from this site's server right now. Try again in a few minutes.";

/** Longest Retry-After honoured, so a retry still fits in the function's time (§24.2). */
const MAX_RETRY_WAIT_MS = 4000;

/**
 * GET with two retries on 429 or 503: wait what Retry-After says (capped at 4 s), else 1 s
 * then 2 s. Songsterr limits the hosted site's servers (§24.1). fetchImpl and wait are for tests.
 */
export async function getWithRetry(url, kind, { fetchImpl = fetch, wait = sleep, retries = 2 } = {}) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetchImpl(url, { headers: { 'User-Agent': CLIENT } });
    if (res.ok) return res;
    const busy = res.status === 429 || res.status === 503;
    if (!busy || attempt >= retries) {
      if (res.status === 429) throw Object.assign(new Error(TOO_MANY), { status: 429, kind });
      throw Object.assign(new Error(`${kind}: HTTP ${res.status} for ${url}`), { status: res.status, kind });
    }
    const header = Number(res.headers?.get?.('retry-after'));
    const ms = Number.isFinite(header) && header > 0 ? Math.min(header * 1000, MAX_RETRY_WAIT_MS) : 1000 * (attempt + 1);
    await wait(ms);
  }
}

const get = (url, kind) => getWithRetry(url, kind);

/**
 * Songsterr's page adds isDrums, isGuitar, isBassGuitar and isPiano to every track; its JSON API
 * does not. They follow from the General MIDI number on every saved track (§24.1): 1024 drums,
 * 24 to 31 guitar, 32 to 39 bass, 0 to 7 piano. Fills them in where missing.
 */
export function withTrackKinds(meta) {
  if (!Array.isArray(meta?.tracks)) return meta;
  const tracks = meta.tracks.map((t) => {
    const id = t.instrumentId;
    if (!Number.isInteger(id)) return t;
    return {
      ...t,
      isDrums: t.isDrums ?? id === 1024,
      isGuitar: t.isGuitar ?? (id >= 24 && id <= 31),
      isBassGuitar: t.isBassGuitar ?? (id >= 32 && id <= 39),
      isPiano: t.isPiano ?? (id >= 0 && id <= 7),
    };
  });
  return { ...meta, tracks };
}

/**
 * The song's data: Songsterr's JSON API first (one small request; the server-rendered page is
 * what got 429 on the hosted site, §24), the page only if the API fails.
 * Returns { cur, allowedByLicense } where allowedByLicense is known only from the page.
 */
async function songData(parsed, log) {
  const api = `${ORIGIN}/api/meta/${parsed.songId}${parsed.revisionId ? `/${parsed.revisionId}` : ''}`;
  log(`Fetching song data for song ${parsed.songId}...`);
  try {
    const cur = await (await get(api, 'song data')).json();
    if (cur?.songId && cur?.revisionId && Array.isArray(cur?.tracks)) return { cur: withTrackKinds(cur), allowedByLicense: undefined };
    log('  song data API answered without the song; trying the page');
  } catch (e) {
    log(`  song data API failed (${e.message}); trying the page`);
  }
  let html;
  try {
    html = await (await get(parsed.pageUrl, 'page')).text();
  } catch (e) {
    throw e.status === 429 ? new Error(TOO_MANY) : e;
  }
  const state = readState(html);
  return { cur: state?.meta?.current, allowedByLicense: state?.meta?.allowedByLicense };
}

function readState(html) {
  const m = html.match(/<script id="state" type="application\/json">([\s\S]*?)<\/script>/);
  if (!m) throw new Error('Page has no state block. Songsterr may have changed its page format.');
  return JSON.parse(m[1]);
}

const exists = (p) => access(p).then(() => true, () => false);

// Songsterr's chord sheets (plan §16.1): ChordPro text, the same file from any of these.
const CHORDPRO_HOSTS = [
  'https://chordpro1.songsterr.com',
  'https://chordpro2.songsterr.com',
  'https://chordpro3.songsterr.com',
  `${ORIGIN}/cdn/chordpro`,
];

/**
 * Save the song's chord sheet as chords.chordpro, with chords.json describing it.
 * A failure is logged and left for the next import to retry; it never fails the import.
 */
async function fetchChordSheet(songId, dir, log) {
  try {
    await sleep(PAUSE_MS);
    const res = await fetch(`${ORIGIN}/api/chords/${songId}`, { headers: { 'User-Agent': CLIENT } });
    if (res.status === 404) {
      // Songsterr has no sheet for this song: remember that, so re-imports don't ask again.
      await writeFile(join(dir, 'chords.json'), JSON.stringify({ songId, none: true }, null, 2));
      return;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const info = await res.json();
    if (!info?.chordpro || !info?.chordsRevisionId) throw new Error('no sheet named in the reply');
    const path = `${songId}/${info.chordsRevisionId}/${info.chordpro}.chordpro`;
    for (const host of CHORDPRO_HOSTS) {
      await sleep(PAUSE_MS);
      try {
        // Served gzip-compressed; fetch unpacks it.
        const text = await (await get(`${host}/${path}`, 'chord sheet')).text();
        if (!text.trim() || text.includes(String.fromCharCode(0))) continue;
        await writeFile(join(dir, 'chords.chordpro'), text);
        await writeFile(join(dir, 'chords.json'), JSON.stringify({
          songId, chordsRevisionId: info.chordsRevisionId, chordpro: info.chordpro, fetchedAt: new Date().toISOString(),
        }, null, 2));
        log(`  chord sheet: revision ${info.chordsRevisionId} (${text.length} characters)`);
        return;
      } catch {
        // try the next host
      }
    }
    throw new Error('no host served it');
  } catch (e) {
    log(`  chord sheet skipped: ${e.message}`);
  }
}

/** A song saved before chord sheets were imported gets its sheet now (one extra request). */
export async function ensureChordSheet(dir, log = () => {}) {
  const meta = JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8'));
  if (!meta.hasChords || (await exists(join(dir, 'chords.chordpro'))) || (await exists(join(dir, 'chords.json')))) return;
  log('Fetching the chord sheet this saved song is missing...');
  await fetchChordSheet(meta.songId, dir, log);
}

/** Songsterr's chord sheet for a saved song, or null. */
export async function readChordSheet(dir) {
  try {
    return await readFile(join(dir, 'chords.chordpro'), 'utf8');
  } catch {
    return null;
  }
}

/**
 * Fetch everything for one link into library/songsterr/<songId>-r<revisionId>/.
 * Skips the network if that revision is already saved.
 */
export async function fetchSong(link, libraryRoot, log = console.log) {
  const parsed = parseLink(link);

  // A saved revision named in the link needs no request at all.
  if (parsed.revisionId) {
    const dir = join(libraryRoot, 'songsterr', `${parsed.songId}-r${parsed.revisionId}`);
    if (await exists(join(dir, 'source.json'))) {
      log(`Already saved: ${dir}`);
      await ensureChordSheet(dir, log);
      return { dir, parsed, cached: true };
    }
  }

  const { cur, allowedByLicense } = await songData(parsed, log);
  if (!cur?.songId || !cur?.revisionId || !cur?.image || !Array.isArray(cur?.tracks)) {
    throw new Error('Song data is missing songId, revisionId, image or tracks.');
  }
  if (cur.songId !== parsed.songId) {
    throw new Error(`Songsterr sent song ${cur.songId}, link said ${parsed.songId}.`);
  }
  if (parsed.revisionId && cur.revisionId !== parsed.revisionId) {
    throw new Error(`Songsterr sent revision ${cur.revisionId}, link asked for ${parsed.revisionId}.`);
  }

  const dir = join(libraryRoot, 'songsterr', `${cur.songId}-r${cur.revisionId}`);
  if (await exists(join(dir, 'source.json'))) {
    log(`Already saved: ${dir}`);
    await ensureChordSheet(dir, log);
    return { dir, parsed, cached: true };
  }
  await mkdir(join(dir, 'tracks'), { recursive: true });

  // allowedByLicense is only on the page; the API path leaves it out rather than guess.
  const meta = allowedByLicense === undefined ? cur : { ...cur, allowedByLicense };
  await writeFile(join(dir, 'meta.json'), JSON.stringify(meta, null, 2));

  for (let i = 0; i < cur.tracks.length; i++) {
    await sleep(PAUSE_MS);
    const url = `${CDN}/${cur.songId}/${cur.revisionId}/${cur.image}/${i}.json`;
    const body = await (await get(url, `track ${i}`)).text();
    JSON.parse(body); // refuse to save a non-JSON body
    await writeFile(join(dir, 'tracks', `${i}.json`), body);
    log(`  track ${i}: ${cur.tracks[i].name ?? cur.tracks[i].instrument} (${body.length} bytes)`);
  }

  await sleep(PAUSE_MS);
  try {
    const vp = await get(`${ORIGIN}/api/video-points/${cur.songId}/${cur.revisionId}/list`, 'video points');
    await writeFile(join(dir, 'video-points.json'), await vp.text());
  } catch (e) {
    log(`  video points skipped: ${e.message}`);
  }
  if (cur.hasChords) await fetchChordSheet(cur.songId, dir, log);

  // Written last: its presence means the folder is complete.
  await writeFile(
    join(dir, 'source.json'),
    JSON.stringify(
      {
        link,
        songId: cur.songId,
        revisionId: cur.revisionId,
        linkedTrack: trackForLink(parsed, cur) ?? popularTrack(cur),
        title: cur.title,
        artist: cur.artist,
        fetchedAt: new Date().toISOString(),
        client: CLIENT,
      },
      null,
      2,
    ),
  );
  return { dir, parsed, cached: false };
}

export async function readSaved(dir) {
  const source = JSON.parse(await readFile(join(dir, 'source.json'), 'utf8'));
  const meta = JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8'));
  const tracks = [];
  for (let i = 0; i < meta.tracks.length; i++) {
    tracks.push(JSON.parse(await readFile(join(dir, 'tracks', `${i}.json`), 'utf8')));
  }
  return { source, meta, tracks };
}
