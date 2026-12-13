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

// Generate a small selectable-text regression document using the same geometry
// patterns as the Northbridge manual, without embedding a user's uploaded file.
function bandedFixture():Buffer {
    const text=(x:number,y:number,s:string)=>'BT /F1 10 Tf 1 0 0 1 '+x+' '+y+' Tm ('+s.replace(/([\\()])/g,'\\$1')+') Tj ET\n';
    const page1=[
        text(65,700,'Order subtotal (before tax)'),text(279,700,'Required approval'),
        text(65,669,'Up to INR 15,000'),text(279,669,'Site supervisor'),
        text(65,638,'Above INR 15,000 and up to INR 75,000'),text(279,638,'Procurement manager'),
        text(65,607,'Above INR 75,000'),text(279,607,'Procurement manager and finance controller'),
        text(65,550,'The requester must record the project code on the purchase order.')
    ].join('');
    const priceRows=[['NB-R220','Corrugated roofing sheet, 2.2 m','Sheet','1,260'],['NB-R240','Galvanized roofing sheet, 2.4 m','Sheet','1,480'],['NB-R300','Galvanized roofing sheet, 3.0 m','Sheet','1,850'],['NB-F120','Roof flashing, 1.2 m','Piece','320'],['NB-S050','Self-drilling screws, pack of 50','Pack','275'],['NB-M025','Waterproof membrane, 25 m','Roll','2,950'],['NB-G010','Gutter bracket, standard','Piece','165']];
    const page2=[text(65,700,'Item code'),text(151,700,'Material description'),text(382,700,'Unit'),text(443,700,'Unit rate (INR)'),...priceRows.flatMap((r,i)=>{const y=669-i*31;return [text(65,y,r[0]!),text(151,y,r[1]!),text(382,y,r[2]!),text(r[3]!.length===5?518:526,y,r[3]!)];}),text(65,400,'The table is the current standard price list.')].join('');
    const page3=[text(65,700,'Event'),text(201,700,'Inventory action'),text(65,669,'Order approved'),text(201,669,'No inventory quantity changes until stock is reserved.'),text(65,638,'Stock reserved'),text(201,638,'Available stock decreases; reserved stock increases.'),text(201,607,'On-hand stock and reserved stock decrease by the dispatched quantity.'),text(65,600,'Shipment dispatched'),text(201,594,'Available stock does not decrease again.'),text(65,563,'Reservation cancelled'),text(201,556,'Reserved stock decreases; available stock increases.'),text(65,550,'before dispatch'),text(65,480,'A damage claim must include the purchase order number.')].join('');
    const pages=[page1,page2,page3];
    const objs=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [4 0 R 6 0 R 8 0 R] /Count 3 >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
    for(const [i,stream] of pages.entries()){
        objs.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents '+(5+i*2)+' 0 R >>');
        objs.push('<< /Length '+Buffer.byteLength(stream)+' >>\nstream\n'+stream+'endstream');
    }
    let pdf='%PDF-1.4\n',offsets=[0];
    for(const [i,obj] of objs.entries()){offsets.push(Buffer.byteLength(pdf));pdf+=(i+1)+' 0 obj\n'+obj+'\nendobj\n';}
    const xref=Buffer.byteLength(pdf);
    pdf+='xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
    return Buffer.from(pdf);
}
test('native column bands preserve all right-aligned rates, long labels and staggered wrapped rows',async()=>{
    const doc=await parseLocalPdf(bandedFixture());
    assert.equal(doc.pageCount,3);
    assert.deepEqual(doc.warnings,[]);
    const rows=doc.blocks.filter(b=>b.kind==='table');
    assert.deepEqual([1,2,3].map(p=>rows.filter(b=>b.pageNumber===p).length),[3,7,4]);
    assert.deepEqual(rows.find(b=>b.source?.cells?.[0]==='NB-R240')?.source?.cells,['NB-R240','Galvanized roofing sheet, 2.4 m','Sheet','1,480']);
    assert.deepEqual(rows.find(b=>b.source?.cells?.[0]==='Above INR 15,000 and up to INR 75,000')?.source?.cells,['Above INR 15,000 and up to INR 75,000','Procurement manager']);
    assert.deepEqual(rows.find(b=>b.source?.cells?.[0]==='Shipment dispatched')?.source?.cells,['Shipment dispatched','On-hand stock and reserved stock decrease by the dispatched quantity. Available stock does not decrease again.']);
    assert.deepEqual(rows.find(b=>b.source?.cells?.[0]==='Reservation cancelled before dispatch')?.source?.cells,['Reservation cancelled before dispatch','Reserved stock decreases; available stock increases.']);
    assert.ok(doc.blocks.some(b=>b.kind==='text'&&b.text.includes('A damage claim must include the purchase order number.')));
});


