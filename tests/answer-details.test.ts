import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evidenceGroups, evidenceSummary, highlightedExcerpt } from '../apps/web/lib/answer-details.ts';
import type { Citation, Answer } from '../apps/web/lib/api.ts';
const base:Citation={id:'a',chunkId:'c',documentId:'d',versionId:'v1',documentName:'roof.pdf',pageNumber:1,quote:'Area 4479 sq ft',claimIndex:0};
test('identical evidence for two claims is grouped without dropping citation IDs',()=>{
    const groups=evidenceGroups([base,{...base,id:'b',claimIndex:1,quote:'Area  4479 sq ft'}]);
    assert.equal(groups.length,1);assert.deepEqual(groups[0]!.claimIndexes,[0,1]);assert.deepEqual(groups[0]!.citationIds,['a','b']);
});
test('different documents, pages or versions never merge',()=>{
    assert.equal(evidenceGroups([base,{...base,id:'b',versionId:'v2'},{...base,id:'c',pageNumber:2},{...base,id:'d',documentId:'other'}]).length,4);
});
test('library records count documents rather than fields',()=>{
    const answer:Answer={status:'metadata',claims:[],citations:[],explanation:'',metadataSources:[{documentId:'d',versionId:'v',documentName:'roof.pdf',field:'Page count',value:'11'},{documentId:'d',versionId:'v',documentName:'roof.pdf',field:'Processing status',value:'partial'}]};
    assert.equal(evidenceSummary(answer).documents,1);assert.equal(evidenceSummary(answer).records,2);
});
test('highlighting uses the same whitespace and unicode normalization as citation validation',()=>{
    assert.deepEqual(highlightedExcerpt('Header\nArea  ４４７９ sq ft\nFooter','Area 4479 sq ft'),{before:'Header ',match:'Area 4479 sq ft',after:' Footer'});
    assert.equal(highlightedExcerpt('unsupported text','made up'),null);
});
