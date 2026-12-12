/** Recover cells by column intervals, rather than comparing a value's text
 * edges to the header's text edges. Row bands also retain independently
 * wrapped and vertically centered cells. Never assign a crossing cell. */
export type GeometryCell = {left:number;right:number;text:string};
export type GeometryRow<C extends GeometryCell> = {y:number;cells:C[]};
export type AlignedRow<C extends GeometryCell,R extends GeometryRow<C>> = {row:R;cells:(C|undefined)[];index:number};
export function columnBands<C extends GeometryCell,R extends GeometryRow<C>>(rows:R[],start:number,height:number,pageWidth:number):{matrix:string[][];groups:AlignedRow<C,R>[][];end:number}|undefined {
    const header=rows[start]!;
    const tolerance=height*.65;
    if(header.cells.some((cell,i)=>i>0&&cell.left-header.cells[i-1]!.right<height*1.65))return;
    const aligned:AlignedRow<C,R>[]=[];
    for(let j=start+1;j<rows.length;j++){
        const row=rows[j]!;
        if(row.y-rows[j-1]!.y>height*4.8)break;
        const cells:(C|undefined)[]=Array(header.cells.length).fill(undefined);
        let valid=true;
        for(const cell of row.cells){
            let col=-1;
            for(let k=0;k<header.cells.length;k++){if(cell.left>=header.cells[k]!.left-tolerance)col=k;else break;}
            const upper=header.cells[col+1]?.left??pageWidth;
            if(col<0||cells[col]||cell.right>upper+tolerance||cell.text.length>200){valid=false;break;}
            // A split word group inside the same interval is not proof of two columns.
            cells[col]=cell;
        }
        if(!valid)break;
        aligned.push({row,cells,index:j});
    }
    if(!aligned.length)return;
    const groups:AlignedRow<C,R>[][]=[];
    const anchor=(r:AlignedRow<C,R>)=>!!r.cells[0]&&r.cells.filter(Boolean).length>=2;
    for(const row of aligned){
        const prev=groups.at(-1);
        if(!prev||row.row.y-prev.at(-1)!.row.y>height*1.65||(anchor(row)&&prev.some(anchor)))groups.push([row]);
        else prev.push(row);
    }
    const data:string[][]=[];
    const accepted:typeof groups=[];
    for(const group of groups){
        const cells=header.cells.map((_,col)=>group.map(r=>r.cells[col]?.text??'').filter(Boolean).join(' '));
        if(!cells[0]||cells.filter(Boolean).length<2)break;
        // Multi-line rows must have a single logical first-column label. If two
        // fully populated rows share a band they were already split above.
        if(cells.some(c=>c.length>400))return;
        accepted.push(group);data.push(cells);
    }
    if(accepted.length<2||data.filter(r=>r.every(Boolean)).length<2)return;
    // Each populated column needs an independent, repeated body alignment. A
    // right-aligned number may be far from the header text yet share an edge
    // with the other values. This also guards against arbitrary prose columns.
    for(let col=0;col<header.cells.length;col++){
        const bounds=accepted.map(g=>g.flatMap(r=>r.cells[col]?[r.cells[col]!]:[])).filter(c=>c.length).map(c=>({left:Math.min(...c.map(v=>v.left)),right:Math.max(...c.map(v=>v.right))}));
        const required=Math.max(2,Math.ceil(bounds.length*.75));
        if(bounds.length<2||!bounds.some(a=>bounds.filter(b=>Math.abs(a.left-b.left)<=height*.8).length>=required||bounds.filter(b=>Math.abs(a.right-b.right)<=height*.8).length>=required))return;
    }
    const keys=data.map(r=>r[0]!);
    const rowGaps=accepted.slice(1).map((g,i)=>g[0]!.row.y-accepted[i]![0]!.row.y).sort((a,b)=>a-b);
    const numeric=(s:string)=>/^\s*(?:[\p{Sc}+\-−(]\s*)?\d[\d.,:/%\s\-–)]*(?:[\p{L}\p{Sc}]+)?\s*$/u.test(s)&&/\d/u.test(s);
    const numericColumn=header.cells.some((_,col)=>data.filter(r=>numeric(r[col]??'')).length>=Math.max(2,Math.ceil(data.length*.75)));
    // Text-only tables need distinct compact labels, filled columns and clear
    // row spacing; parallel prose ending in sentence punctuation is rejected.
    const textualTable=data.every(r=>r.every(Boolean))&&new Set(keys).size===keys.length&&keys.every(k=>k.length<=100&&k.split(/\s+/).length<=12&&!/[.!?;]$/.test(k))&&(rowGaps[Math.floor(rowGaps.length/2)]??0)>=height*1.8;
    if(!numericColumn&&!textualTable)return;
    // Avoid treating an ambiguous, partially recognized run of rows as a
    // complete table: leave remaining multi-column rows to the page warning.
    return {matrix:[header.cells.map(c=>c.text),...data],groups:accepted,end:accepted.at(-1)!.at(-1)!.index};
}
