// Reading Songsterr songs already saved in library/songsterr/. Plan §11, §26.
// Woodshed no longer fetches anything from Songsterr (§26); these only read what was saved.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** §11.1: song id, optional track index, optional revision id, from a saved song's link. */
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

/** Songsterr's chord sheet for a saved song, or null. */
export async function readChordSheet(dir) {
  try {
    return await readFile(join(dir, 'chords.chordpro'), 'utf8');
  } catch {
    return null;
  }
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