/** Native engineering-style numeric column headings, with independent graphic
 * labels elsewhere on the page. The source is entirely synthetic. */
function metricFixture():Buffer{
    const text=(x:number,y:number,s:string)=>'BT /F1 10 Tf 1 0 0 1 '+x+' '+y+' Tm ('+s.replace(/([\\()])/g,'\\$1')+') Tj ET\n';
    const x=[55,245,345,445];
    const grid=[['Inclination','5/12','10/12','12/12'],['Surface area (sq ft)','215.2','2272.3','1991.2'],['Share (%)','4.8%','50.7%','44.5%']];
    const stream=grid.flatMap((r,i)=>r.map((v,k)=>text(x[k]!,700-i*31,v))).join('')+text(55,570,'Individual diagram labels follow:')+text(230,440,'12')+text(350,400,'24')+text(130,370,'7');
    const objs=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [4 0 R] /Count 1 >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>','<< /Length '+Buffer.byteLength(stream)+' >>\nstream\n'+stream+'endstream'];
    let pdf='%PDF-1.4\n',offsets=[0];
    for(const [i,obj] of objs.entries()){offsets.push(Buffer.byteLength(pdf));pdf+=(i+1)+' 0 obj\n'+obj+'\nendobj\n';}
    const xref=Buffer.byteLength(pdf);
    pdf+='xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
    return Buffer.from(pdf);
}
test('native engineering matrices preserve numeric headings, associated units and original page spans',async()=>{
    const parsed=await parseLocalPdf(metricFixture());
    const rows=parsed.blocks.filter(b=>b.kind==='table');
    assert.equal(rows.length,3);
    assert.deepEqual(rows[1]?.source?.headers,['Inclination','Surface area (sq ft)','Share (%)']);
    assert.deepEqual(rows[1]?.source?.cells,['10/12','2272.3','50.7%']);
    assert.ok(rows.every(r=>r.pageNumber===1&&r.source?.spans?.length));
    assert.ok(parsed.blocks.filter(b=>b.kind==='text').some(b=>b.text==='24'));
    assert.ok(parsed.blocks.filter(b=>b.kind==='text').some(b=>b.text==='7'));
});


test('hosted acceptance fixture is a readable native multipage PDF with real rate rows',async()=>{
    const {reviewerPdf}=await import('../scripts/reviewer-fixture.mjs');
    const parsed=await parseLocalPdf(reviewerPdf(1760));
    assert.equal(parsed.pageCount,2);
    const chunks=buildChunks(parsed);
    assert.ok(chunks.some(c=>c.pageNumber===1&&c.kind==='table'&&c.text.includes('PX-741')&&c.text.includes('1760')&&c.text.includes('Piece')));
    assert.ok(chunks.some(c=>c.pageNumber===2&&c.text.includes('220 cm')));
    const other=await parseLocalPdf(reviewerPdf(0,'other'));
    assert.equal(other.pageCount,1);
    assert.ok(buildChunks(other).some(c=>c.text.includes('90 days')));
});


test('held-out registry fixture preserves seven complete native station rows and independent access table',async()=>{
    const {reviewerPdf}=await import('../scripts/reviewer-fixture.mjs');
    const parsed=await parseLocalPdf(reviewerPdf(0,'registry'));
    const chunks=buildChunks(parsed);
    assert.equal(parsed.pageCount,2);
    const rows=chunks.filter(c=>c.pageNumber===1&&c.kind==='table'&&c.source?.headers?.includes('Station code'));
    assert.equal(rows.length,7);
    for(let i=0;i<7;i++){
        assert.ok(rows[i]!.source?.cells?.includes('ST-'+(i+1)));
        assert.ok(rows[i]!.source?.cells?.includes(String(40+i*3)));
    }
    assert.ok(chunks.some(c=>c.pageNumber===2&&c.kind==='table'&&c.text.includes('Researcher')));
});
