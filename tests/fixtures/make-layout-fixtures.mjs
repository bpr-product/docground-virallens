import { writeFileSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

// Synthetic documents, no private data. Image-only fixtures use the exact same
// known source content rasterized locally, rather than a hidden text layer.
const target = name => new URL(name, import.meta.url);
const escape = s => s.replace(/[\\()]/g, '\\$&');
const text = (value, x, y, font = 12) => `BT /F1 ${font} Tf ${x} ${y} Td (${escape(value)}) Tj ET`;
const stream = (body, attrs = '') => { const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body); return Buffer.concat([Buffer.from(`<< ${attrs} /Length ${bytes.length} >>\nstream\n`), bytes, Buffer.from('\nendstream')]); };
function pdf(pages) {
    const objs = [Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'), Buffer.alloc(0), Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')];
    const refs = [];
    for (const p of pages) {
        let imageRef = '';
        if (p.image) { const { width, height, data } = p.image; objs.push(stream(deflateSync(data), `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`)); imageRef = `/XObject << /Im1 ${objs.length} 0 R >>`; }
        const id = objs.length + 1;
        refs.push(`${id} 0 R`);
        objs.push(Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> ${imageRef} >> /Contents ${id + 1} 0 R >>`), stream(p.image ? `q 612 0 0 792 0 0 cm /Im1 Do Q\n${p.content ?? ''}` : p.content));
    }
    objs[1] = Buffer.from(`<< /Type /Pages /Kids [${refs.join(' ')}] /Count ${pages.length} >>`);
    const pieces = [Buffer.from('%PDF-1.4\n')], offsets = [0]; let size = pieces[0].length;
    for (const [i, obj] of objs.entries()) { offsets.push(size); const part = Buffer.concat([Buffer.from(`${i+1} 0 obj\n`),obj,Buffer.from('\nendobj\n')]); pieces.push(part); size += part.length; }
    pieces.push(Buffer.from(`xref\n0 ${objs.length+1}\n0000000000 65535 f \n${offsets.slice(1).map(n => String(n).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size ${objs.length+1} /Root 1 0 R >>\nstartxref\n${size}\n%%EOF\n`));
    return Buffer.concat(pieces);
}
const matrix = [['Product','Unit price','Warranty'], ['Roofing Sheet A','85 INR','10 years'], ['Roofing Sheet B','120 INR','15 years'], ['Roofing Sheet C','150 INR','20 years'], ['Roofing Sheet D','','25 years']];
const tabular = [text('Synthetic supplier price list', 50, 745, 18), ...matrix.flatMap((row,i) => row.map((v,j) => text(v, [50,285,445][j], 700-i*26, 14)))].join('\n');
writeFileSync(target('layout-table.pdf'), pdf([{content:tabular}]));
const cols = [text('First column narrative',45,745), text('Second column narrative',315,745), ...Array.from({length:7},(_,i)=>[text('A separate sentence in the left column.',45,710-i*18),text('Another sentence in the right column.',315,710-i*18)]).flat()].join('\n');
writeFileSync(target('layout-columns.pdf'),pdf([{content:cols}]));
writeFileSync(target('layout-long.pdf'),pdf(Array.from({length:26},(_,i)=>({content:text(`Fictional policy page ${i+1}: reference number ${1000+i+1} is valid.`,50,740)}))));
const tmp = mkdtempSync(join(tmpdir(),'docground-fixtures-'));
try {
    const scannedSource = join(tmp,'source.pdf'), raster = join(tmp,'raster');
    writeFileSync(scannedSource,pdf([{content:[text('Fictional scanned employment policy',50,740,20),text('Permanent staff receive 24 days of annual leave.',50,690,16),text('The notice period is 60 calendar days.',50,650,16),text('This is a synthetic document used for testing.',50,610,14)].join('\n')}]));
    const render = source => { execFileSync('pdftoppm',['-f','1','-l','1','-singlefile','-scale-to','2400','-gray',source,raster]); const pgm=readFileSync(raster+'.pgm'); const header=pgm.subarray(0,128).toString('latin1').match(/^P5\s+(\d+)\s+(\d+)\s+255\n/); if(!header)throw Error('Unexpected PGM header'); const width=Number(header[1]),height=Number(header[2]); return {width,height,data:pgm.subarray(header[0].length,header[0].length+width*height)}; };
    const scan=render(scannedSource);
    writeFileSync(target('layout-scan.pdf'),pdf([{image:scan}]));
    writeFileSync(target('layout-hybrid.pdf'),pdf([{image:scan,content:text('This selectable heading describes the source of the scanned policy below.',50,775,10)}]));
    writeFileSync(target('layout-mixed.pdf'),pdf([{content:text('Native page one has readable text about policy and terms.',50,740)},{image:scan},{content:''}]));
    writeFileSync(target('layout-scanned-table.pdf'),pdf([{image:render(new URL('layout-table.pdf',import.meta.url).pathname)}]));
} finally { rmSync(tmp,{recursive:true,force:true}); }
