import { normalizeText, tableBlocks } from './content.ts';
import type { Block } from './content.ts';
import { columnBands } from './table-bands.ts';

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
    return cells.some(Boolean) ? cells : undefined;
}

function polygon(words: Word[], page: PositionedPage): number[] {
    const left = Math.min(...words.map(w => w.x)) / page.width, top = Math.min(...words.map(w => w.y)) / page.height;
    const r = Math.max(...words.map(right)) / page.width, bottom = Math.max(...words.map(w => w.y + w.h)) / page.height;
    return [left, top, r, top, r, bottom, left, bottom].map(v => Math.min(1, Math.max(0, v)));
}

/** Recover table rows from repeated aligned columns. For wrapped text, use the
 * first-column row anchors and attach only unambiguous nearby continuations. */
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
        if (header.cells.length < 2 || header.cells.length > 12 || header.cells.some(c => !/\p{L}/u.test(c.text) || numeric(c.text) || c.text.length > 64 || c.text.split(/\s+/).length > 8)) continue;
        // Native PDFs can right-align a numeric value far from its heading,
        // or vertically center one cell against a multi-line neighbouring cell.
        // Require stable column intervals and complete row bands before consuming
        // words. Keep the older conservative edge matcher as a fallback, and
        // do not loosen the OCR acceptance rules.
        const banded = method === 'pdf_text' ? columnBands<Cell,Row>(rows,i,height,page.width) : undefined;
        if (banded) {
            const previous = rows[i-1];
            const section = previous?.cells.length === 1 && header.y - previous.y <= height * 5 && previous.cells[0]!.text.length <= 100 ? previous.cells[0]!.text : undefined;
            const extracted = tableBlocks(banded.matrix,pageNumber,table++,section);
            for (const [k,block] of extracted.entries()) {
                const group=banded.groups[k];
                if(!group)continue;
                const words=group.flatMap(r=>r.row.words);
                blocks.push({...block,source:{...block.source,...source(words),spans:[...source(header.words).spans,...source(words).spans]}});
            }
            for(const word of [...header.words,...banded.groups.flatMap(g=>g.flatMap(r=>r.row.words))])consumed.add(word);
            i=banded.end;
            continue;
        }
        const aligned: { row: Row; cells: (Cell | undefined)[]; index: number }[] = [];
        for (let j = i + 1; j < rows.length; j++) {
            const row = rows[j]!;
            // Generously spaced report tables may have 3.5 line-heights between rows.
            if (row.y - rows[j - 1]!.y > height * 4.8) break;
            const cells = align(row, header.cells, height * 1.5);
            if (!cells || cells.some(c => (c?.text.length ?? 0) > 200)) break;
            // A lone first-column item is not a continuation: it is often a heading.
            if (cells[0] && cells.filter(Boolean).length === 1) break;
            aligned.push({ row, cells, index: j });
        }
        const anchors = aligned.filter(r => r.cells[0] && r.cells.filter(Boolean).length >= 2);
        if (anchors.length < 2) continue;
        const grouped = anchors.map(a => ({ anchor: a, rows: [a] }));
        let unresolved = false;
        for (const continuation of aligned.filter(r => !anchors.includes(r))) {
            const nearest = grouped.map(g => ({ g, d: Math.abs(g.anchor.row.y - continuation.row.y) })).sort((a,b) => a.d - b.d);
            const best = nearest[0];
            if (!best || best.d > height * 1.45 || (nearest[1] && nearest[1].d - best.d < height * .4)) { unresolved = true; break; }
            best.g.rows.push(continuation);
        }
        if (unresolved) { ambiguous = true; continue; }
        const matrix = [header.cells.map(c => c.text), ...grouped.map(g => header.cells.map((_, col) => g.rows.sort((a,b) => a.row.y - b.row.y).map(r => r.cells[col]?.text ?? '').filter(Boolean).join(' ')))];
        const data = matrix.slice(1);
        const complete = data.filter(r => r.every(Boolean)).length;
        const numericColumn = header.cells.some((_, col) => data.filter(r => numeric(r[col] ?? '')).length >= Math.max(2, Math.ceil(data.length * .75)));
        // Text-only architecture/permission tables are valid too. Require distinct,
        // short row keys and clear row spacing; reject parallel narrative columns.
        const keys = data.map(r => r[0] ?? '');
        const rowGaps = anchors.slice(1).map((a,k) => a.row.y - anchors[k]!.row.y);
        const textualTable = complete === data.length && new Set(keys).size === keys.length && keys.every(k => k.length <= 64 && k.split(/\s+/).length <= 6 && !/[.!?;]$/.test(k)) && median(rowGaps) >= height * 1.8;
        if (complete < 2 || (!numericColumn && !textualTable)) { ambiguous = true; i = aligned.at(-1)!.index; continue; }
        const previous = rows[i-1];
        const section = previous?.cells.length === 1 && header.y - previous.y <= height * 5 && previous.cells[0]!.text.length <= 100 ? previous.cells[0]!.text : undefined;
        const extracted = tableBlocks(matrix, pageNumber, table++, section);
        for (const [k, block] of extracted.entries()) {
            const group = grouped[k];
            if (!group) continue;
            const words = group.rows.flatMap(r => r.row.words);
            blocks.push({ ...block, source: { ...block.source, ...source(words), spans: [...source(header.words).spans, ...source(words).spans] } });
        }
        for (const word of [...header.words, ...aligned.flatMap(r => r.row.words)]) consumed.add(word);
        i = aligned.at(-1)!.index;
    }
    // Isolated running headers/footers do not constitute a failed table.
    const unresolvedRows = rows.filter(r => r.cells.length >= 2 && r.words.some(w => !consumed.has(w)));
    if (unresolvedRows.some((r,i) => i > 0 && r.y - unresolvedRows[i-1]!.y <= height * 4.8)) ambiguous = true;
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
    blocks.sort((a,b) => (a.source?.spans?.[0]?.polygon?.[1] ?? 0) - (b.source?.spans?.[0]?.polygon?.[1] ?? 0));
    return { blocks, ambiguous };
}

export function ocrQuality(words: Word[]): boolean {
    if (!words.length) return false;
    const mean = words.reduce((s, w) => s + w.confidence, 0) / words.length;
    return mean >= 80 && words.filter(w => w.confidence < 50).length / words.length <= .1 && !words.some(w => /\d/.test(w.text) && w.confidence < 70);
}
