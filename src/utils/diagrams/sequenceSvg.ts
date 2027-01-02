// Sequence diagram → standalone SVG.
//
// Columns are spaced to fit the labels between them, so text is wrapped but
// never cut off.

import { applyLook } from './look';
import { estimateTextWidth, wrapText } from './layout/flowchartGeometry';
import { focusOn } from './highlight';
import { withShadow } from './presentation';
import { arrowDef, escXml, palette, svgOpen, tspans, type BuildOptions } from './svgBuilders';
import type { SequenceIR, SequenceMessage, SequenceNote } from './types';

const FONT = 11;
const LINE_H = 14;
const HEAD_LINE_H = 15;
const HEAD_GAP = 28; // between neighbouring participant boxes
const SELF_LOOP_W = 36;
const BAR_W = 10;
const FRAME_PAD = 14;
const NOTE_CHARS = 60;
const NOTE_PAD = 24;

interface Block {
  text: string[];
  width: number;
}

function block(text: string, maxChars: number, fontSize = FONT): Block {
  const lines = text ? wrapText(text, maxChars) : [];
  return { text: lines, width: Math.max(0, ...lines.map((l) => estimateTextWidth(l, fontSize))) };
}

function textAt(b: Block, x: number, y: number, attrs: string, lineHeight = LINE_H): string {
  if (b.text.length === 0) return '';
  const body = b.text.length === 1 ? escXml(b.text[0]) : tspans(b.text, x, lineHeight);
  return `<text x="${x}" y="${y}" ${attrs}>${body}</text>`;
}

/** Notes that start with `error:` are drawn in red. */
const isError = (note: SequenceNote) => /^\s*error\s*:/i.test(note.text);

