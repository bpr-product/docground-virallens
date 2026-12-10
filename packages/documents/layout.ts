import { normalizeText, tableBlocks } from './content.ts';
import type { Block } from './content.ts';

/** Common coordinate representation for Poppler and Tesseract word boxes. */
export type Word = { text: string; x: number; y: number; w: number; h: number; flow: string; line: string; confidence: number };
export type PositionedPage = { width: number; height: number; words: Word[] };
export type ExtractionMethod = 'pdf_text' | 'ocr';
const median = (n: number[]) => { const a = [...n].sort((x, y) => x - y); return a[Math.floor(a.length / 2)] ?? 0; };

/** Both native tools emit TSV word rows (level 5), with different grouping columns. */
export function readPositionedPages(tsv: string, mode: 'poppler' | 'tesseract'): Map<number, PositionedPage> {
    const pages = new Map<number, PositionedPage>();
    for (const line of tsv.split(/\r?\n/)) {
        const f = line.split('\t');
        const level = Number(f[0]), page = Number(f[1]);
        if (!Number.isSafeInteger(page) || page < 1 || (level !== 1 && level !== 5) || f.length < 11) continue;
        const [x, y, w, h] = f.slice(6, 10).map(Number) as [number, number, number, number];
        if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) continue;
        if (level === 1) { pages.set(page, { width: w, height: h, words: [] }); continue; }
        const p = pages.get(page), text = normalizeText(f.slice(11).join('\t'));
        if (!p || !text) continue;
        const confidence = Number(f[10]);
        if (!Number.isFinite(confidence)) continue;
        const flow = mode === 'poppler' ? `${f[3]}:${f[2]}` : `${f[2]}:${f[3]}`;
        p.words.push({ text, x, y, w, h, flow, line: `${flow}:${f[4]}`, confidence });
    }
    return pages;
}

type Cell = { words: Word[]; left: number; right: number; text: string };
type Row = { y: number; cells: Cell[]; words: Word[] };
const right = (w: Word) => w.x + w.w;
function makeCell(words: Word[]): Cell { return { words, left: Math.min(...words.map(w => w.x)), right: Math.max(...words.map(right)), text: words.map(w => w.text).join(' ') }; }

function physicalRows(words: Word[], height: number): Row[] {
    const rows: { center: number; words: Word[] }[] = [];
    for (const word of [...words].sort((a, b) => (a.y + a.h / 2) - (b.y + b.h / 2) || a.x - b.x)) {
        const center = word.y + word.h / 2;
        const prev = rows.at(-1);
        if (prev && Math.abs(center - prev.center) <= height * 0.55) prev.words.push(word);
        else rows.push({ center, words: [word] });
    }
    return rows.map(r => {
        const words = r.words.sort((a, b) => a.x - b.x);
        const groups: Word[][] = [];
        let end = -Infinity;
        for (const word of words) {
            if (!groups.length || word.x - end > height * 1.65) groups.push([]);
            groups.at(-1)!.push(word);
            end = Math.max(end, right(word));
        }
        return { y: r.center, cells: groups.map(makeCell), words };
    });
}

const numeric = (s: string) => /^\s*(?:[\p{Sc}+\-−(]\s*)?\d[\d.,:/%\s\-–)]*(?:[\p{L}\p{Sc}]+)?\s*$/u.test(s) && /\d/u.test(s);
/** Match each cell to exactly one header column. Reject ambiguous or crossing matches. */
function align(row: Row, header: Cell[], tolerance: number): (Cell | undefined)[] | undefined {
    const cells: (Cell | undefined)[] = Array(header.length).fill(undefined);
    let previous = -1;
    for (const cell of row.cells) {
        const possible = header.map((h, i) => ({ i, distance: Math.min(Math.abs(h.left - cell.left), Math.abs(h.right - cell.right), Math.abs((h.left + h.right - cell.left - cell.right) / 2)) })).filter(x => x.distance <= tolerance).sort((a, b) => a.distance - b.distance);
        const best = possible[0];
        if (!best || best.i <= previous || (possible[1] && possible[1].distance - best.distance < tolerance * .25)) return;
        cells[best.i] = cell; previous = best.i;
    }
    return cells.filter(Boolean).length >= 2 ? cells : undefined;
}

