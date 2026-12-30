import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DiagramExportToolbar,
  DiagramRenderer,
  asciiFromIR,
  bootstrapDiagramRenderers,
  highlightLabels,
  highlightProblems,
  isDarkMode,
  parseToIR,
  watchDarkMode,
  DEFAULT_ACCENT,
  DIAGRAM_LOOKS,
  type DiagramIR,
  type DiagramLook,
  type RendererHandle,
} from 'merslim';
import { SAMPLES, type SampleKey } from './samples';

bootstrapDiagramRenderers();

/** Types whose lines a highlighted path can follow. */
const WITH_PATHS = ['flowchart', 'state', 'class', 'er', 'architecture', 'c4', 'cycle'];

export default function App() {
  const [active, setActive] = useState<SampleKey>('flowchart');
  const [source, setSource] = useState<string>(SAMPLES.flowchart.source);
  const [dark, setDark] = useState<boolean>(isDarkMode);
  const [look, setLook] = useState<DiagramLook>('default');
  const [accent, setAccent] = useState<string>(DEFAULT_ACCENT);
  const [highlight, setHighlight] = useState<string[]>([]);
  const [path, setPath] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [ir, setIr] = useState<DiagramIR | null>(null);
  const handleRef = useRef<RendererHandle | null>(null);

  useEffect(() => watchDarkMode(setDark), []);

  // Keep a parsed IR around so the export toolbar can lazily render to
  // ASCII without re-parsing on every click. DiagramRenderer parses
  // internally too — a tiny duplication, but it keeps the renderer's
  // public surface unchanged.
  useEffect(() => {
    let cancelled = false;
    parseToIR(source).then((result) => {
      if (cancelled) return;
      setIr(result.ok ? result.ir : null);
    });
    return () => {
      cancelled = true;
    };
  }, [source]);

  // Toggle the global .dark class so the playground's chrome follows along.
  function toggleDark() {
    const next = !dark;
    document.documentElement.classList.toggle('dark', next);
    setDark(next);
  }

  function loadSample(key: SampleKey) {
    setActive(key);
    setSource(SAMPLES[key].source);
    setError(null);
    setHighlight([]);
    setPath('');
  }

  const labels = useMemo(() => (ir ? highlightLabels(ir) : []), [ir]);
  const problems = useMemo(() => (ir ? highlightProblems(ir, highlight) : []), [ir, highlight]);

  // `none` only makes sense on its own.
  function addHighlight(entry: string) {
    if (!entry) return;
    setHighlight((old) => (entry === 'none' ? [entry] : [...old.filter((h) => h !== entry && h !== 'none'), entry]));
  }

  const sampleKeys = useMemo(() => Object.keys(SAMPLES) as SampleKey[], []);

  return (
    <div className="layout">
      <aside className="sidebar">
        <header>
          <h1>merslim</h1>
          <button className="toggle" onClick={toggleDark}>
            {dark ? '☀ Light' : '☾ Dark'}
          </button>
        </header>

        <nav>
          {sampleKeys.map((k) => (
            <button
              key={k}
              className={`nav-btn ${k === active ? 'active' : ''}`}
              onClick={() => loadSample(k)}
            >
              {SAMPLES[k].label}
            </button>
          ))}
        </nav>

        <div className="looks" role="group" aria-label="Look">
          {DIAGRAM_LOOKS.map((l) => (
            <button key={l} className={`nav-btn ${l === look ? 'active' : ''}`} aria-pressed={l === look} onClick={() => setLook(l)}>
              {l}
            </button>
          ))}
        </div>

        {look === 'presentation' && (
          <label className="accent">
            Brand color
            <input type="color" value={accent} onChange={(e) => setAccent(e.target.value)} />
          </label>
        )}

        {look === 'nova' && labels.length > 0 && highlight.length === 0 && (
          <p className="hint">Nova marks what you highlight in purple. Pick something below.</p>
        )}

        {labels.length > 0 && (
          <div className="highlight">
            <label className="accent">
              Highlight
              <select value="" onChange={(e) => addHighlight(e.target.value)}>
                <option value="">Add…</option>
                {labels.filter((l) => !highlight.includes(l)).map((l) => (
                  <option key={l}>{l}</option>
                ))}
                {look === 'presentation' && !labels.includes('none') && <option value="none">None</option>}
              </select>
            </label>
            {ir && WITH_PATHS.includes(ir.type) && (
              <form
                className="accent"
                onSubmit={(e) => {
                  e.preventDefault();
                  addHighlight(path.trim());
                  setPath('');
                }}
              >
                <input value={path} placeholder="Path: Start --> End" aria-label="Path to highlight" onChange={(e) => setPath(e.target.value)} />
                <button className="nav-btn" disabled={!path.trim()}>Add</button>
              </form>
            )}
            {highlight.map((h) => (
              <button key={h} className="chip" title="Remove" aria-label={`Remove ${h}`} onClick={() => setHighlight(highlight.filter((o) => o !== h))}>
                {h} ×
              </button>
            ))}
            {problems.map((p) => (
              <div key={p} className="error">{p}</div>
            ))}
          </div>
        )}

        <label className="editor-label">Source</label>
        <textarea
          className="editor"
          value={source}
          spellCheck={false}
          onChange={(e) => {
            setSource(e.target.value);
            setError(null);
          }}
        />

        {error && <div className="error">{error}</div>}

        <footer>
          Hover the diagram to reveal the export toolbar — SVG, PNG, and
          plain-text ASCII (Unicode box-drawing) are all one click away.
        </footer>
      </aside>

      <main className="canvas">
        <div className={`canvas-inner group ${look === 'nova' ? 'nova' : ''}`}>
          <DiagramRenderer
            key={`${active}-${dark}`}
            source={source}
            dark={dark}
            look={look}
            accent={accent}
            highlight={highlight.length > 0 ? highlight : undefined}
            handleRef={handleRef}
            onError={setError}
          />
          <DiagramExportToolbar
            source={() => handleRef.current?.getSvgElement() ?? null}
            asciiSource={() => (ir ? asciiFromIR(ir) : null)}
            filenameBase={active}
            className="toolbar"
            onError={(err) => setError(err.message)}
          />
        </div>
      </main>
    </div>
  );
}
