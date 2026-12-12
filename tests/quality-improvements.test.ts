import {test} from 'node:test';
import assert from 'node:assert/strict';
import {coverageMode,prioritizeCoverage} from '../packages/rag/evidence.ts';
import {checkExplicitCalculations} from '../packages/rag/calculations.ts';
import {routeQuestion} from '../packages/rag/routing.ts';
test('comparison and overview requests preserve distinct source coverage',()=>{
    assert.equal(coverageMode('Compare the two documents',2),'document');
    assert.equal(coverageMode('Summarize this PDF',1),'page');
    assert.equal(coverageMode('What is RF-240 price?',1),null);
    const rows=[{id:'a',documentId:'one',pageNumber:1},{id:'b',documentId:'one',pageNumber:1},{id:'c',documentId:'two',pageNumber:1},{id:'d',documentId:'one',pageNumber:2}];
    assert.deepEqual(prioritizeCoverage(rows,'document').map(r=>r.id),['a','c','b','d']);
    assert.deepEqual(prioritizeCoverage(rows,'page').map(r=>r.id),['a','c','d','b']);
});
test('explicit decimal arithmetic is checked without floating point error',()=>{
    const q='Calculate the total cost';
    for(const good of ['10 × 1,450 = 14,500','0.1 + 0.2 = 0.3','1450 - 980 = 470','10 / 3 = 3.33'])assert.equal(checkExplicitCalculations(q,[good]),true,good);
    for(const bad of ['10 × 1,450 = 14,000','10 × 1,450 = 14,000.','1450 - 980 = 480','10 / 0 = 10','0.1 + 0.2 = 0.4'])assert.equal(checkExplicitCalculations(q,[bad]),false,bad);
    assert.equal(checkExplicitCalculations('Quote the formula from the document',['2 + 2 = 5']),true);
    assert.equal(checkExplicitCalculations(q,['1 + 2 + 3 = 6']),true);
});
test('the onboarding inventory suggestion is a deterministic library route',()=>{
    assert.deepEqual(routeQuestion('Which files do I have and how many pages does each have?'),{kind:'metadata',field:'inventory'});
});
test('quoted filenames and names with spaces resolve exactly without suffix matches',async()=>{
    const {contentScope,resolveDocument}=await import('../packages/rag/routing.ts');
    const docs=[{id:'a',name:'Roof Report.pdf',versionId:'1',status:'ready'},{id:'b',name:'policy.pdf',versionId:'2',status:'ready'}];
    assert.deepEqual(new Set(contentScope('Compare "Roof Report.pdf" with "policy.pdf"',docs,[],null).scope),new Set(['a','b']));
    assert.equal(contentScope('Compare other-policy.pdf with Roof Report.pdf',docs,[],null).clarify,true);
    assert.equal(resolveDocument('How many pages in "Roof Report.pdf"?',docs,[],null)?.id,'a');
});
