/** A deterministic guard for simple explicit numeric equations in generated answers.
 * No eval, no arbitrary code, no inference about units or missing operands. The
 * evidence reviewer remains responsible for provenance and contextual correctness. */
const numberPattern='[+-]?(?:\\d{1,3}(?:,\\d{3})+|\\d{1,15})(?:\\.\\d{1,6})?';
const currencyPattern='(?:INR|USD|EUR|GBP|CAD|AUD|JPY|SGD|AED|Rs\\.?|₹|\\$|€|£)';
const operand=`(?:${currencyPattern}\\s*)?(${numberPattern})(?:\\s*${currencyPattern})?`;
const equation=new RegExp(`${operand}\\s*([+−\\-×*÷/])\\s*${operand}\\s*=\\s*${operand}`,'gi');
type Decimal={n:bigint; scale:bigint};
function decimal(input:string):Decimal {
    const value=input.replaceAll(',','');const negative=value.startsWith('-');
    const [whole,fraction='']=value.replace(/^[+-]/,'').split('.');
    return {n:BigInt((whole??'0')+fraction)*(negative?-1n:1n),scale:10n**BigInt(fraction.length)};
}
const absolute=(n:bigint)=>n<0n?-n:n;
export function calculationRequested(question:string):boolean {
    return /\b(?:calculate|calculation|compute|multiply|divide|difference|total (?:cost|price)|combined cost|sum of|percentage|percent|how much|cost for|cost of)\b/i.test(question)||(/\b(?:cost|price|pay)\b/i.test(question)&&/\d/.test(question));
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

/** Exact base-10 multiplication. Never use floating point for quoted money. */
export function multiplyDecimal(a:string,b:string):string|null {
    const valid=new RegExp(`^${numberPattern}$`);
    if(!valid.test(a)||!valid.test(b))return null;
    const x=decimal(a),y=decimal(b),n=x.n*y.n,d=x.scale*y.scale;
    return formatDecimal(n,d);
}
function formatDecimal(n:bigint,d:bigint):string {
    const precision=d.toString().length-1;
    const digits=absolute(n).toString().padStart(precision+1,'0');
    const whole=digits.slice(0,digits.length-precision).replace(/\B(?=(\d{3})+(?!\d))/g,',');
    const fraction=precision?digits.slice(-precision).replace(/0+$/,''):'';
    return `${n<0n?'-':''}${whole}${fraction?'.'+fraction:''}`;
}

export function subtractDecimal(a:string,b:string):string|null {
    const valid=new RegExp(`^${numberPattern}$`);
    if(!valid.test(a)||!valid.test(b))return null;
    const x=decimal(a),y=decimal(b);
    return formatDecimal(x.n*y.scale-y.n*x.scale,x.scale*y.scale);
}
