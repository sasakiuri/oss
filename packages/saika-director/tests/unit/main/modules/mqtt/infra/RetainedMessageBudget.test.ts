// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';

import { RetainedMessageBudget, retainedLimits } from '@/main/modules/mqtt/infra/RetainedMessageBudget';

function fillBytes(budget: RetainedMessageBudget) {
  for (let i = 0; i < retainedLimits.totalBytes / retainedLimits.payloadBytes; i++) {
    const topic = `saika/${i}`;
    budget.apply(topic, retainedLimits.payloadBytes - Buffer.byteLength(topic));
  }
}

describe('Retained MQTT limits', () => {
  it('accounts for UTF-8 topic bytes, replacements and deletion, including at capacity', () => {
    const budget = new RetainedMessageBudget();
    fillBytes(budget);
    const persist = vi.fn();
    expect(() => budget.apply('extra', 1, persist)).toThrow(/cache is full/);
    expect(persist).not.toHaveBeenCalled();
    budget.apply('saika/0', retainedLimits.payloadBytes - Buffer.byteLength('saika/0') - 3);
    expect(() => budget.apply('\u5927', 1)).toThrow(/cache is full/);
    budget.apply('OK', 1);
    budget.apply('absent', 0);
    expect(() => budget.apply('OK', 2)).toThrow(/cache is full/);
    budget.apply('OK', 0, persist);
    budget.apply('saika/0', retainedLimits.payloadBytes - Buffer.byteLength('saika/0'), persist);
    expect(persist).toHaveBeenCalledTimes(2);
  });

  it('preserves accounting after failed writes or deletes', () => {
    const budget = new RetainedMessageBudget();
    const fail = () => {
      throw new Error('write failed');
    };
    expect(() => budget.apply('absent', 1, fail)).toThrow('write failed');
    fillBytes(budget);
    expect(() => budget.apply('saika/0', 0, fail)).toThrow('write failed');
    expect(() => budget.apply('extra', 1)).toThrow(/cache is full/);
  });

  it('limits the number of small topics and permits a replacement without opening a new slot', () => {
    const budget = new RetainedMessageBudget();
    for (let i = 0; i < retainedLimits.topics; i++) budget.apply(String(i), 1);
    budget.apply('1', 2);
    expect(() => budget.apply('new', 1)).toThrow(/cache is full/);
    budget.apply('1', 0);
    budget.apply('new', 1);
  });

  it('checks individual limits before storage', () => {
    const budget = new RetainedMessageBudget();
    const persist = vi.fn();
    budget.apply('a'.repeat(retainedLimits.topicBytes), retainedLimits.payloadBytes, persist);
    expect(() => budget.apply('a'.repeat(retainedLimits.topicBytes + 1), 1, persist)).toThrow(/size/);
    expect(() => budget.apply('a', retainedLimits.payloadBytes + 1, persist)).toThrow(/size/);
    expect(persist).toHaveBeenCalledOnce();
  });
});
