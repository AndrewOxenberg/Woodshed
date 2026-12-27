// The practice player: tab, transport bar, panels, keyboard shortcuts. Plan §3.1, §3.19.
import { Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  deleteRecording, getExtras, getRecording, getScore, getSong, libraryWhere, openingTrack, saveRecording, saveRecordingSync,
  type OwnRecording, type Recording, type SongEntry,
} from '../api.ts';
import { referenceTimes, syncPoints } from '../lib/sync.ts';
import { getPrefs, setPrefs, setSongPrefs, toggleFavorite, usePrefs } from '../prefs.ts';
import { useAccount } from '../shared/account.ts';
import { OWN, OwnAudioBox, RecordingPanel, VideoBox, fullMixes, offered, recordingLabel, saveSoon, type OwnControls } from './Recording.tsx';
import { IconBack, IconPause, IconPlay, IconRestart, IconStar } from '../ui/icons.tsx';
import { Engine, barNumber, type ScoreColors } from './engine.ts';
import { LoopOverlay } from './LoopOverlay.tsx';
import { ChordsView } from './ChordsView.tsx';
import { BarMenu } from './BarMenu.tsx';
import { toolOrder, type ToolId } from './tools.ts';
import { PanelHost, VIEW_NAMES, type PanelName } from './panels.tsx';

function readColors(): ScoreColors {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(name).trim();
  return { ink: v('--score-ink'), muted: v('--score-muted'), line: v('--score-line') };
}

const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function Tool({ label, value, hint, pressed, open, onClick }: {
  label: string; value?: string; hint?: string; pressed?: boolean; open?: boolean; onClick: () => void;
}) {
  return (
    <button type="button" className={`tool${open ? ' is-open' : ''}`} aria-pressed={pressed} aria-expanded={open}
      title={hint ? `${label} (${hint})` : label} onClick={onClick}>
      <span className="tool-label">{label}</span>
      {value !== undefined && <span className="tool-value">{value}</span>}
    </button>
  );
}

/** Tab or sheet music in one click, on every song. The same setting as the View panel, so Both lights up both. Plan §28. */
function NotationToggle() {
  const { view } = usePrefs();
  return (
    <div className="notation-toggle" role="group" aria-label="Notation">
      <button type="button" aria-pressed={view === 'tab' || view === 'both'} title="Show tab (fret numbers)" onClick={() => setPrefs({ view: 'tab' })}>Tab</button>
      <button type="button" aria-pressed={view === 'sheet' || view === 'both'} title="Show sheet music (notes on a staff)" onClick={() => setPrefs({ view: 'sheet' })}>Sheet</button>
    </div>
  );
}

