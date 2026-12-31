import { describe, expect, it } from 'vitest';
import { waNumber } from '../src/web/ShareDoc.js';

describe('WhatsApp number', () => {
  it('adds India code to a 10-digit mobile, keeps a full number, empty lets WhatsApp ask', () => {
    expect(waNumber('98765 43210')).toBe('919876543210');
    expect(waNumber('09876543210')).toBe('919876543210');
    expect(waNumber('+91 98765-43210')).toBe('919876543210');
    expect(waNumber('+971 50 123 4567')).toBe('971501234567');
    expect(waNumber('')).toBe('');
    expect(waNumber('12345')).toBeNull();
    expect(waNumber('1234567890')).toBeNull();
  });
});
