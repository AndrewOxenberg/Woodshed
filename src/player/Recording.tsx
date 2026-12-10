// Playing along with the song's YouTube recordings (plan §18) or your own recording (§20).
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { getRecordingAudio, saveVideos, type OwnRecording, type Recording } from '../api.ts';
import { referenceTimes } from '../lib/sync.ts';
import { parseBarTimes, youtubeId } from '../lib/video.ts';
import { encodeWav } from '../lib/audio.ts';
import { getPrefs, setSongPrefs } from '../prefs.ts';
import type { Engine, TrackState } from './engine.ts';
import { Panel } from './panels.tsx';
import { loadYouTube, youTubeError, type YTPlayer } from './youtube.ts';

/** At most this many other uploads of the full mix are offered, for when one is blocked. */
const MAX_ALTERNATIVES = 3;

/** The original full mix first, then its other uploads: what plays by default (§19.4). */
export function fullMixes(videos: Recording[]): Recording[] {
  return [...videos.filter((v) => v.feature === null), ...videos.filter((v) => v.feature === 'alternative')];
}

/** The recordings worth offering, in the order the panel lists them. */
export function offered(videos: Recording[]): Recording[] {
  const order = { null: 0, backing: 1, solo: 2, playthrough: 3, alternative: 4 } as const;
  const sorted = [...videos].sort((a, b) => order[a.feature ?? 'null'] - order[b.feature ?? 'null']);
  let alternatives = 0;
  return sorted.filter((v) => v.feature !== 'alternative' || alternatives++ < MAX_ALTERNATIVES);
}

export function recordingLabel(v: Recording, tracks: TrackState[], all: Recording[]): string {
  const names = (v.tracks ?? []).map((i) => tracks[i]?.name).filter(Boolean).join(', ');
  switch (v.feature) {
    case null: return 'Full mix';
    case 'backing': return names ? `Backing, without ${names}` : 'Backing track';
    case 'solo': return names ? `Only ${names}` : 'Solo';
    case 'playthrough': return 'Playthrough';
    default: {
      const n = all.filter((x) => x.feature === 'alternative').indexOf(v) + 2;
      return `Full mix, upload ${n}`;
    }
  }
}

/** The value of the song's `video` setting that means your own recording (§20). */
export const OWN = 'own';

/** What the panel does with your own recording; PlayerPage owns the state. */
export interface OwnControls {
  info: OwnRecording | null;
  busy: string | null;
  error: string | null;
  tapping: boolean;
  /** Where the timing between taps comes from. */
  reference: 'songsterr' | 'tab';
  add: (file: File) => void;
  remove: () => void;
  startTapping: () => void;
  stopTapping: () => void;
  tap: () => void;
  nudge: (ms: number) => void;
  clearTaps: () => void;
}

/**
 * An uploaded tab's YouTube video (§25.2): a link and, if known, when each bar starts in it. Without
 * times the tab's own timeline from 0 s is used. One video per tab; saving replaces it.
 */
