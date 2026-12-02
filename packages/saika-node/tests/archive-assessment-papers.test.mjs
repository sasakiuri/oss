// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeAssessmentPapers } from '../src/archive-assessment-papers.mjs';

test('a communication report leaves the other assessment categories undocumented', () => {
  const one = { category: 'COMMUNICATION', finding: 'SUPPORTED', receiptNumber: 'first' };
  const report = summarizeAssessmentPapers([one]);
  assert.deepEqual(report.COMMUNICATION, { state: 'REPORTED', reports: [one] });
  for (const category of ['INTERPRETATION', 'PHYSICAL_INSPECTION', 'EVENT_APPROVAL']) {
    assert.deepEqual(report[category], { state: 'NO_REPORT', reports: [] });
  }
});

test('opposing findings remain visible within their own assessment category', () => {
  const papers = ['SUPPORTED', 'NOT_SUPPORTED'].map((finding) => ({ category: 'INTERPRETATION', finding }));
  const report = summarizeAssessmentPapers(papers);
  assert.deepEqual(report.INTERPRETATION, { state: 'DIFFERING_REPORTS', reports: papers });
  assert.equal(report.EVENT_APPROVAL.state, 'NO_REPORT');
});
