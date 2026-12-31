import { describe, expect, it } from 'vitest';
import { greetingFor, topQuestions } from '../src/web/AssistantWidget';

describe('ERP Assistant welcome', () => {
  it('greets by the time of day', () => {
    expect(greetingFor(new Date(2026, 11, 19, 8, 0))).toBe('Good morning');
    expect(greetingFor(new Date(2026, 11, 19, 11, 59))).toBe('Good morning');
    expect(greetingFor(new Date(2026, 11, 19, 12, 0))).toBe('Good afternoon');
    expect(greetingFor(new Date(2026, 11, 19, 16, 59))).toBe('Good afternoon');
    expect(greetingFor(new Date(2026, 11, 19, 17, 0))).toBe('Good evening');
    expect(greetingFor(new Date(2026, 11, 19, 23, 30))).toBe('Good evening');
  });
  it('shows three questions, the most asked first', () => {
    const all = ['A', 'B', 'C', 'D', 'E'];
    expect(topQuestions(all, {})).toEqual(['A', 'B', 'C']);
    expect(topQuestions(all, { E: 3, C: 1 })).toEqual(['E', 'C', 'A']);
    expect(topQuestions(['A'], {})).toEqual(['A']);
  });
});
