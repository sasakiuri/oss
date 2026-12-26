// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';

import { summarizeAssessmentPapers } from '../src/records/archive/archive-assessment-papers.mjs';
import { validateRecord } from '../src/wire.mjs';

test('a communication report leaves the other assessment categories undocumented', () => {
  const one = { category: 'COMMUNICATION', finding: 'SUPPORTED', receiptNumber: 'first' };
  const report = summarizeAssessmentPapers([one]);
  assert.deepEqual(report.COMMUNICATION, { state: 'REPORTED', reports: [one] });
  for (const category of [
    'INTERPRETATION',
    'SENSOR_INSPECTION',
    'CALIBRATION',
    'PHYSICAL_INSPECTION',
    'EVENT_APPROVAL',
  ]) {
    assert.deepEqual(report[category], { state: 'NO_REPORT', reports: [] });
  }
});

test('a sensor inspection and a calibration finding are filed and read independently', () => {
  const edition = 'sha256:' + '1'.repeat(64);
  const paper = (category, finding, digit) =>
    validateRecord('FiledAssessmentPaper', {
      subjectDigest: edition,
      category,
      finding,
      sourceDigest: 'sha256:' + digit.repeat(64),
      examinedAt: '2026-12-04T00:00:00.000Z',
    });
  const inspection = paper('SENSOR_INSPECTION', 'SUPPORTED', '2');
  const calibration = paper('CALIBRATION', 'INCONCLUSIVE', '3');
  const report = summarizeAssessmentPapers([inspection, calibration]);
  assert.deepEqual(report.SENSOR_INSPECTION, { state: 'REPORTED', reports: [inspection] });
  assert.deepEqual(report.CALIBRATION, { state: 'REPORTED', reports: [calibration] });
  assert.deepEqual(report.PHYSICAL_INSPECTION, { state: 'NO_REPORT', reports: [] });
  assert.deepEqual(report.EVENT_APPROVAL, { state: 'NO_REPORT', reports: [] });
});

test('opposing findings remain visible within their own assessment category', () => {
  const papers = ['SUPPORTED', 'NOT_SUPPORTED'].map((finding) => ({ category: 'INTERPRETATION', finding }));
  const report = summarizeAssessmentPapers(papers);
  assert.deepEqual(report.INTERPRETATION, { state: 'DIFFERING_REPORTS', reports: papers });
  assert.equal(report.EVENT_APPROVAL.state, 'NO_REPORT');
});
