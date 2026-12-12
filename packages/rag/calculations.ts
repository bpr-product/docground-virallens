/** A deterministic guard for simple explicit numeric equations in generated answers.
 * No eval, no arbitrary code, no inference about units or missing operands. The
 * evidence reviewer remains responsible for provenance and contextual correctness. */
const numberPattern='[+-]?(?:\\d{1,3}(?:,\\d{3})+|\\d{1,15})(?:\\.\\d{1,6})?';
const equation=new RegExp(`(${numberPattern})\\s*([+−\\-×*÷/])\\s*(${numberPattern})\\s*=\\s*(${numberPattern})`,'g');
type Decimal={n:bigint; scale:bigint};
function decimal(input:string):Decimal {
    const value=input.replaceAll(',','');const negative=value.startsWith('-');
    const [whole,fraction='']=value.replace(/^[+-]/,'').split('.');
    return {n:BigInt((whole??'0')+fraction)*(negative?-1n:1n),scale:10n**BigInt(fraction.length)};
}
const absolute=(n:bigint)=>n<0n?-n:n;
export function calculationRequested(question:string):boolean {
    return /\b(?:calculate|calculation|compute|multiply|divide|difference|total (?:cost|price)|combined cost|sum of|percentage|percent|how much|cost for|cost of)\b/i.test(question);
}
export function checkExplicitCalculations(question:string,claims:string[]):boolean {
    if(!calculationRequested(question))return true;
    for(const claim of claims){
        const text=claim.normalize('NFKC');
        for(const match of text.matchAll(equation)){
            const [full,a,operator,b,c]=match;
            const at=match.index??0;
            // This guard deliberately handles standalone binary equations only. A
            // multi-term expression is reviewed by the model, not partially parsed.
            const before=text.slice(0,at).trimEnd(),after=text.slice(at+full.length).trimStart();
            if(/[\d.,+×*÷/−-]$/.test(before)||/^(?:[\d,+×*÷/−-]|\.\d)/.test(after))continue;
            const x=decimal(a!),y=decimal(b!),z=decimal(c!);
            let n:bigint,d:bigint;
            switch(operator){
                case '+':n=x.n*y.scale+y.n*x.scale;d=x.scale*y.scale;break;
                case '-':case '−':n=x.n*y.scale-y.n*x.scale;d=x.scale*y.scale;break;
                case '*':case '×':n=x.n*y.n;d=x.scale*y.scale;break;
                case '/':case '÷':if(y.n===0n)return false;n=x.n*y.scale;d=x.scale*y.n;break;
                default:continue;
            }
            // Division can require rounding; accept at most half the last stated
            // decimal place. For addition, subtraction and multiplication require exactness.
            const delta=absolute(n*z.scale-z.n*d);
            if(operator==='/'||operator==='÷'){if(delta*2n>absolute(d))return false;}
            else if(delta!==0n)return false;
        }
    }
    return true;
}
