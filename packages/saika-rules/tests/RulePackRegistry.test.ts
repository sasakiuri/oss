// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import {
  defineRulePack,
  ISSF_2026_AR60,
  ISSF_2026_R3P_FINAL,
  JRSF_2026_BR60S_FINAL,
  RulePackRegistry,
  type RulePack,
} from '../src';

function pack(id: string, effectiveFrom: string, effectiveUntil?: string): RulePack {
  return {
    ...ISSF_2026_AR60,
    id,
    authority: { ...ISSF_2026_AR60.authority, effectiveFrom, effectiveUntil },
  };
}

describe('Rule Pack selection', () => {
  it.each([
    ['schemaVersion', 2],
    ['schemaVersion', '1'],
    ['schemaVersion', undefined],
    ['round', 'QUALIFY'],
    ['round', 'toString'],
    ['round', undefined],
  ] as const)('rejects an unsupported %s of %j before registration', (field, value) => {
    const incoming = structuredClone(ISSF_2026_AR60);
    Object.assign(incoming, { [field]: value });
    const registry = new RulePackRegistry();
    expect(() => registry.register(incoming)).toThrow(field);
    expect(registry.getAll()).toEqual([]);
    expect(Object.isFrozen(incoming)).toBe(false);

    registry.register(ISSF_2026_AR60);
    expect(registry.getById(incoming.id)).toBe(ISSF_2026_AR60);
  });

  it.each([
    ['PREPARATION_AND_SIGHTING', 0, 30],
    ['KNEELING_PRONE_CHANGEOVER', 2, 30],
    ['STANDING_SINGLE_SHOTS', 0, 30],
    ['STANDING_SERIES', 1, 29],
  ] as const)('rejects an unavailable countback series %s/%i after shot %i', (stageId, seriesIndex, afterMatchShot) => {
    const incoming = structuredClone(ISSF_2026_R3P_FINAL);
    const checkpoint = incoming.capabilities.ranking.finalCheckpoints![0]!;
    Object.assign(checkpoint, { afterMatchShot });
    Object.assign(checkpoint.tieResolution!, { criteria: [{ type: 'SERIES_TOTAL', stageId, seriesIndex }] });
    const registry = new RulePackRegistry();
    expect(() => registry.register(incoming)).toThrow(`unavailable series ${stageId}/${seriesIndex}`);
    expect(registry.getAll()).toEqual([]);
    expect(Object.isFrozen(incoming)).toBe(false);
  });

  it.each([
    { type: 'FINAL_START_NUMBER', lowerNumberRanksHigher: false },
    { type: 'UNKNOWN' },
    { otherwise: 'FINAL_START_NUMBER' },
    { criteria: [{ type: 'UNKNOWN', stageId: 'STANDING_SERIES', seriesIndex: 1 }] },
    { athleteCount: 9 },
  ])('rejects unsupported or unreachable imported Final tie settings %j', (change) => {
    const incoming = structuredClone(ISSF_2026_R3P_FINAL);
    Object.assign(incoming.capabilities.ranking.finalCheckpoints![0]!.tieResolution!, change);
    expect(() => defineRulePack(incoming)).toThrow(/Final (tie|countback)/);
  });

  it('rejects a null Final script before registering an imported definition', () => {
    const incoming = structuredClone(JRSF_2026_BR60S_FINAL);
    Object.assign(incoming.capabilities.commands!, { finalScript: null });
    const registry = new RulePackRegistry();
    expect(() => registry.register(incoming)).toThrow('Unsupported Final script');
    expect(registry.getAll()).toEqual([]);
  });

  it('reports unsupported purpose and participant values together, including the unused branch', () => {
    const incoming = structuredClone(JRSF_2026_BR60S_FINAL);
    const script = incoming.capabilities.commands!.finalScript!;
    const first = script.main.find(({ effect }) => effect.type === 'CLOSE_FIRING')!;
    const second = script.shootOff.find(({ effect }) => effect.type === 'OPEN_FIRING')!;
    Object.assign(first.effect, { purpose: 'toString' });
    Object.assign(second.effect, { purpose: null, participantSelection: 'UNKNOWN' });
    const registry = new RulePackRegistry();
    expect(() => registry.register(incoming)).toThrow(
      /main\.\d+\.effect\.purpose = "toString".*shootOff\.\d+\.effect\.purpose = missing or invalid.*shootOff\.\d+\.effect\.participantSelection = "UNKNOWN"/,
    );
    expect(registry.getAll()).toEqual([]);
    expect(Object.isFrozen(incoming)).toBe(false);
  });

  it.each(['LOAD', 'OPEN_FIRING', 'RUN_TIMED_TARGET'])(
    'requires participant selection on %s before registration',
    (type) => {
      const incoming = structuredClone(JRSF_2026_BR60S_FINAL);
      const script = incoming.capabilities.commands!.finalScript!;
      Object.assign(script.main[0]!, { effect: { type, purpose: 'MATCH' } });
      expect(() => defineRulePack(incoming)).toThrow('main.0.effect.participantSelection = missing or invalid');
    },
  );

  it('reports missing entries in an imported script', () => {
    const incoming = structuredClone(JRSF_2026_BR60S_FINAL);
    const steps = incoming.capabilities.commands!.finalScript!.shootOff;
    Reflect.deleteProperty(steps, '1');
    expect(() => defineRulePack(incoming)).toThrow('shootOff.1.actor = missing or invalid');
  });

  it('lists unsupported steps even on an unused branch and leaves the registry untouched', () => {
    const incoming = structuredClone(JRSF_2026_BR60S_FINAL);
    const branch = incoming.capabilities.commands!.finalScript!.shootOff;
    Object.assign(branch[0]!, { kind: 'STAMP_PAPER' });
    Object.assign(branch[1]!, { effect: { type: 'FILE_UNKNOWN_PAPER' } });
    const registry = new RulePackRegistry();
    const missing = /shootOff\.0\.kind = "STAMP_PAPER".*shootOff\.1\.effect\.type = "FILE_UNKNOWN_PAPER"/;
    expect(() => defineRulePack(incoming)).toThrow(missing);
    expect(() => registry.register(incoming)).toThrow(missing);
    expect(registry.getAll()).toEqual([]);
  });

  it('starts empty and preserves explicitly registered definitions', () => {
    const registry = new RulePackRegistry();
    expect(registry.getAll()).toEqual([]);
    expect(registry.findForEvent('AR60', '2026-07-01')).toBeNull();
    expect(() => registry.getById('missing')).toThrow('Rule Pack "missing" is not registered');
    registry.register(ISSF_2026_AR60);
    expect(registry.getById(ISSF_2026_AR60.id)).toBe(ISSF_2026_AR60);
    expect(registry.getAll()).toEqual([ISSF_2026_AR60]);
    const snapshot = registry.getAll();
    snapshot.pop();
    expect(registry.getAll()).toEqual([ISSF_2026_AR60]);
    expect(() => registry.register({ ...ISSF_2026_AR60, displayName: 'Duplicate' })).toThrow(
      `Rule Pack "${ISSF_2026_AR60.id}" is already registered`,
    );
    expect(registry.getById(ISSF_2026_AR60.id)).toBe(ISSF_2026_AR60);
  });

  it('selects the latest effective definition independently of registration order', () => {
    const old = pack('old', '2026-01-01', '2026-12-31');
    const current = pack('current', '2026-07-01');
    const future = pack('future', '2027-01-01');
    for (const definitions of [
      [old, current, future],
      [future, current, old],
    ]) {
      const registry = new RulePackRegistry(definitions);
      expect(registry.findForEvent('AR60', '2026-06-30')).toBe(old);
      expect(registry.findForEvent('AR60', '2026-07-01')).toBe(current);
      expect(registry.findForEvent('AR60', '2026-12-31')).toBe(current);
      expect(registry.findForEvent('AR60', '2027-01-01')).toBe(future);
      expect(registry.findForEvent('AP60', '2026-07-01')).toBeNull();
    }
  });

  it('keeps the first registered definition when effective dates tie', () => {
    const first = pack('first', '2026-07-01');
    const second = pack('second', '2026-07-01');
    expect(new RulePackRegistry([first, second]).findForEvent('AR60', '2026-07-01')).toBe(first);
    expect(new RulePackRegistry([second, first]).findForEvent('AR60', '2026-07-01')).toBe(second);
  });

  it('validates a definition before registration and protects the registered dates from changes', () => {
    const registry = new RulePackRegistry();
    const invalid = pack('event', '2026-07-01', '');
    expect(() => registry.register(invalid)).toThrow('authority.effectiveUntil');
    expect(registry.getAll()).toEqual([]);
    expect(Object.isFrozen(invalid.authority)).toBe(false);

    const valid = pack('event', '2026-07-01');
    registry.register(valid);
    expect(Reflect.set(valid.authority, 'effectiveFrom', '2027-01-01')).toBe(false);
    expect(registry.findForEvent('AR60', '2026-07-01')).toBe(valid);
  });

  it.each(['2026-02-29', '2026-04-31', '2026-1-01', '2026-10-01T00:00:00Z', 'unknown'])(
    'does not select rules for an invalid calendar date %s',
    (date) => {
      const registry = new RulePackRegistry([pack('event', '2026-01-01')]);
      expect(registry.findForEvent('AR60', date)).toBeNull();
      expect(registry.findForEvent('AR60', '2028-02-29')?.id).toBe('event');
    },
  );

  it('includes both effective boundaries and excludes dates outside them', () => {
    const bounded = pack('bounded', '2026-07-01', '2026-12-31');
    const registry = new RulePackRegistry([bounded]);
    expect(registry.findForEvent('AR60', '2026-06-30')).toBeNull();
    expect(registry.findForEvent('AR60', '2026-07-01')).toBe(bounded);
    expect(registry.findForEvent('AR60', '2026-12-31')).toBe(bounded);
    expect(registry.findForEvent('AR60', '2027-01-01')).toBeNull();
  });
});