function Transport({ engine, panel, toggle, recording, controls }: {
  engine: Engine; panel: PanelName | null; toggle: (p: PanelName) => void; recording: { has: boolean; label: string };
  controls: { on: boolean; showing: boolean; toggle: () => void };
}) {
  const state = useSyncExternalStore(engine.subscribe, engine.getState);
  const pos = useSyncExternalStore(engine.subscribePosition, engine.getPosition);
  const prefs = usePrefs();
  const { loop } = state;
  const num = (index: number) => barNumber(index, state.pickup);
  const lastBar = num(Math.max(0, state.barCount - 1));
  const barText = (index: number) => (state.pickup && index === 0 ? 'Pickup' : `Bar ${num(index)}`);
  const fraction = pos.endTick ? pos.tick / pos.endTick : 0;
  const key = state.transpose || state.pitchShift
    ? [state.transpose ? `tab ${state.transpose > 0 ? '+' : ''}${state.transpose}` : '', state.pitchShift ? `sound ${state.pitchShift > 0 ? '+' : ''}${state.pitchShift}` : ''].filter(Boolean).join(', ')
    : 'original';

  const tools: Record<ToolId, React.ReactNode> = {
    controls: <Tool label="Controls" value={controls.on ? 'shown' : 'hidden'} pressed={controls.on} open={controls.showing} onClick={controls.toggle} />,
    speed: <Tool label="Speed" value={`${Math.round(state.speed * 100)}%`} hint="S" open={panel === 'speed'} onClick={() => toggle('speed')} />,
    loop: <Tool label="Loop" value={!loop.on ? 'off' : loop.startBar === loop.endBar ? `bar ${num(loop.startBar)}` : `bars ${num(loop.startBar)}–${num(loop.endBar)}`}
      hint="L" pressed={loop.on} onClick={() => engine.toggleLoop()} />,
    countin: <Tool label="Count-in" value={state.external ? 'synth only' : state.countIn ? 'on' : 'off'} hint="C" pressed={state.countIn && !state.external} onClick={() => engine.setCountIn(!state.countIn)} />,
    metronome: <Tool label="Metronome" value={state.external ? 'synth only' : state.metronome ? 'on' : 'off'} hint="N" pressed={state.metronome && !state.external} onClick={() => engine.setMetronome(!state.metronome)} />,
    transpose: <Tool label="Transpose" value={key} hint="K" open={panel === 'transpose'} onClick={() => toggle('transpose')} />,
    tracks: <Tool label="Tracks" value={state.also.length ? `${state.also.length + 1} of ${state.tracks.length}` : `${state.tracks.length}`} hint="T" open={panel === 'mixer'} onClick={() => toggle('mixer')} />,
    view: <Tool label="View" value={VIEW_NAMES[prefs.view]} open={panel === 'view'} onClick={() => toggle('view')} />,
    recording: recording.has ? <Tool label="Recording" value={recording.label} hint="V" pressed={state.external} open={panel === 'recording'} onClick={() => toggle('recording')} /> : null,
    gap: <span className="tools-gap" />,
    download: <Tool label="Download" open={panel === 'download'} onClick={() => toggle('download')} />,
    print: <Tool label="Print" hint="P" open={panel === 'print'} onClick={() => toggle('print')} />,
    settings: <Tool label="Settings" open={panel === 'settings'} onClick={() => toggle('settings')} />,
  };

  const seek = (e: React.PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    engine.seekFraction((e.clientX - box.left) / box.width);
  };

  return (
    <footer className="transport">
      <div className="progress" role="slider" tabIndex={0} aria-label="Position in the song" aria-valuemin={num(0)} aria-valuemax={lastBar}
        aria-valuenow={num(pos.bar)} aria-valuetext={`${barText(pos.bar)} of ${lastBar}`} onPointerDown={seek}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            e.preventDefault();
            e.stopPropagation();
            engine.seekFraction(fraction + (e.key === 'ArrowRight' ? 0.02 : -0.02));
          }
        }}>
        <div className="progress-fill" style={{ width: `${fraction * 100}%` }} />
      </div>
      <div className="transport-row">
        <div className="transport-main">
          <button type="button" className="icon-btn" aria-label="Back to the start" title="Back to the start (Backspace)" onClick={() => engine.toStart()}><IconRestart /></button>
          <button type="button" className="play" disabled={!state.playerReady} aria-label={state.playing ? 'Pause' : 'Play'} title="Play or pause (Space)" onClick={() => engine.playPause()}>
            {state.playing ? <IconPause /> : <IconPlay />}
          </button>
          <div className="readout">
            {state.playerReady ? (
              <>
                <span className="readout-bar">{barText(pos.bar)}<small>{state.pickup && pos.bar === 0 ? ` · ${lastBar} bars` : ` of ${lastBar}`}</small></span>
                <span className="readout-time">{clock(pos.ms)} / {clock(pos.endMs)}</span>
              </>
            ) : (
              <span className="readout-time" role="status">Loading sounds {Math.round(state.soundProgress * 100)}%</span>
            )}
          </div>
        </div>
        <div className="tools">
          {/* In the order chosen in Settings (§17.3). */}
          {toolOrder(prefs.toolOrder).map((id) => <Fragment key={id}>{tools[id]}</Fragment>)}
        </div>
      </div>
    </footer>
  );
}

