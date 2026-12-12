import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { imageAreas, parseLocalPdf } from '../packages/providers/local-parser.ts';
import { buildChunks } from '../packages/documents/content.ts';
import { ocrQuality, readPositionedPages } from '../packages/documents/layout.ts';
import type { Word } from '../packages/documents/layout.ts';

const fixture = async (name: string) => readFile(new URL(`./fixtures/${name}.pdf`, import.meta.url));
const parse = async (name: string) => parseLocalPdf(await fixture(name));

test('native parser reads original policy with page-level provenance', async () => {
    const doc = await parse('policy-v2');
    assert.equal(doc.pageCount, 2);
    const chunk = buildChunks(doc).find(c => c.text.includes('24 days'));
    assert.equal(chunk?.pageNumber, 1);
    assert.equal(chunk?.source?.method, 'pdf_text');
    assert.equal(chunk?.source?.spans?.[0]?.coordinateSpace, 'normalized');
    assert.ok(chunk?.source?.spans?.[0]?.polygon?.every(n => n >= 0 && n <= 1));
    assert.equal(doc.warnings.length, 0);
});
test('native geometry preserves table column values and empty cells', async () => {
    const doc = await parse('layout-table');
    const rows = doc.blocks.filter(b => b.kind === 'table');
    assert.equal(rows.length, 4);
    assert.deepEqual(rows[1]?.source?.headers, ['Product', 'Unit price', 'Warranty']);
    assert.deepEqual(rows[1]?.source?.cells, ['Roofing Sheet B', '120 INR', '15 years']);
    assert.deepEqual(rows[3]?.source?.cells, ['Roofing Sheet D', '', '25 years']);
    assert.match(rows[3]?.text ?? '', /Unit price: \[empty\]/);
    assert.ok(doc.blocks.filter(b => b.kind === 'text').every(b => !b.text.includes('Roofing Sheet')));
});
test('parallel prose columns are not converted into invented tables', async () => {
    const doc = await parse('layout-columns');
    assert.ok(doc.blocks.every(b => b.kind === 'text'));
    assert.ok(doc.blocks.some(b => b.text.includes('left column')));
    assert.ok(doc.blocks.some(b => b.text.includes('right column')));
    assert.ok(doc.blocks.every(b => !(b.text.includes('left column') && b.text.includes('right column'))));
});
test('page batching retains original page numbers beyond first batch', async () => {
    const doc = await parse('layout-long');
    assert.equal(doc.pageCount, 26);
    const chunks = buildChunks(doc);
    assert.equal(new Set(chunks.map(c => c.pageNumber)).size, 26);
    assert.ok(chunks.some(c => c.pageNumber === 26 && c.text.includes('1026')));
});
test('image-only PDF is searchable with OCR provenance', async () => {
    const doc = await parse('layout-scan');
    const b = doc.blocks.find(b => b.text.includes('24 days of annual leave'));
    assert.equal(b?.pageNumber, 1);
    assert.equal(b?.source?.method, 'ocr');
    assert.ok((b?.source?.confidence ?? 0) >= 80);
    assert.ok(doc.warnings.some(w => w.includes('Local OCR used')));
});
test('mixed native, scanned and blank pages preserve coverage warnings', async () => {
    const doc = await parse('layout-mixed');
    assert.equal(doc.pageCount, 3);
    assert.ok(doc.blocks.some(b => b.pageNumber === 1 && b.source?.method === 'pdf_text'));
    assert.ok(doc.blocks.some(b => b.pageNumber === 2 && b.source?.method === 'ocr'));
    assert.ok(!doc.blocks.some(b => b.pageNumber === 3));
    assert.ok(doc.warnings.some(w => w.includes('page(s) 3') && w.includes('not searchable')));
});
test('scanned table recovers correct header and cell relationships', async () => {
    const doc = await parse('layout-scanned-table');
    const row = doc.blocks.find(b => b.kind === 'table' && b.text.includes('Roofing Sheet B'));
    assert.deepEqual(row?.source?.cells, ['Roofing Sheet B', '120 INR', '15 years']);
    assert.equal(row?.source?.method, 'ocr');
});
test('invalid or truncated PDF fails with a typed error', async () => {
    await assert.rejects(parseLocalPdf(Buffer.from('not a PDF')), { code: 'PDF_UNREADABLE' });
    await assert.rejects(parseLocalPdf(Buffer.from('%PDF-1.4\ninvalid')), { code: 'PDF_UNREADABLE' });
});
test('already cancelled parsing rejects instead of returning partial evidence', async () => {
    await assert.rejects(parseLocalPdf(await fixture('policy-v2'), AbortSignal.abort()));
});
test('OCR quality gate rejects uncertain numeric words', () => {
    const word = (text: string, confidence: number): Word => ({text, confidence, x: 1, y: 1, w: 2, h: 2, flow: '0', line: '0'});
    assert.equal(ocrQuality([]), false);
    assert.equal(ocrQuality([word('Amount', 98), word('24', 69), word('days', 99)]), false);
    assert.equal(ocrQuality([word('Amount', 98), word('24', 92), word('days', 99)]), true);
});
test('invalid positional data is ignored safely', () => {
    const pages = readPositionedPages('1\t1\t0\t0\t0\t0\t0\t0\t600\t800\t-1\t###PAGE###\n5\t1\t0\t0\t0\t0\tNaN\t0\t10\t10\t100\tbad\n5\t1\t0\t0\t0\t1\t10\t10\t10\t10\t100\tvalid', 'poppler');
    assert.deepEqual(pages.get(1)?.words.map(w => w.text), ['valid']);
});

