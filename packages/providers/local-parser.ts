import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { AppError, invalid } from '../core/errors.ts';
import { trace, traced } from '../core/trace.ts';
import { policy } from '../core/policy.ts';
import { blocksFromPage, ocrQuality, readPositionedPages } from '../documents/layout.ts';
import type { PositionedPage } from '../documents/layout.ts';
import type { ParsedDocument } from '../documents/content.ts';

export const LOCAL_PARSER_VERSION = 'poppler-tesseract-v3';
const exec = promisify(execFile);
const linuxLimits = process.platform === 'linux' && existsSync('/usr/bin/prlimit');
const native = ['pdfinfo', 'pdftotext', 'pdftoppm', 'pdfimages', 'tesseract'] as const;
type Command = typeof native[number];

/** No shell, no caller-controlled flags or filenames, no provider secrets in child environment. */
async function run(command: Command, args: string[], directory: string, signal: AbortSignal, timeout = 60_000) {
    signal.throwIfAborted();
    try {
        if(process.platform==='linux'&&process.env.NODE_ENV==='production'&&!linuxLimits)throw new AppError(503,'PARSER_UNAVAILABLE','Native resource limiter is unavailable.');
        const executable=linuxLimits?'/usr/bin/prlimit':command;
        const boundedArgs=linuxLimits?['--as=402653184','--cpu='+String(Math.ceil(timeout/1000)+5),'--fsize=67108864','--nofile=64','--',command,...args]:args;
        const { stdout } = await exec(executable, boundedArgs, { cwd: directory, signal, timeout, killSignal: 'SIGKILL', maxBuffer: (process.env.DOCGROUND_FREE_HOSTING === '1' ? 8 : 24) * 1024 * 1024, encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8', HOME: directory, TMPDIR: directory, OMP_THREAD_LIMIT: '1' } });
        signal.throwIfAborted();
        return stdout;
    } catch (e) {
        if(e instanceof AppError)throw e;
        const error = e as { code?: string | number; killed?: boolean; stderr?: string };
        if (signal.aborted || error.killed) throw new AppError(503, 'PARSER_TIMEOUT', 'Document processing timed out or was interrupted.', true);
        if (error.code === 'ENOENT') throw new AppError(503, 'PARSER_UNAVAILABLE', 'Local document processing tools are unavailable. Contact the administrator.');
        if (/password|encrypted/i.test(error.stderr ?? '')) throw invalid('Remove password protection before uploading.', 'PDF_ENCRYPTED');
        if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw invalid('The document exceeds the extraction resource limit.', 'PARSER_LIMIT');
        throw invalid('A document processing tool could not read this PDF.', 'PDF_UNREADABLE');
    }
}

export async function withPdf<T>(bytes: Buffer, signal: AbortSignal, fn: (file: string, dir: string, pageCount: number) => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    if (!bytes.length || bytes.length > policy.uploadBytes) throw invalid('The file exceeds the upload limit.', 'FILE_SIZE');
    if (!bytes.subarray(0, 1024).includes(Buffer.from('%PDF-'))) throw invalid('Choose a valid PDF file.', 'PDF_UNREADABLE');
    const dir = await mkdtemp(join(tmpdir(), 'docground-pdf-'));
    try {
        const file = join(dir, 'document.pdf');
        await writeFile(file, bytes, { mode: 0o600, flag: 'wx' });
        const info = await run('pdfinfo', [file], dir, signal, 30_000);
        if (/^Encrypted:\s+yes\b/im.test(info)) throw invalid('Remove password protection before uploading.', 'PDF_ENCRYPTED');
        const pageCount = Number(info.match(/^Pages:\s+(\d+)\s*$/m)?.[1]);
        if (!Number.isSafeInteger(pageCount) || pageCount < 1 || pageCount > policy.maxPages) throw invalid(`Upload a PDF with 1–${policy.maxPages} pages.`, 'PAGE_LIMIT');
        trace('parser.pdf_validated', { pageCount, bytes: bytes.length });
        return await fn(file, dir, pageCount);
    } finally { await rm(dir, { recursive: true, force: true }); }
}

const needsOcr = (p: PositionedPage | undefined) => !p || p.words.length < 8 || p.words.some(w => /\uFFFD/.test(w.text));
/** Estimate placed image size from Poppler's pixel dimensions and PPI.
 * A substantial raster plus native text can be a mixed-content scanned page. */
export function imageAreas(list: string): Map<number, number> {
    const result = new Map<number, number>();
    for (const line of list.split(/\r?\n/)) {
        const parts = line.trim().split(/\s+/);
        if (parts[2] !== 'image' || parts.length < 14) continue;
        const page = Number(parts[0]), w = Number(parts[3]), h = Number(parts[4]);
        const xPpi = Number(parts[12]), yPpi = Number(parts[13]);
        if (!Number.isSafeInteger(page) || page < 1 || ![w, h, xPpi, yPpi].every(n => Number.isFinite(n) && n > 0)) continue;
        const area = w * h * 72 * 72 / xPpi / yPpi;
        // Use largest image, not a sum that could overcount overlapping masks/images.
        result.set(page, Math.max(result.get(page) ?? 0, area));
    }
    return result;
}
async function recognize(file: string, dir: string, page: number, signal: AbortSignal): Promise<PositionedPage | undefined> {
    const prefix = join(dir, 'page');
    const image = `${prefix}.png`;
    try {
        // Bound rendered pixels even for unusually sized PDF pages.
        await run('pdftoppm', ['-f', String(page), '-l', String(page), '-singlefile', '-scale-to', '2400', '-gray', '-png', file, prefix], dir, signal, 45_000);
        const tsv = await run('tesseract', [image, 'stdout', '-l', 'eng', '--psm', '3', 'tsv'], dir, signal, 60_000);
        return readPositionedPages(tsv, 'tesseract').get(1);
    } finally { await rm(image, { force: true }); }
}

export async function parseLocalFile(file: string, dir: string, pageCount: number, signal: AbortSignal): Promise<ParsedDocument> {
    const blocks: ParsedDocument['blocks'] = [], warnings: string[] = [];
    let extractedBytes=0;
    const ocrPages: number[] = [], uncertain: number[] = [], unreadable: number[] = [];
    const rasterAreas = imageAreas(await run('pdfimages', ['-list', file], dir, signal));
    for (let start = 1; start <= pageCount; start += 12) {
        signal.throwIfAborted();
        const end = Math.min(pageCount, start + 11);
        const tsv = await run('pdftotext', ['-f', String(start), '-l', String(end), '-tsv', '-enc', 'UTF-8', file, '-'], dir, signal);
        const pages = readPositionedPages(tsv, 'poppler');
        for (let page = start; page <= end; page++) {
            signal.throwIfAborted();
            const nativePage = pages.get(page);
            if ((nativePage?.words.length ?? 0) > 25000) throw invalid('A page exceeds the extraction word limit.', 'PARSER_LIMIT');
            let selected = nativePage, method: 'pdf_text' | 'ocr' = 'pdf_text';
            const substantialRaster = !!nativePage && (rasterAreas.get(page) ?? 0) / (nativePage.width * nativePage.height) >= .25;
            if (needsOcr(nativePage) || substantialRaster) {
                trace('parser.ocr_requested', { page, nativeWords: nativePage?.words.length ?? 0, substantialRaster });
                try {
                    const recognized = await traced('parser.ocr', { page }, () => recognize(file, dir, page, signal));
                    if ((recognized?.words.length ?? 0) > 25000) throw invalid('A page exceeds the extraction word limit.', 'PARSER_LIMIT');
                    if (recognized && ocrQuality(recognized.words) && (!nativePage?.words.length || nativePage.words.some(w => /\uFFFD/.test(w.text)) || recognized.words.length >= Math.max(8, nativePage.words.length + Math.max(5, Math.ceil(nativePage.words.length * .35))))) {
                        selected = recognized; method = 'ocr'; ocrPages.push(page);
                    } else if (!nativePage?.words.length || nativePage.words.some(w => /\uFFFD/.test(w.text))) {
                        unreadable.push(page); continue;
                    } else if (substantialRaster || (recognized && recognized.words.length > nativePage.words.length * 2)) { uncertain.push(page); }
                } catch (e) {
                    if (signal.aborted || !(e instanceof AppError) || e.status >= 500 || e.code === 'PARSER_LIMIT') throw e;
                    if (!nativePage?.words.length) { unreadable.push(page); continue; }
                    uncertain.push(page);
                }
            }
            if (!selected?.words.length) { unreadable.push(page); continue; }
            const result = blocksFromPage(selected, page, method);
            trace('parser.page', { page, method, words: selected.words.length, textBlocks: result.blocks.filter(b => b.kind === 'text').length, tableRows: result.blocks.filter(b => b.kind === 'table').length, ambiguous: result.ambiguous });
            extractedBytes+=Buffer.byteLength(JSON.stringify(result.blocks),'utf8');
            if(extractedBytes>policy.maxChunks*policy.chunkChars*2)throw invalid('This document exceeds the extraction byte limit.','PARSER_LIMIT');
            blocks.push(...result.blocks);
            if (result.ambiguous) uncertain.push(page);
            if (blocks.length > policy.maxChunks * 2) throw invalid('This document exceeds the extraction block limit.', 'PARSER_LIMIT');
        }
    }
    const pagesLabel = (p: number[]) => [...new Set(p)].slice(0, 20).join(', ') + (new Set(p).size > 20 ? ', …' : '');
    if (unreadable.length) warnings.push(`No reliable text extracted on page(s) ${pagesLabel(unreadable)}. These pages are not searchable.`);
    if (uncertain.length) warnings.push(`Some layout or OCR content on page(s) ${pagesLabel(uncertain)} may be incomplete. Verify the original PDF.`);
    if (ocrPages.length) warnings.push(`Local OCR used on page(s) ${pagesLabel(ocrPages)}. Verify recognized text against the original.`);
    return { pageCount, parser: LOCAL_PARSER_VERSION, blocks, warnings };
}

export function parseLocalPdf(bytes: Buffer, signal: AbortSignal = AbortSignal.timeout(policy.parserTimeoutMs)) {
    return withPdf(bytes, signal, (file, dir, count) => parseLocalFile(file, dir, count, signal));
}