export function PlayerPage({ id, track, theme }: { id: string; track: number | null; theme: 'light' | 'dark' }) {
  const prefs = usePrefs();
  const account = useAccount();
  const host = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const [engine, setEngine] = useState<Engine | null>(null);
  const [entry, setEntry] = useState<SongEntry | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [panel, setPanel] = useState<PanelName | null>(null);
  const [hoverBar, setHoverBar] = useState<number | null>(null);
  const playingVideo = useRef<string | null>(null);
  const [videos, setVideos] = useState<Recording[]>([]);
  // Full-mix uploads that failed to play this visit; the default moves on to the next (§19.4).
  const [failed, setFailed] = useState<string[]>([]);
  // Your own recording of the song and its tap sync (§20).
  const [own, setOwn] = useState<OwnRecording | null>(null);
  const [ownBusy, setOwnBusy] = useState<string | null>(null);
  const [ownError, setOwnError] = useState<string | null>(null);
  const [tapping, setTapping] = useState(false);
  const ownClock = useRef<(() => number) | null>(null);
  const tapNext = useRef(0);
  useEffect(() => {
    let alive = true;
    setOwn(null);
    setTapping(false);
    getRecording(id).then((r) => alive && setOwn(r));
    return () => {
      alive = false;
    };
  }, [id]);
  useEffect(() => {
    let alive = true;
    setVideos([]);
    setFailed([]);
    getExtras(id).then((x) => alive && setVideos(x.videos ?? []));
    return () => {
      alive = false;
    };
  }, [id]);
  const toggle = (p: PanelName) => setPanel((now) => (now === p ? null : p));

  // Create the engine once per song and load the tab into it.
  useEffect(() => {
    let alive = true;
    const eng = new Engine(host.current!, scroller.current!, getPrefs(), readColors());
    setEngine(eng);
    // Dev only: lets the browser checks in plan §12.3 read exact positions.
    if (import.meta.env.DEV) (window as unknown as { __woodshed?: Engine }).__woodshed = eng;
    (async () => {
      try {
        const [song, bytes] = await Promise.all([getSong(id), getScore(id)]);
        if (!alive) return;
        setEntry(song);
        document.title = `${song.title} · Woodshed`;
        const saved = getPrefs().songs[id];
        eng.load(bytes, track ?? openingTrack(song, saved?.track), saved?.speed ?? 1, saved?.also ?? []);
      } catch (e) {
        if (alive) setLoadError((e as Error).message);
      }
    })();
    return () => {
      alive = false;
      eng.destroy();
    };
    // The track in the address is only read on first load; later changes go through showTrack.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const state = useSyncExternalStore(engine?.subscribe ?? noSubscribe, engine?.getState ?? noState);

  useEffect(() => {
    engine?.applyPrefs(prefs, readColors());
  }, [engine, prefs, theme]);

  // Remember the track and speed for this song, and keep the address in step.
  useEffect(() => {
    if (!state || state.status !== 'ready') return;
    // The picked track, not one autoswitch is showing for a few bars (§17.2).
    setSongPrefs(id, { track: state.home, speed: state.speed, also: state.also });
    const want = `#/song/${id}/${state.home}`;
    if (location.hash !== want) history.replaceState(null, '', want);
  }, [id, state?.status, state?.home, state?.speed, state?.also]);

  const switches = prefs.songs[id]?.switches;
  useEffect(() => {
    engine?.setSwitches(switches);
  }, [engine, switches]);

  useEffect(() => {
    if (engine && track !== null) engine.showTrack(track);
  }, [engine, track]);

  // Let the panels sit just above the transport bar, whatever its height.
  useEffect(() => {
    const bar = page.current?.querySelector('.transport');
    if (!bar || !page.current) return;
    const el = page.current;
    const ro = new ResizeObserver(() => el.style.setProperty('--transport-h', `${bar.getBoundingClientRect().height}px`));
    ro.observe(bar);
    return () => ro.disconnect();
  }, [engine]);

  useEffect(() => {
    if (!engine) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input:not([type=range]):not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable]')) return;
      const s = engine.getState();
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
      const done = () => e.preventDefault();

      if (key === 'Escape') { setPanel(null); return; }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && key === 'k') { toggle('help'); return done(); }
      if (e.ctrlKey && e.shiftKey && (key === 'ArrowUp' || key === 'ArrowDown')) {
        const next = s.home + (key === 'ArrowDown' ? 1 : -1);
        if (next >= 0 && next < s.tracks.length) engine.showTrack(next);
        return done();
      }
      if (e.altKey && e.shiftKey && /^Digit[1-9]$/.test(e.code)) {
        const next = Number(e.code.slice(5)) - 1;
        if (next < s.tracks.length) engine.showTrack(next);
        return done();
      }
      if (e.altKey && key === 'm') { engine.setSolo(s.trackIndex, !s.tracks[s.trackIndex]?.solo); return done(); }
      if (plain && key === 't' && tappingRef.current) { ownRef.current.tap(); return done(); }
      if (plain && key === 'v' && soundRef.current) { soundRef.current(); return done(); }
      if (!plain) return;
      // A focused slider keeps its own arrow keys. Space is always play/pause; Enter still presses a focused button.
      const onControl = !!t.closest('button, a, [role=slider], input, summary');

      if (key === ' ') { engine.playPause(); return done(); }
      if (key === 'Backspace') { engine.toStart(); return done(); }
      if (key === 'ArrowLeft' || key === 'ArrowRight') {
        if (onControl && t.matches('input, [role=slider], .loop-handle')) return;
        const dir = key === 'ArrowRight' ? 1 : -1;
        if (e.shiftKey) engine.moveLoopEnd(dir);
        else if (panel === 'transpose') engine.setTranspose(s.transpose + dir);
        else if (panel === 'speed') engine.setSpeed(s.speed + dir / 100);
        else engine.stepBeat(dir);
        return done();
      }
      if (key === 'ArrowUp' || key === 'ArrowDown') {
        if (onControl && t.matches('input, [role=slider]')) return;
        const dir = key === 'ArrowDown' ? 1 : -1;
        if (panel === 'transpose') engine.setTranspose(s.transpose - dir);
        else if (panel === 'speed') engine.setSpeed(s.speed - dir / 100);
        else engine.stepLine(dir);
        return done();
      }
      if (e.shiftKey) return;
      switch (key) {
        case 'l': engine.toggleLoop(); break;
        case 's': toggle('speed'); break;
        case 'k': toggle('transpose'); break;
        case 't': toggle('mixer'); break;
        case 'p': toggle('print'); break;
        case 'c': engine.setCountIn(!s.countIn); break;
        case 'n': engine.setMetronome(!s.metronome); break;
        case 'm': engine.setMute(s.trackIndex, !s.tracks[s.trackIndex]?.mute); break;
        default: return;
      }
      done();
    };
    // Some browsers press a focused button on Space key-up; swallow that so Space only plays or pauses.
    const onKeyUp = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === ' ' && !t.closest('input:not([type=range]):not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable]')) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [engine, panel, videos, id]);

  const title = state?.title || entry?.title || '';
  const artist = state?.artist || entry?.artist || '';
  const current = state?.tracks[state.trackIndex];
  // Drums and other tracks without strings are always notation, so there is nothing to switch.
  const hasTab = !!state && [state.home, ...state.also].some((i) => state.tracks[i]?.tuning);
  const favorite = prefs.favorites.includes(id);
  const problem = loadError ?? (state?.status === 'error' ? state.error : null);
  const chords = prefs.view === 'chords';
  // The recording plays by default: a song never set to Synth gets its first full mix that plays (§19.4).
  const savedVideo = prefs.songs[id]?.video;
  const byDefault = savedVideo === undefined;
  // Your own recording, when there is one, comes before the YouTube full mix (§20).
  const chosenVideo = byDefault
    ? (own ? OWN : fullMixes(videos).find((v) => !failed.includes(v.videoId))?.videoId ?? null)
    : savedVideo === OWN && !own ? null : savedVideo;
  const recording = videos.find((v) => v.videoId === chosenVideo) ?? null;
  const ownPlaying = chosenVideo === OWN && !!own;
  playingVideo.current = ownPlaying ? OWN : recording?.videoId ?? null;
  const recordingName = ownPlaying ? 'Your recording' : recording && state ? recordingLabel(recording, state.tracks, videos) : 'Synth';

  // Tap sync (§20.3): Songsterr's full-mix timing as the reference when the song has it, else the tab's tempo.
  const songsterrPoints = fullMixes(videos)[0]?.points ?? null;
  const ownPoints = useMemo(() => {
    if (!engine || !own || state?.status !== 'ready' || !state.passCount) return [];
    const passes = engine.passes();
    return syncPoints(referenceTimes(passes.map((p) => p.seconds), songsterrPoints), own.taps, own.offsetMs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, own, songsterrPoints, state?.status, state?.passCount]);
  // Changes go through the latest state, so two quick taps or nudges both count.
  const changeSync = (fn: (o: OwnRecording) => Pick<OwnRecording, 'taps' | 'offsetMs'>) => {
    setOwn((o) => {
      if (!o) return o;
      const next = { ...o, ...fn(o) };
      saveSoon(() => void saveRecordingSync(id, { taps: next.taps, offsetMs: next.offsetMs }).catch((e: Error) => setOwnError(e.message)));
      return next;
    });
  };
  const ownControls: OwnControls = {
    info: own,
    busy: ownBusy,
    error: ownError,
    tapping,
    reference: songsterrPoints ? 'songsterr' : 'tab',
    add: (file) => {
      setOwnError(null);
      setOwnBusy(`Adding ${file.name}…`);
      saveRecording(id, file)
        .then((info) => { setOwn(info); setSongPrefs(id, { video: OWN, lastVideo: OWN }); })
        .catch((e: Error) => setOwnError(e.message))
        .finally(() => setOwnBusy(null));
    },
    remove: () => {
      setOwnError(null);
      setTapping(false);
      deleteRecording(id).then(() => {
        setOwn(null);
        if (getPrefs().songs[id]?.video === OWN) setSongPrefs(id, { video: undefined });
      }).catch((e: Error) => setOwnError(e.message));
    },
    startTapping: () => {
      if (!engine || !own) return;
      // From bar 1: the first full bar, after any pickup.
      tapNext.current = state?.pickup ? 1 : 0;
      changeSync((o) => ({ taps: [], offsetMs: o.offsetMs }));
      setTapping(true);
      engine.seekTick(0);
      engine.play();
    },
    stopTapping: () => setTapping(false),
    tap: () => {
      const clock = ownClock.current;
      if (!clock || !own) return;
      const tap = { pass: tapNext.current++, ms: Math.round(clock()) };
      changeSync((o) => ({ taps: [...o.taps, tap], offsetMs: o.offsetMs }));
    },
    nudge: (d) => changeSync((o) => ({ taps: o.taps, offsetMs: o.offsetMs + d })),
    clearTaps: () => changeSync(() => ({ taps: [], offsetMs: 0 })),
  };
  const ownRef = useRef(ownControls);
  ownRef.current = ownControls;

  // An uploaded tab can be given a YouTube video (§25.2); in the shared library only by the admin.
  const canAttach = !id.startsWith('songsterr-') && (libraryWhere !== 'shared' || !!account?.admin);

  // Songsterr's V: synth or recording (§18.3). Also the Sound row of the Controls menu.
  const hasRecording = videos.length > 0 || !!own;
  const toggleSound = () => {
    const song = getPrefs().songs[id] ?? {};
    const valid = (v?: string) => !!v && (v === OWN ? !!own : videos.some((x) => x.videoId === v));
    const back = valid(song.lastVideo) ? song.lastVideo! : own ? OWN : offered(videos)[0].videoId;
    setSongPrefs(id, playingVideo.current ? { video: null } : { video: back, lastVideo: back });
  };
  const soundRef = useRef<(() => void) | null>(null);
  soundRef.current = hasRecording ? toggleSound : null;

  // The Controls menu is the resting panel (§23.1): shown whenever no other panel is open.
  // Open by default on every screen, phones included (Andrew, 2026-11-15); its × is remembered.
  const controlsOn = prefs.controlsOpen ?? true;
  const shownPanel: PanelName | null = panel ?? (controlsOn ? 'controls' : null);
  const closePanel = () => {
    if (panel) setPanel(null);
    else setPrefs({ controlsOpen: false });
  };
  const tappingRef = useRef(tapping);
  tappingRef.current = tapping;

  return (
    <div className={`player${chords ? ' is-chords' : ''}`} ref={page}>
      <header className="topbar">
        <a className="back" href="#/" aria-label="Back to the library"><IconBack /><span className="back-label">Library</span></a>
        <div className="song-id">
          <h1>{title || 'Loading…'}</h1>
          {artist && <p>{artist}</p>}
        </div>
        {hasTab && <NotationToggle />}
        {current && (
          <button type="button" className="track-chip" aria-expanded={panel === 'mixer'} title="Tracks (T)" onClick={() => toggle('mixer')}>
            <span className="track-chip-name">{current.name}</span>
            {current.tuning && <span className="track-chip-tuning">{current.tuning}</span>}
          </button>
        )}
        <button type="button" className="icon-btn help-btn" aria-expanded={panel === 'help'} aria-label="Help and keyboard shortcuts" title="Help (Ctrl+K)" onClick={() => toggle('help')}>?</button>
        <button type="button" className={`icon-btn star${favorite ? ' is-on' : ''}`} aria-pressed={favorite}
          aria-label={favorite ? 'Remove from favorites' : 'Add to favorites'} onClick={() => toggleFavorite(id)}>
          <IconStar filled={favorite} />
        </button>
      </header>

      <main className="score-scroll" ref={scroller}>
        {problem && (
          <div className="score-message" role="alert">
            <p>{problem}</p>
            <a className="btn" href="#/">Back to the library</a>
          </div>
        )}
        {!problem && state?.status !== 'ready' && <p className="score-message" role="status">Drawing the tab…</p>}
        {/* Plan §16.3: the chord sheet replaces the tab on screen; the tab stays laid out, hidden, for the loop and keys. */}
        {chords && engine && state?.status === 'ready' && <ChordsView engine={engine} songId={id} scroller={scroller} />}
        <div className="score-page" style={{ maxWidth: prefs.pageWidth }} aria-hidden={chords || undefined}>
          <div className="score-wrap"
            onPointerMove={(e) => {
              if (!engine || e.pointerType === 'touch') return;
              // On its own button or menu the bar stays put, or the button would run from the pointer.
              if ((e.target as HTMLElement).closest('.bar-menu-layer button, .bar-menu')) return;
              const box = e.currentTarget.getBoundingClientRect();
              setHoverBar(engine.barAtPoint(e.clientX - box.left, e.clientY - box.top));
            }}
            onPointerLeave={() => setHoverBar(null)}>
            <div className="score-host" ref={host} onDoubleClick={() => engine?.play()} />
            {engine && <LoopOverlay engine={engine} />}
            {engine && !chords && <BarMenu engine={engine} songId={id} hoverBar={hoverBar} />}
          </div>
        </div>
      </main>

      {engine && shownPanel && shownPanel !== 'recording' && (
        <PanelHost key={shownPanel} name={shownPanel} engine={engine} onClose={closePanel} onPickTrack={(i) => engine.showTrack(i)}
          sound={hasRecording ? { label: recordingName, toggle: toggleSound } : null} />
      )}
      {engine && panel === 'recording' && (
        <RecordingPanel engine={engine} songId={id} videos={videos} current={chosenVideo} own={ownControls}
          attach={canAttach ? setVideos : null}
          onClose={() => { setPanel(null); setTapping(false); }} />
      )}
      {engine && ownPlaying && own && state?.status === 'ready' && ownPoints.length > 0 && (
        <OwnAudioBox engine={engine} songId={id} info={own} points={ownPoints} pitch={state.pitchShift} clock={ownClock}
          onClose={() => setSongPrefs(id, { video: null })} />
      )}
      {engine && recording && !ownPlaying && state?.status === 'ready' && (
        <VideoBox key={recording.videoId} engine={engine} recording={recording} label={recordingName}
          onFail={byDefault ? () => setFailed((f) => [...f, recording.videoId]) : undefined}
          onClose={() => setSongPrefs(id, { video: null })} />
      )}
      {engine && (
        <Transport engine={engine} panel={panel} toggle={toggle} recording={{ has: true, label: recordingName }}
          controls={{
            on: controlsOn,
            showing: shownPanel === 'controls',
            toggle: () => {
              // Showing: put it away. Hidden behind another panel, or off: bring it to the front.
              if (shownPanel === 'controls') setPrefs({ controlsOpen: false });
              else { setPanel(null); setPrefs({ controlsOpen: true }); }
            },
          }} />
      )}
    </div>
  );
}

const noSubscribe = () => () => {};
const noState = () => null;