function polygon(words: Word[], page: PositionedPage): number[] {
    const left = Math.min(...words.map(w => w.x)) / page.width, top = Math.min(...words.map(w => w.y)) / page.height;
    const r = Math.max(...words.map(right)) / page.width, bottom = Math.max(...words.map(w => w.y + w.h)) / page.height;
    return [left, top, r, top, r, bottom, left, bottom].map(v => Math.min(1, Math.max(0, v)));
}

/**
 * Conservative simple-table recovery: require repeated aligned rows and a plausible
 * textual header with a numeric data column. Never infer missing semantic headers.
 * Ambiguous layouts remain reading-order text, not fabricated header/value pairs.
 */
export function blocksFromPage(page: PositionedPage, pageNumber: number, method: ExtractionMethod): { blocks: Block[]; ambiguous: boolean } {
    const blocks: Block[] = [];
    if (!page.words.length) return { blocks, ambiguous: false };
    const height = Math.max(1, median(page.words.map(w => w.h)));
    const rows = physicalRows(page.words, height), consumed = new Set<Word>();
    const confidence = method === 'ocr' ? Math.round(page.words.reduce((s, w) => s + w.confidence, 0) / page.words.length) : undefined;
    const source = (words: Word[]) => ({ method, ...(confidence === undefined ? {} : { confidence }), spans: [{ pageNumber, polygon: polygon(words, page), coordinateSpace: 'normalized' as const }] });
    let table = 0, ambiguous = false;
    for (let i = 0; i < rows.length; i++) {
        const header = rows[i]!;
        if (header.cells.length < 2 || header.cells.length > 12 || header.cells.some(c => !/\p{L}/u.test(c.text) || numeric(c.text) || c.text.length > 64)) continue;
        const aligned: { row: Row; cells: (Cell | undefined)[] }[] = [];
        for (let j = i + 1; j < rows.length; j++) {
            const row = rows[j]!;
            if (row.y - rows[j - 1]!.y > height * 3.3) break;
            const cells = align(row, header.cells, height * 1.5);
            if (!cells || cells.some(c => (c?.text.length ?? 0) > 150)) break;
            aligned.push({ row, cells });
        }
        if (aligned.length < 2) continue;
        const numericColumn = header.cells.some((_, col) => aligned.filter(r => r.cells[col] && numeric(r.cells[col]!.text)).length >= Math.max(2, Math.ceil(aligned.length * .75)));
        const complete = aligned.filter(r => r.cells.every(Boolean)).length;
        if (!numericColumn || complete < 2) { ambiguous = true; i += aligned.length; continue; }
        const matrix = [header.cells.map(c => c.text), ...aligned.map(r => r.cells.map(c => c?.text ?? ''))];
        const extracted = tableBlocks(matrix, pageNumber, table++);
        for (const [k, block] of extracted.entries()) {
            const row = aligned[k];
            if (!row) continue;
            blocks.push({ ...block, source: { ...block.source, ...source(row.row.words), spans: [...source(header.words).spans, ...source(row.row.words).spans] } });
        }
        for (const word of [...header.words, ...aligned.flatMap(r => r.row.words)]) consumed.add(word);
        i += aligned.length;
    }
    // Unresolved repeated separated cells may be a complex or headerless table.
    if (rows.filter(r => r.cells.length >= 2 && r.words.some(w => !consumed.has(w))).length >= 2) ambiguous = true;
    // Native reading order is preserved for prose and separate text columns.
    const flows = new Map<string, Word[]>();
    for (const word of page.words) {
        if (consumed.has(word)) continue;
        const group = flows.get(word.flow) ?? [];
        group.push(word); flows.set(word.flow, group);
    }
    for (const group of flows.values()) {
        const lines = new Map<string, Word[]>();
        for (const word of group) { const words = lines.get(word.line) ?? []; words.push(word); lines.set(word.line, words); }
        const text = [...lines.values()].map(words => words.map(w => w.text).join(' ')).join('\n');
        if (text.trim()) blocks.push({ kind: 'text', text, pageNumber, source: source(group) });
    }
    return { blocks, ambiguous };
}

export function ocrQuality(words: Word[]): boolean {
    if (!words.length) return false;
    const mean = words.reduce((s, w) => s + w.confidence, 0) / words.length;
    return mean >= 80 && words.filter(w => w.confidence < 50).length / words.length <= .1 && !words.some(w => /\d/.test(w.text) && w.confidence < 70);
}