export function sequenceToSvg(ir: SequenceIR, options: BuildOptions = {}): string {
  const dark = options.dark ?? false;
  const padding = options.padding ?? 32;
  const { common, brand, nova } = palette(options);
  const focus = focusOn(ir, options);
  // Once a message is named, participants no longer keep all of theirs.
  const byMessage = ir.steps.some((s) => s.kind === 'message' && focus.keeps(s));
  const c = {
    line: dark ? '#94a3b8' : '#64748b',
    life: brand?.border ?? (dark ? '#475569' : '#cbd5e1'),
    head: brand?.tints[0].fill ?? nova?.elevated ?? (dark ? '#1e293b' : '#f1f5f9'),
    headBorder: brand?.tints[0].fill ?? (dark ? '#475569' : '#cbd5e1'),
    headText: brand?.tints[0].text ?? common.text,
    label: dark ? '#cbd5e1' : '#334155',
    note: {
      fill: brand?.softHighlight.fill ?? (dark ? '#451a03' : '#fef3c7'),
      border: brand?.softHighlight.fill ?? (dark ? '#92400e' : '#fcd34d'),
      text: brand?.softHighlight.text ?? (dark ? '#fde68a' : '#78350f'),
    },
    error: {
      fill: brand?.danger.fill ?? nova?.danger.fill ?? (dark ? '#450a0a' : '#fee2e2'),
      border: brand?.danger.fill ?? nova?.danger.text ?? (dark ? '#f87171' : '#dc2626'),
      text: brand?.danger.text ?? nova?.danger.text ?? (dark ? '#fecaca' : '#7f1d1d'),
    },
    tab: brand?.tints[3].fill ?? (dark ? '#334155' : '#e2e8f0'),
  };
  if (ir.participants.length === 0) return svgOpen(0, 0, 100, 100, common.canvasBg) + '</svg>';

  // ── Measure ──────────────────────────────────────────────────────────
  const index = new Map(ir.participants.map((p, i) => [p.id, i]));
  const heads = ir.participants.map((p) => block(p.label, 22, 12));
  const headW = heads.map((h) => Math.max(96, Math.ceil(h.width) + 28));
  const headH = Math.max(...heads.map((h) => h.text.length)) * HEAD_LINE_H + 21;

  let number = 0;
  const labels = ir.steps.map((step) => {
    if (step.kind === 'note') return block(step.text, ir.noteWidth ?? NOTE_CHARS);
    if (step.kind !== 'message') return block('', 1);
    number++;
    return block(ir.autonumber ? `${number}. ${step.label}` : step.label, 40);
  });

  // ── Columns ──────────────────────────────────────────────────────────
  // gap[i] is the distance between participants i and i + 1.
  const gap = headW.slice(1).map((w, i) => (headW[i] + w) / 2 + HEAD_GAP);
  const widen = (from: number, to: number, needed: number) => {
    const current = gap.slice(from, to).reduce((a, b) => a + b, 0);
    if (needed > current) for (let i = from; i < to; i++) gap[i] += (needed - current) / (to - from);
  };
  const demands: [number, number, number][] = [];
  ir.steps.forEach((step, i) => {
    const w = labels[i].width;
    if (step.kind === 'message') {
      const a = index.get(step.from);
      const b = index.get(step.to);
      if (a === undefined || b === undefined) return;
      if (a !== b) demands.push([Math.min(a, b), Math.max(a, b), w + 36]);
      else if (a < gap.length) demands.push([a, a + 1, SELF_LOOP_W + w + 28]);
    } else if (step.kind === 'note' && step.side !== 'over') {
      const a = index.get(step.participants[0]);
      if (a === undefined) return;
      const other = step.side === 'left' ? a - 1 : a + 1;
      if (other >= 0 && other <= gap.length) demands.push([Math.min(a, other), Math.max(a, other), w + 52]);
    }
  });
  // Neighbours first; wide spans often fit once those are settled.
  demands.sort((a, b) => a[1] - a[0] - (b[1] - b[0]));
  for (const d of demands) widen(...d);
  const xs = [0];
  gap.forEach((g, i) => xs.push(Math.round(xs[i] + g)));

  // Notes across several participants fill the room that is there anyway.
  const spanOf = (note: SequenceNote) => {
    const at = note.participants.flatMap((p) => xs[index.get(p) ?? -1] ?? []);
    return { at, left: Math.min(...at), right: Math.max(...at) };
  };
  const spanWidth = (left: number, right: number) => (right > left ? right - left + 60 : 0);
  ir.steps.forEach((step, i) => {
    if (step.kind !== 'note' || step.side !== 'over' || ir.noteWidth) return;
    const { left, right } = spanOf(step);
    const perChar = estimateTextWidth(step.text, FONT) / step.text.length;
    const fits = Math.floor((spanWidth(left, right) - NOTE_PAD) / perChar);
    if (fits > NOTE_CHARS) labels[i] = block(step.text, fits);
  });

  // ── Steps ────────────────────────────────────────────────────────────
  let minX = -headW[0] / 2;
  let maxX = Math.max(...xs.map((x, i) => x + headW[i] / 2));
  const messages: string[] = [];
  const frames: string[] = [];
  const frameLabels: string[] = [];
  const stepY: number[] = [];

  interface Frame {
    top: number;
    minX: number;
    maxX: number;
    name: string;
    label: Block;
    branches: { y: number; label: Block }[];
  }
  const open: Frame[] = [];
  const cover = (from: number, to: number) => {
    minX = Math.min(minX, from);
    maxX = Math.max(maxX, to);
    for (const f of open) {
      f.minX = Math.min(f.minX, from);
      f.maxX = Math.max(f.maxX, to);
    }
  };

  const activations = ir.activations ?? [];
  // Nested activations of one participant are drawn side by side.
  const depthOf = activations.map(
    (a, i) => activations.filter((b, j) => j < i && b.participant === a.participant && b.from <= a.from && b.to >= a.to).length,
  );
  const barOffset = (participant: string, step: number, dir: 1 | -1): number => {
    let offset = 0;
    activations.forEach((a, i) => {
      if (a.participant !== participant || step < a.from || step > a.to) return;
      const shift = (depthOf[i] * BAR_W) / 2;
      offset = dir === 1 ? Math.max(offset, shift + BAR_W / 2) : Math.min(offset, shift - BAR_W / 2);
    });
    return offset;
  };

  const drawMessage = (msg: SequenceMessage, i: number, y: number): number => {
    const a = index.get(msg.from);
    const b = index.get(msg.to);
    if (a === undefined || b === undefined) return y;
    const label = labels[i];
    const dash = msg.arrow === 'reply' ? ' stroke-dasharray="5 4"' : msg.arrow === 'async' ? ' stroke-dasharray="8 3"' : '';
    const head = msg.arrow === 'cross' ? 'seq-cross' : msg.arrow === 'async' ? 'seq-open' : 'arr';
    const attrs =
      `stroke="${c.line}" stroke-width="${1.4 * (common.edgeScale ?? 1)}" fill="none"${dash}` +
      `${msg.bidirectional ? ` marker-start="url(#${head})"` : ''} marker-end="url(#${head})"`;
    const text = `font-size="${FONT}" font-weight="500" fill="${c.label}"`;

    if (a === b) {
      const x = xs[a] + barOffset(msg.from, i, 1);
      const h = Math.max(24, label.text.length * LINE_H + 6);
      const top = y + 10;
      messages.push(`<path d="M ${x} ${top} h ${SELF_LOOP_W} v ${h} h ${-SELF_LOOP_W}" stroke-linejoin="round" ${attrs}/>`);
      messages.push(textAt(label, x + SELF_LOOP_W + 8, top + h / 2 + 4 - ((label.text.length - 1) * LINE_H) / 2, text));
      cover(xs[a], x + SELF_LOOP_W + 12 + label.width);
      stepY[i] = top;
      return top + h + 10;
    }
    const dir = a < b ? 1 : -1;
    const x1 = xs[a] + barOffset(msg.from, i, dir);
    const x2 = xs[b] + barOffset(msg.to, i, dir === 1 ? -1 : 1);
    const lineY = y + label.text.length * LINE_H + 12;
    messages.push(textAt(label, (xs[a] + xs[b]) / 2, y + 14, `text-anchor="middle" ${text}`));
    messages.push(`<path d="M ${x1} ${lineY} H ${x2}" ${attrs}/>`);
    cover(Math.min(xs[a], xs[b]), Math.max(xs[a], xs[b]));
    stepY[i] = lineY;
    return lineY + 12;
  };

  const drawNote = (note: SequenceNote, i: number, y: number): number => {
    const { at, left, right } = spanOf(note);
    if (at.length === 0) return y;
    const label = labels[i];
    const error = isError(note);
    const colors = error ? c.error : c.note;
    let w = Math.max(80, Math.ceil(label.width) + NOTE_PAD);
    let x: number;
    if (note.side === 'over') {
      w = Math.max(w, spanWidth(left, right));
      x = (left + right - w) / 2;
    } else {
      x = note.side === 'left' ? left - 14 - w : right + 14;
    }
    const h = label.text.length * LINE_H + 14;
    const top = y + 8;
    messages.push(`<rect x="${x}" y="${top}" width="${w}" height="${h}" rx="4" fill="${colors.fill}" stroke="${colors.border}" stroke-width="${error ? 2.5 : 1}"/>`);
    messages.push(textAt(label, x + w / 2, top + 18, `text-anchor="middle" font-size="${FONT}" fill="${colors.text}"`));
    cover(x, x + w);
    stepY[i] = top + h;
    return top + h + 8;
  };

  const closeFrame = (y: number): number => {
    const f = open.pop();
    if (!f) return y;
    const tabW = estimateTextWidth(f.name, FONT) + 16;
    const empty = f.minX > f.maxX;
    // The tab sits left of the first lifeline, clear of activation bars.
    const left = (empty ? xs[0] : f.minX) - Math.max(FRAME_PAD, tabW);
    const longest = Math.max(tabW + 12 + f.label.width, ...f.branches.map((b) => tabW + 12 + b.label.width));
    const right = Math.max((empty ? xs[0] : f.maxX) + FRAME_PAD, left + longest + 10);
    const bottom = y + 6;
    // Painted over the activation bars, on a backing that keeps them legible.
    const drawLabel = (b: Block, baseline: number) => {
      if (!b.text.length) return;
      const x = left + tabW + 12;
      frameLabels.push(
        `<rect x="${x - 3}" y="${baseline - 11}" width="${b.width + 6}" height="${b.text.length * LINE_H}" fill="${common.canvasBg}"/>` +
          textAt(b, x, baseline, `font-size="${FONT}" font-style="italic" fill="${c.label}"`),
      );
    };
    drawLabel(f.label, f.top + 14);
    for (const b of f.branches) drawLabel(b.label, b.y + 15);
    frames.push(
      `<rect x="${left}" y="${f.top}" width="${right - left}" height="${bottom - f.top}" rx="6" fill="none" stroke="${c.life}" stroke-width="1.5"/>` +
        `<path d="M ${left} ${f.top + 6} a 6 6 0 0 1 6 -6 H ${left + tabW} V ${f.top + 13} l -7 7 H ${left} Z" fill="${c.tab}"/>` +
        `<text x="${left + 7}" y="${f.top + 14}" font-size="${FONT}" font-weight="700" fill="${common.text}">${escXml(f.name)}</text>` +
        f.branches
          .map(
            (b) =>
              `<path d="M ${left} ${b.y} H ${right}" stroke="${c.life}" stroke-width="1.5" stroke-dasharray="6 4"/>`,
          )
          .join(''),
    );
    cover(left, right);
    return bottom + 8;
  };

  const title = ir.title ? block(ir.title, 80, 15) : undefined;
  const headTop = title ? title.text.length * 20 + 12 : 0;
  let y = headTop + headH + 8;
  ir.steps.forEach((step, i) => {
    stepY[i] = y;
    const first = messages.length;
    switch (step.kind) {
      case 'message':
        y = drawMessage(step, i, y);
        messages.push(focus.show(messages.splice(first).join(''), step, ...(byMessage ? [] : [step.from, step.to])));
        break;
      case 'note':
        y = drawNote(step, i, y);
        // Errors are there to be seen, so they never fade.
        if (!isError(step)) messages.push(focus.show(messages.splice(first).join(''), ...(byMessage ? [] : step.participants)));
        break;
      case 'block-start': {
        const label = block(step.label, 60);
        open.push({ top: y + 6, minX: Infinity, maxX: -Infinity, name: step.block, label, branches: [] });
        y += 24 + Math.max(0, label.text.length - 1) * LINE_H;
        break;
      }
      case 'block-branch': {
        const label = block(step.label, 60);
        open[open.length - 1]?.branches.push({ y: y + 4, label });
        y += label.text.length ? 14 + label.text.length * LINE_H : 10;
        break;
      }
      case 'block-end':
        y = closeFrame(y);
        break;
    }
  });
  while (open.length) y = closeFrame(y);

  // ── Assemble, back to front ──────────────────────────────────────────
  const footTop = y + 14;
  const bottom = footTop + headH;
  if (title) {
    const middle = (minX + maxX) / 2;
    minX = Math.min(minX, middle - title.width / 2);
    maxX = Math.max(maxX, middle + title.width / 2);
  }
  const width = Math.round(maxX - minX + padding * 2);
  const height = Math.round(bottom + padding * 2);

  const line = `fill="none" stroke="${c.line}" stroke-width="1.5"`;
  const parts = [
    svgOpen(minX - padding, -padding, width, height, common.canvasBg, ir.title || 'Sequence diagram'),
    '<defs>',
    arrowDef('arr', c.line),
    `<marker id="seq-open" viewBox="0 0 10 10" refX="9" refY="5" markerUnits="userSpaceOnUse" markerWidth="12" markerHeight="12" orient="auto-start-reverse"><path d="M 1 1 L 9 5 L 1 9" ${line}/></marker>`,
    `<marker id="seq-cross" viewBox="0 0 10 10" refX="9" refY="5" markerUnits="userSpaceOnUse" markerWidth="12" markerHeight="12" orient="auto-start-reverse"><path d="M 1 1 L 9 9 M 9 1 L 1 9" ${line}/></marker>`,
    '</defs>',
  ];
  if (title) {
    parts.push(textAt(title, (minX + maxX) / 2, 14, `text-anchor="middle" font-size="15" font-weight="600" fill="${common.text}"`, 20));
  }
  xs.forEach((x, i) => {
    parts.push(focus.show(`<line x1="${x}" x2="${x}" y1="${headTop + headH}" y2="${footTop}" stroke="${c.life}" stroke-width="1" stroke-dasharray="4 4"/>`, ir.participants[i].id));
  });
  // Frames close inside out; paint the outer ones first.
  parts.push(...frames.reverse());
  activations.forEach((a, i) => {
    const p = index.get(a.participant);
    if (p === undefined || stepY[a.from] === undefined) return;
    const x = xs[p] - BAR_W / 2 + (depthOf[i] * BAR_W) / 2;
    const h = Math.max(12, (stepY[a.to] ?? stepY[a.from]) - stepY[a.from]);
    parts.push(focus.show(`<rect x="${x}" y="${stepY[a.from]}" width="${BAR_W}" height="${h}" rx="2" fill="${c.tab}" stroke="${c.line}" stroke-width="1"/>`, a.participant));
  });
  parts.push(...frameLabels, ...messages);
  for (const top of [headTop, footTop]) {
    ir.participants.forEach((p, i) => {
      const lines = heads[i].text.length;
      const head = `<rect x="${xs[i] - headW[i] / 2}" y="${top}" width="${headW[i]}" height="${headH}" rx="6" fill="${c.head}" stroke="${c.headBorder}" stroke-width="1"/>`;
      parts.push(focus.show(
        (brand ? withShadow(head, dark) : head) +
          textAt(heads[i], xs[i], top + headH / 2 + 4 - ((lines - 1) * HEAD_LINE_H) / 2, `text-anchor="middle" font-size="12" font-weight="600" fill="${c.headText}"`, HEAD_LINE_H),
        p.id,
      ));
    });
  }
  parts.push('</svg>');
  return applyLook(parts.join(''), options.look);
}
