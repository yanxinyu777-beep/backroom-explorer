import assert from 'node:assert/strict';

// OFFLINE fixtures only. Old paragraph diagnoses cannot identify a sentence.
// This explicit paragraph-head projection exercises binding/hand-off, NOT
// model detection or semantic accuracy. Runtime never imports this helper.
export function projectLegacyRelationForFixture(plan, issue) {
  const spans = number => {
    const paragraph = plan.paragraphs.find(part => part.number === number);
    assert.ok(paragraph, 'retained paragraph must exist, no guessed address');
    return plan.spans.filter(span => span.start >= paragraph.start && span.end <= paragraph.end);
  };
  const first = spans(issue.firstParagraph)[0];
  const second = spans(issue.secondParagraph)[0];
  assert.ok(first && second && first.id !== second.id, 'fixture needs two literal addresses');
  return { kind: issue.kind, sentence: second.id, related: first.id, reason: issue.reason };
}
