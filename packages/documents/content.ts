import { policy } from '../core/policy.ts';
import { invalid } from '../core/errors.ts';
export type Span = {
    pageNumber: number;
    polygon?: number[];
    coordinateSpace?: 'normalized';
};
export type Block = {
    kind: 'text' | 'table';
    text: string;
    pageNumber: number;
    section?: string;
    source?: {
        spans?: Span[];
        method?: 'pdf_text' | 'ocr';
        confidence?: number;
        table?: number;
        row?: number;
        cells?: string[];
        headers?: string[];
    };
};
export type ParsedDocument = {
    pageCount: number;
    parser: string;
    blocks: Block[];
    warnings: string[];
};
export type Chunk = Block & {
    ordinal: number;
};
export function normalizeText(text: string) { return text.normalize('NFKC').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').replace(/[ \t]+/g, ' ').trim(); }
export function chunkText(raw: string, max: number = policy.chunkChars, overlap: number = policy.overlapChars): string[] {
    if (max < 64 || overlap < 0 || overlap >= max / 2)
        throw new RangeError('Invalid chunk policy');
    const text = normalizeText(raw);
    if (!text)
        return [];
    const output: string[] = [];
    let start = 0;
    while (start < text.length) {
        let end = Math.min(text.length, start + max);
        if (end < text.length) {
            const sample = text.slice(start, end);
            const boundary = Math.max(sample.lastIndexOf('\n\n'), sample.lastIndexOf('. '), sample.lastIndexOf('\n'), sample.lastIndexOf(' '));
            if (boundary > max * 0.6)
                end = start + boundary + 1;
        }
        const part = text.slice(start, end).trim();
        if (part)
            output.push(part);
        if (end === text.length)
            break;
        const next = Math.max(start + 1, end - overlap);
        start = next;
    }
    return output;
}
/** Retain row/column alignment. Never invent header semantics for a headerless table. */
export function tableBlocks(rows: string[][], pageNumber: number, table: number, section?: string, hasHeader = true): Block[] {
    const width = Math.max(0, ...rows.map(r => r.length));
    if (!width || !rows.length)
        return [];
    const first = rows[0] ?? [];
    const headers = Array.from({ length: width }, (_, i) => hasHeader ? (normalizeText(first[i] ?? '') || `Column ${i + 1}`) : `Column ${i + 1}`);
    const blocks: Block[] = [];
    for (let i = hasHeader ? 1 : 0; i < rows.length; i++) {
        const cells = Array.from({ length: width }, (_, c) => normalizeText(rows[i]?.[c] ?? ''));
        if (!cells.some(Boolean))
            continue;
        const text = `Table ${table + 1}, row ${i + 1}\n` + headers.map((h, c) => `${h}: ${cells[c] || '[empty]'}`).join('\n');
        blocks.push({ kind: 'table', text, pageNumber, section, source: { table, row: i + 1, cells, headers, spans: [{ pageNumber }] } });
    }
    return blocks;
}
export function buildChunks(parsed: ParsedDocument): Chunk[] {
    const result: Chunk[] = [];
    for (const block of parsed.blocks) {
        const prefix = block.section ? `Section: ${block.section}\n` : '';
        const parts = block.kind === 'table' && block.text.length <= policy.chunkChars * 2 ? [normalizeText(block.text)] : chunkText(block.text, policy.chunkChars, policy.overlapChars);
        for (const part of parts) {
            if (!part)
                continue;
            result.push({ ...block, text: prefix + part, ordinal: result.length });
            if (result.length > policy.maxChunks)
                throw invalid('This document exceeds the searchable content limit.', 'TOO_MANY_CHUNKS');
        }
    }
    if (!result.length)
        throw invalid('No reliably readable text was found. Try a clearer or text-based PDF.', 'NO_TEXT');
    return result;
}