function AttachVideo({ engine, songId, videos, onSaved }: {
  engine: Engine; songId: string; videos: Recording[]; onSaved: (videos: Recording[]) => void;
}) {
  const state = useSyncExternalStore(engine.subscribe, engine.getState);
  const [link, setLink] = useState('');
  const [times, setTimes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attached = videos[0] ?? null;
  const entered = times.split(/[\s,;]+/).filter(Boolean).length;
  const store = (next: Recording[], pick: string | null) => {
    setBusy(true);
    setError(null);
    saveVideos(songId, next)
      .then((extras) => {
        onSaved(extras.videos ?? []);
        setSongPrefs(songId, pick ? { video: pick, lastVideo: pick } : { video: undefined, lastVideo: undefined });
        if (pick) { setLink(''); setTimes(''); }
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    const videoId = youtubeId(link);
    if (!videoId) return setError('That is not a YouTube link (or an 11-character video id).');
    let points: number[];
    try {
      points = parseBarTimes(times);
    } catch (err) {
      return setError((err as Error).message);
    }
    if (!points.length) points = referenceTimes(engine.passes().map((p) => p.seconds), null);
    store([{ videoId, feature: null, tracks: null, points }], videoId);
  };
  return (
    <form className="own" onSubmit={save}>
      <hr />
      <h3>YouTube video</h3>
      {attached ? (
        <div className="own-row">
          <span className="hint">Attached: youtu.be/{attached.videoId}, {attached.points.length} bar times.</span>
          <button type="button" className="btn" disabled={busy} onClick={() => store([], null)}>Remove</button>
        </div>
      ) : (
        <p className="hint">Play this tab along with a video of it. Paste its link; the times line it up bar by bar.</p>
      )}
      <label className="field">
        <span>{attached ? 'Replace with another link' : 'YouTube link'}</span>
        <input type="url" inputMode="url" placeholder="https://www.youtube.com/watch?v=…" value={link}
          onChange={(e) => { setLink(e.target.value); setError(null); }} disabled={busy} />
      </label>
      <label className="field">
        <span>Bar start times, seconds (optional)<output>{entered ? `${entered} of ${state.passCount} bars` : ''}</output></span>
        <textarea rows={3} placeholder="0.24 2.81 5.29 …   Empty: the tab's own tempo from 0 s" value={times}
          onChange={(e) => { setTimes(e.target.value); setError(null); }} disabled={busy} />
      </label>
      <div className="own-row">
        <button type="submit" className="btn btn-primary" disabled={busy || !link.trim()}>{busy ? 'Saving…' : 'Save video'}</button>
      </div>
      {error && <p className="note note-error" role="alert">{error}</p>}
    </form>
  );
}

export function RecordingPanel({ engine, songId, videos, current, own, attach, onClose }: {
  engine: Engine; songId: string; videos: Recording[]; current: string | null; own: OwnControls;
  /** Set when this song's video can be changed here (an uploaded tab, and the admin on the shared library). */
  attach: ((videos: Recording[]) => void) | null;
  onClose: () => void;
}) {
  const state = useSyncExternalStore(engine.subscribe, engine.getState);
  const chosen = current;
  const list = offered(videos);
  const file = useRef<HTMLInputElement>(null);
  const pick = (videoId: string | null) => setSongPrefs(songId, videoId ? { video: videoId, lastVideo: videoId } : { video: null });
  const info = own.info;
  const taps = info?.taps.length ?? 0;
  return (
    <Panel title="Recording" onClose={onClose}>
      <p className="hint">Play along with a recording instead of the synth. The tab follows it bar by bar.</p>
      <fieldset className="choices" aria-label="What plays">
        <label className="check">
          <input type="radio" name="recording" checked={!chosen} onChange={() => pick(null)} />
          <span>Synth (the tab's own sound)</span>
        </label>
        {info && (
          <label className="check">
            <input type="radio" name="recording" checked={chosen === OWN} onChange={() => pick(OWN)} />
            <span>Your recording: {info.name}</span>
          </label>
        )}
        {list.map((v) => (
          <label className="check" key={v.videoId + (v.feature ?? '')}>
            <input type="radio" name="recording" checked={chosen === v.videoId} onChange={() => pick(v.videoId)} />
            <span>{recordingLabel(v, state.tracks, videos)} <span className="hint">(YouTube)</span></span>
          </label>
        ))}
      </fieldset>
      {chosen && chosen !== OWN && (
        <p className="note">
          A YouTube video plays in YouTube's speed steps (25% to 175%) and can't change pitch. The track sliders, count-in,
          metronome and "shift the sound" change only the synth. V switches back and forth.
        </p>
      )}
      {attach && <AttachVideo engine={engine} songId={songId} videos={videos} onSaved={attach} />}

      <hr />
      <div className="own">
        <h3>Your recording</h3>
        <input ref={file} type="file" hidden accept="audio/*,.mp3,.m4a,.aac,.wav,.ogg,.flac"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) own.add(f); e.target.value = ''; }} />
        {!info && <p className="hint">Add an audio file of the song (MP3, M4A, WAV, OGG or FLAC, up to 60 MB): any speed, and "shift the sound" moves its pitch too.</p>}
        <div className="own-row">
          <button type="button" className="btn" disabled={!!own.busy} onClick={() => file.current?.click()}>{info ? 'Replace file' : 'Add an audio file'}</button>
          {info && <button type="button" className="btn" disabled={!!own.busy} onClick={own.remove}>Remove</button>}
        </div>
        {own.busy && <p className="hint" role="status">{own.busy}</p>}
        {own.error && <p className="note note-error" role="alert">{own.error}</p>}
        {info && chosen === OWN && (
          <div className="own-sync">
            <p className="hint">
              {taps ? `Lined up from ${taps} tapped ${taps === 1 ? 'bar' : 'bars'}` : 'Not lined up yet.'}{' '}
              {own.reference === 'songsterr'
                ? 'One tap on bar 1 is usually enough: the rest follows Songsterr\'s timing for this song.'
                : 'Tap every few bars: between taps the tab\'s own tempo fills in.'}
            </p>
            {own.tapping ? (
              <div className="own-row">
                <button type="button" className="btn btn-primary tap-btn" onClick={own.tap}>Tap (T)</button>
                <button type="button" className="btn" onClick={own.stopTapping}>Done</button>
              </div>
            ) : (
              <div className="own-row">
                <button type="button" className="btn btn-primary" onClick={own.startTapping}>{taps ? 'Tap again from bar 1' : 'Sync: start tapping'}</button>
                <button type="button" className="btn" disabled={!taps && !info.offsetMs} onClick={own.clearTaps}>Clear</button>
              </div>
            )}
            {own.tapping && <p className="hint">The recording plays from the start. Press T (or Tap) on the first beat of every bar, starting with bar 1, for as long as you like.</p>}
            <div className="own-row">
              <span className="hint">Nudge</span>
              <button type="button" className="step-sm" aria-label="Recording 10 ms earlier" onClick={() => own.nudge(-10)}>−</button>
              <output className="hint">{info.offsetMs > 0 ? '+' : ''}{info.offsetMs} ms</output>
              <button type="button" className="step-sm" aria-label="Recording 10 ms later" onClick={() => own.nudge(10)}>+</button>
            </div>
          </div>
        )}
      </div>
    </Panel>
  );
}

/**
 * A copy of the audio, resampled so its pitch moves by `semitones` (and its tempo with it, by the
 * same factor; the player stretches the tempo back). Plan §20.2.
 */
async function pitchedCopy(blob: Blob, semitones: number): Promise<{ url: string; factor: number }> {
  if (!semitones) return { url: URL.createObjectURL(blob), factor: 1 };
  const factor = 2 ** (semitones / 12);
  const ctx = new AudioContext();
  let decoded: AudioBuffer;
  try {
    decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
  } finally {
    void ctx.close();
  }
  const frames = Math.ceil(decoded.length / factor);
  const offline = new OfflineAudioContext(2, frames, decoded.sampleRate);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.playbackRate.value = factor;
  source.connect(offline.destination);
  source.start();
  const out = await offline.startRendering();
  const left = out.getChannelData(0);
  const right = out.numberOfChannels > 1 ? out.getChannelData(1) : left;
  const interleaved = new Float32Array(frames * 2);
  for (let i = 0; i < frames; i++) {
    interleaved[i * 2] = left[i];
    interleaved[i * 2 + 1] = right[i];
  }
  const wav = encodeWav(interleaved, out.sampleRate);
  return { url: URL.createObjectURL(new Blob([wav as BlobPart], { type: 'audio/wav' })), factor };
}

/**
 * Your own recording, played by an <audio> element behind the same handler as the videos.
 * Any speed (the browser keeps the pitch while stretching), and "shift the sound" moves its pitch.
 */
export function OwnAudioBox({ engine, songId, info, points, pitch, clock, onClose }: {
  engine: Engine; songId: string; info: OwnRecording; points: number[]; pitch: number;
  /** Filled with a function reading the recording's own time, in ms, for tapping. */
  clock: React.MutableRefObject<(() => number) | null>;
  onClose: () => void;
}) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const factor = useRef(1);
  const speed = useRef(1);
  const blob = useRef<Blob | null>(null);
  const [status, setStatus] = useState<string | null>('Loading your recording…');
  const [error, setError] = useState<string | null>(null);
  const attached = useRef(false);
  const latestPoints = useRef(points);
  latestPoints.current = points;

  // The element, the handler, and the clock. Once per recording.
  useEffect(() => {
    let alive = true;
    const el = new Audio();
    el.preload = 'auto';
    el.preservesPitch = true;
    audio.current = el;
    let timer = 0;
    const handler = {
      get backingTrackDuration() { return (el.duration || 0) * factor.current * 1000; },
      get playbackRate() { return speed.current; },
      set playbackRate(v: number) { speed.current = v; el.playbackRate = v / factor.current; },
      get masterVolume() { return el.volume; },
      set masterVolume(v: number) { el.volume = Math.min(1, Math.max(0, v)); },
      seekTo(ms: number) { if (Number.isFinite(ms)) el.currentTime = Math.max(0, ms / 1000 / factor.current); },
      play() { void el.play().catch(() => engine.pause()); },
      pause() { el.pause(); },
    };
    clock.current = () => el.currentTime * factor.current * 1000;
    // Dev only, like window.__video: lets the checks in plan §20.6 read the recording's clock.
    if (import.meta.env.DEV) (window as unknown as { __ownAudio?: HTMLAudioElement; __ownFactor?: () => number }).__ownAudio = el;
    if (import.meta.env.DEV) (window as unknown as { __ownFactor?: () => number }).__ownFactor = () => factor.current;
    el.addEventListener('ended', () => engine.getState().playing && engine.pause());
    el.addEventListener('error', () => alive && setError('This file could not be played in this browser.'));
    getRecordingAudio(songId).then(async (b) => {
      if (!alive) return;
      blob.current = b;
      const { url, factor: f } = await pitchedCopy(b, pitch);
      if (!alive) return URL.revokeObjectURL(url);
      factor.current = f;
      el.src = url;
      el.addEventListener('loadedmetadata', () => {
        if (!alive || attached.current) return;
        attached.current = true;
        engine.useRecording(latestPoints.current, handler, null);
        timer = window.setInterval(() => engine.mediaTime(el.currentTime * factor.current * 1000), 50);
        setStatus(null);
      }, { once: true });
    }).catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
      window.clearInterval(timer);
      clock.current = null;
      el.pause();
      if (el.src) URL.revokeObjectURL(el.src);
      try {
        engine.useRecording(null, null);
      } catch {
        // the page is going anyway
      }
      attached.current = false;
    };
    // Pitch changes are handled below without starting over.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, songId, info.name, info.addedAt]);

  // A new pitch: make the copy for it and carry on from the same place.
  const firstPitch = useRef(pitch);
  useEffect(() => {
    if (pitch === firstPitch.current && factor.current === 2 ** (pitch / 12)) return;
    const el = audio.current;
    const b = blob.current;
    if (!el || !b) return;
    let alive = true;
    const at = el.currentTime * factor.current;
    const wasPlaying = !el.paused;
    el.pause();
    setStatus('Shifting the pitch…');
    pitchedCopy(b, pitch).then(({ url, factor: f }) => {
      if (!alive) return URL.revokeObjectURL(url);
      const old = el.src;
      factor.current = f;
      el.src = url;
      el.addEventListener('loadedmetadata', () => {
        el.currentTime = at / f;
        el.playbackRate = speed.current / f;
        if (wasPlaying) void el.play();
        setStatus(null);
      }, { once: true });
      URL.revokeObjectURL(old);
    }).catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [pitch]);

  // New taps or nudges: new sync points, live.
  useEffect(() => {
    if (attached.current) engine.updateRecordingPoints(points);
  }, [engine, points]);

  return (
    <aside className="video-box own-box" aria-label={`Your recording: ${info.name}`}>
      <div className="video-head">
        <span className="video-label">Your recording · {info.name}</span>
        <button type="button" className="video-close" aria-label="Back to the synth" title="Back to the synth (V)" onClick={onClose}>×</button>
      </div>
      <p className="own-status" role="status">
        {error ?? status ?? (info.taps.length ? `Lined up · ${Math.round(speed.current * 100)}%${pitch ? ` · ${pitch > 0 ? '+' : ''}${pitch} semitones` : ''}` : 'Not lined up yet: Recording → Sync')}
      </p>
    </aside>
  );
}

/** Taps saved a moment after the last change, not on every press. */
export function saveSoon(fn: () => void, ms = 600) {
  const g = globalThis as unknown as { __ownSave?: number };
  window.clearTimeout(g.__ownSave);
  g.__ownSave = window.setTimeout(fn, ms);
}

export const lastChoice = (songId: string) => getPrefs().songs[songId]?.lastVideo;

/**
 * The YouTube player, bottom left, and the handler that lets alphaTab drive it (§18.2).
 * Mounted per video; unmounting hands playback back to the synth.
 */
export function VideoBox({ engine, recording, label, onClose, onFail }: {
  engine: Engine; recording: Recording; label: string; onClose: () => void;
  /** Set when this video plays by default: a video YouTube refuses is skipped for the next upload. */
  onFail?: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  // A click on the video moves keyboard focus into YouTube's frame, where Space, V and the other
  // shortcuts never reach the page. Its own keys are off (disablekb), so take focus straight back.
  useEffect(() => {
    const onBlur = () => setTimeout(() => {
      const active = document.activeElement as HTMLElement | null;
      if (active?.tagName === 'IFRAME' && host.current?.contains(active)) {
        active.blur();
        window.focus();
      }
    }, 0);
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, []);

  useEffect(() => {
    let alive = true;
    let player: YTPlayer | null = null;
    let timer = 0;
    // YouTube starts playing on a seek; after a seek made while paused, its play events are ours to undo.
    let quietUntil = 0;
    loadYouTube().then((YT) => {
      if (!alive || !host.current) return;
      const el = document.createElement('div');
      host.current.appendChild(el);
      player = new YT.Player(el, {
        host: 'https://www.youtube-nocookie.com',
        videoId: recording.videoId,
        width: '100%',
        height: '100%',
        playerVars: { playsinline: 1, rel: 0, controls: 1, disablekb: 1, origin: location.origin },
        events: {
          onReady: ({ target }) => {
            if (!alive) return;
            const p = target;
            engine.useRecording(recording.points, {
              get backingTrackDuration() { return p.getDuration() * 1000; },
              get playbackRate() { return p.getPlaybackRate(); },
              set playbackRate(v: number) { p.setPlaybackRate(v); },
              get masterVolume() { return p.getVolume() / 100; },
              set masterVolume(v: number) { p.setVolume(Math.round(v * 100)); },
              seekTo(ms: number) {
                const playing = engine.getState().playing;
                p.seekTo(ms / 1000, true);
                if (!playing) {
                  quietUntil = performance.now() + 1500;
                  p.pauseVideo();
                }
              },
              play() { p.playVideo(); },
              pause() { p.pauseVideo(); },
            });
            timer = window.setInterval(() => engine.mediaTime(p.getCurrentTime() * 1000), 50);
            // Dev only, like window.__woodshed: lets the checks in plan §18.5 read the video's clock.
            if (import.meta.env.DEV) (window as unknown as { __video?: YTPlayer }).__video = p;
            setReady(true);
          },
          onStateChange: ({ data, target }) => {
            const playing = engine.getState().playing;
            if (data === YT.PlayerState.PLAYING && !playing) {
              if (performance.now() < quietUntil) target.pauseVideo();
              else engine.play(); // the video's own play button
            } else if ((data === YT.PlayerState.PAUSED || data === YT.PlayerState.ENDED) && playing) {
              engine.pause(); // the video's own pause, or its end
            }
          },
          onError: ({ data }) => {
            if (!alive) return;
            if (onFail) onFail();
            else setError(youTubeError(data));
          },
        },
      });
    }).catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
      window.clearInterval(timer);
      // React has already taken the box off the page, so YouTube's own clean-up can throw. An error
      // here would blank the whole app (it did on the way back to the library, §19.1).
      try {
        engine.useRecording(null, null);
      } catch {
        // the page is going anyway
      }
      try {
        player?.destroy();
      } catch {
        // nothing left to remove
      }
    };
    // onFail changes identity every render; the video is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, recording]);

  return (
    <aside className="video-box" aria-label={`Recording: ${label}`}>
      <div className="video-head">
        <span className="video-label">{label}</span>
        <button type="button" className="video-close" aria-label="Back to the synth" title="Back to the synth (V)" onClick={onClose}>×</button>
      </div>
      <div className="video-frame" ref={host} />
      {!ready && !error && <p className="video-msg" role="status">Loading the video…</p>}
      {error && (
        <div className="video-msg" role="alert">
          <p>{error}</p>
          <button type="button" className="btn" onClick={onClose}>Back to the synth</button>
        </div>
      )}
    </aside>
  );
}
