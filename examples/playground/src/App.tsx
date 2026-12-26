import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DiagramExportToolbar,
  DiagramRenderer,
  asciiFromIR,
  bootstrapDiagramRenderers,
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

export default function App() {
  const [active, setActive] = useState<SampleKey>('flowchart');
  const [source, setSource] = useState<string>(SAMPLES.flowchart.source);
  const [dark, setDark] = useState<boolean>(isDarkMode);
  const [look, setLook] = useState<DiagramLook>('default');
  const [accent, setAccent] = useState<string>(DEFAULT_ACCENT);
  const [highlight, setHighlight] = useState('');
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
    setHighlight('');
  }

  // What can be highlighted: pie slices, or the categories of a bar chart.
  const labels = useMemo(() => {
    if (ir?.type === 'pie') return [...new Set(ir.slices.map((s) => s.label))];
    if (ir?.type === 'xychart' && ir.series.some((s) => s.kind === 'bar')) return [...new Set(ir.xAxis.categories ?? [])];
    return [];
  }, [ir]);
  // Editing the source may remove the label.
  const chosen = highlight === 'none' || labels.includes(highlight) ? highlight : '';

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

        {look === 'presentation' && labels.length > 0 && (
          <label className="accent">
            Highlight
            <select value={chosen} onChange={(e) => setHighlight(e.target.value)}>
              <option value="">Automatic</option>
              {labels.map((l) => (
                <option key={l}>{l}</option>
              ))}
              <option value="none">None</option>
            </select>
          </label>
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
        <div className="canvas-inner group">
          <DiagramRenderer
            key={`${active}-${dark}`}
            source={source}
            dark={dark}
            look={look}
            accent={accent}
            highlight={chosen || undefined}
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