test('embedded scan with a selectable heading is not silently omitted', async () => {
    const doc = await parse('layout-hybrid');
    const b = doc.blocks.find(b => b.text.includes('24 days of annual leave'));
    assert.equal(b?.source?.method, 'ocr');
    assert.equal(b?.pageNumber, 1);
});
test('image inspection uses placed physical dimensions, not pixel count alone', () => {
    const areas = imageAreas('2 0 image 1855 2400 gray 1 8 image no 6 0 218 218 26K 0.6%\n2 1 smask 200 200 gray 1 8 image no 7 0 100 100 1K 1%');
    assert.ok(Math.abs((areas.get(2) ?? 0) - 612 * 792) < 4000);
    assert.equal(areas.size, 1);
});

// These are the exact handbooks used during the user's acceptance testing.
test('RidgeLine v1 preserves complete pricing, architecture, and permissions rows', async () => {
    const doc = await parse('ridgeline-v1');
    const chunks = buildChunks(doc);
    const tables = chunks.filter(c => c.kind === 'table');
    assert.equal(doc.pageCount, 5);
    assert.deepEqual(doc.warnings, []);
    assert.equal(tables.length, 16);
    assert.equal(tables.filter(c => c.pageNumber === 1).length, 5);
    const price = tables.find(c => c.source?.cells?.[0] === 'RF-240');
    assert.deepEqual(price?.source?.cells, ['RF-240', 'Roofing sheet B', 'sheet', '1,250']);
    assert.equal(price?.pageNumber, 3);
    assert.match(price?.text ?? '', /Unit price \(INR\): 1,250/);
    const api = tables.find(c => c.source?.cells?.[0] === 'API service');
    assert.deepEqual(api?.source?.cells, ['API service', 'Express / TypeScript', 'Authentication, tenant-scoped requests, estimate lifecycle']);
    assert.ok(tables.some(c => c.text.includes('PostgreSQL 16')));
    assert.ok(tables.some(c => c.text.includes('Project manager') && c.text.includes('approve or reject')));
    assert.ok(chunks.some(c => c.pageNumber === 2 && /Only a project manager can approve/i.test(c.text)));
});
test('RidgeLine replacement preserves the new price without leaking old row values', async () => {
    const doc = await parse('ridgeline-v2');
    const row = buildChunks(doc).find(c => c.kind === 'table' && c.source?.cells?.[0] === 'RF-240');
    assert.deepEqual(doc.warnings, []);
    assert.deepEqual(row?.source?.cells, ['RF-240', 'Roofing sheet B', 'sheet', '1,450']);
    assert.ok(!row?.text.includes('1,250'));
});
test('RidgeLine image-only inspection retains OCR provenance and numeric facts', async () => {
    const doc = await parse('ridgeline-ocr');
    assert.ok(doc.blocks.some(b => b.source?.method === 'ocr' && b.text.includes('INS-4821')));
    assert.ok(doc.blocks.some(b => b.text.includes('1,840 square feet')));
    assert.ok(doc.blocks.some(b => b.text.includes('6:12')));
    assert.ok(doc.blocks.some(b => b.text.includes('Two damaged flashing strips')));
});
