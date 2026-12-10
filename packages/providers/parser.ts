import { PDFParse, PasswordException } from 'pdf-parse';
import { config } from '../core/config.ts';
import { policy } from '../core/policy.ts';
import { AppError, invalid } from '../core/errors.ts';
import { normalizeText, tableBlocks } from '../documents/content.ts';
import type { Block, ParsedDocument } from '../documents/content.ts';
import { setTimeout as sleep } from 'node:timers/promises';
interface Region {
    pageNumber: number;
    polygon?: number[];
}
interface LayoutResult {
    pages: {
        pageNumber: number;
        lines?: {
            content: string;
        }[];
    }[];
    paragraphs?: {
        content: string;
        role?: string;
        boundingRegions?: Region[];
    }[];
    tables?: {
        rowCount: number;
        columnCount: number;
        cells: {
            rowIndex: number;
            columnIndex: number;
            rowSpan?: number;
            columnSpan?: number;
            kind?: string;
            content: string;
            boundingRegions?: Region[];
        }[];
        boundingRegions?: Region[];
    }[];
}
async function localParse(parser: PDFParse, pageCount: number): Promise<ParsedDocument> {
    const text = await parser.getText();
    const blocks: Block[] = [];
    const warnings: string[] = [];
    const readable = new Set<number>();
    for (const page of text.pages) {
        const content = normalizeText(page.text);
        if (content) {
            readable.add(page.num);
            blocks.push({ kind: 'text', text: content, pageNumber: page.num });
        }
    }
    try {
        const tables = await parser.getTable();
        for (const page of tables.pages)
            for (const [index, table] of page.tables.entries())
                blocks.push(...tableBlocks(table, page.num, index, undefined, true));
    }
    catch {
        warnings.push('Some table structures could not be extracted. Check original PDF pages.');
    }
    if (readable.size < pageCount)
        warnings.push(`${pageCount - readable.size} page(s) had no extractable text. Configure OCR for scanned pages.`);
    return { pageCount, parser: 'pdf-parse-2', blocks, warnings };
}
function normalizeLayout(result: LayoutResult, pageCount: number): ParsedDocument {
    const blocks: Block[] = [];
    const warnings: string[] = [];
    let section: string | undefined;
    for (const paragraph of result.paragraphs ?? []) {
        const spans = paragraph.boundingRegions ?? [];
        const pageNumber = spans[0]?.pageNumber;
        if (!pageNumber || !paragraph.content.trim())
            continue;
        if (paragraph.role === 'title' || paragraph.role === 'sectionHeading')
            section = paragraph.content;
        blocks.push({ kind: 'text', text: paragraph.content, pageNumber, section, source: { spans } });
    }
    if (!blocks.length)
        for (const page of result.pages) {
            const text = page.lines?.map(l => l.content).join('\n') ?? '';
            if (text.trim())
                blocks.push({ kind: 'text', text, pageNumber: page.pageNumber });
        }
    for (const [tableIndex, table] of (result.tables ?? []).entries()) {
        if (table.rowCount * table.columnCount > 100000) {
            warnings.push('A very large table was not reconstructed.');
            continue;
        }
        const headerCells = table.cells.filter(c => c.kind === 'columnHeader');
        const headers = Array.from({ length: table.columnCount }, (_, col) => headerCells.filter(c => col >= c.columnIndex && col < c.columnIndex + (c.columnSpan ?? 1)).map(c => normalizeText(c.content)).filter(Boolean).join(' / ') || `Column ${col + 1}`);
        const rows = new Map<number, typeof table.cells>();
        for (const cell of table.cells) {
            if (cell.kind === 'columnHeader')
                continue;
            const group = rows.get(cell.rowIndex) ?? [];
            group.push(cell);
            rows.set(cell.rowIndex, group);
        }
        for (const [row, cells] of rows) {
            const spans = cells.flatMap(c => c.boundingRegions ?? []);
            const pageNumber = spans[0]?.pageNumber ?? table.boundingRegions?.[0]?.pageNumber;
            if (!pageNumber)
                continue;
            const vals = Array.from({ length: table.columnCount }, (_, col) => cells.filter(c => col >= c.columnIndex && col < c.columnIndex + (c.columnSpan ?? 1)).map(c => normalizeText(c.content)).join(' / '));
            const body = headers.map((h, i) => `${h}: ${vals[i] || '[empty]'}`).join('\n');
            if (vals.some(Boolean))
                blocks.push({ kind: 'table', pageNumber, text: `Table ${tableIndex + 1}, row ${row + 1}\n${body}`, source: { table: tableIndex, row: row + 1, cells: vals, headers, spans } });
        }
    }
    const seen = new Set(blocks.map(b => b.pageNumber));
    if (result.pages.length !== pageCount)
        throw invalid('The layout provider did not return every PDF page. Verify its page limits and tier.', 'INCOMPLETE_LAYOUT');
    if (seen.size < pageCount)
        warnings.push(`${pageCount - seen.size} page(s) contained no readable blocks.`);
    return { pageCount, parser: 'azure-layout-2024-11-30', blocks, warnings };
}
async function azureParse(bytes: Buffer, pageCount: number, signal: AbortSignal): Promise<ParsedDocument> {
    const endpoint = new URL(config.AZURE_DOCUMENT_INTELLIGENCE_ENDPOINT!);
    if (endpoint.protocol !== 'https:')
        throw new Error('Document Intelligence requires HTTPS');
    const url = new URL('/documentintelligence/documentModels/prebuilt-layout:analyze', endpoint);
    url.searchParams.set('api-version', '2024-11-30');
    url.searchParams.set('stringIndexType', 'utf16CodeUnit');
    const headers = { 'Ocp-Apim-Subscription-Key': config.AZURE_DOCUMENT_INTELLIGENCE_KEY! };
    const response = await fetch(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/pdf' }, body: new Uint8Array(bytes), signal, redirect: 'error' });
    if (!response.ok)
        throw new AppError(response.status === 429 ? 503 : 502, 'LAYOUT_PROVIDER_FAILED', 'Document analysis service could not accept the file.', response.status === 429 || response.status >= 500);
    const operation = response.headers.get('operation-location');
    if (!operation)
        throw new Error('Missing analysis operation');
    const resultUrl = new URL(operation);
    if (resultUrl.origin !== endpoint.origin || !resultUrl.pathname.includes('/analyzeResults/'))
        throw new Error('Unexpected analysis operation origin');
    try {
        while (true) {
            await sleep(2000, undefined, { signal });
            const r = await fetch(resultUrl, { headers, signal, redirect: 'error' });
            if (r.status === 429 || r.status >= 500) {
                await sleep(3000, undefined, { signal });
                continue;
            }
            if (!r.ok)
                throw new AppError(502, 'LAYOUT_PROVIDER_FAILED', 'Document analysis failed.', true);
            const data = await r.json() as {
                status: string;
                analyzeResult?: LayoutResult;
            };
            if (data.status === 'succeeded' && data.analyzeResult)
                return normalizeLayout(data.analyzeResult, pageCount);
            if (data.status === 'failed')
                throw invalid('The layout provider could not read this PDF.', 'LAYOUT_FAILED');
        }
    }
    finally {
        try {
            const removed = await fetch(resultUrl, { method: 'DELETE', headers, signal: AbortSignal.timeout(10000), redirect: 'error' });
            if (!removed.ok && removed.status !== 404)
                console.warn('Layout result cleanup was not confirmed');
        }
        catch {
            console.warn('Layout result cleanup was not confirmed');
        }
    }
}
export async function parsePdf(bytes: Buffer, signal: AbortSignal): Promise<ParsedDocument> {
    const parser = new PDFParse({ data: new Uint8Array(bytes) });
    try {
        const info = await parser.getInfo();
        if (info.total < 1 || info.total > policy.maxPages)
            throw invalid(`Upload a PDF with 1–${policy.maxPages} pages.`, 'PAGE_LIMIT');
        if (signal.aborted)
            throw signal.reason;
        return config.AZURE_DOCUMENT_INTELLIGENCE_ENDPOINT ? await azureParse(bytes, info.total, signal) : await localParse(parser, info.total);
    }
    catch (e) {
        if (e instanceof PasswordException)
            throw invalid('Remove password protection before uploading.', 'PDF_ENCRYPTED');
        if (e instanceof AppError)
            throw e;
        if (signal.aborted)
            throw new AppError(503, 'PARSER_TIMEOUT', 'Document processing timed out.', true);
        throw invalid('This PDF could not be parsed. Verify the file or try a different copy.', 'PDF_UNREADABLE');
    }
    finally {
        await parser.destroy().catch(() => { });
    }
}
