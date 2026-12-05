import { describe, expect, it } from 'vitest';
import { dobFromSaId, parseTypedDate } from './common';

describe('typed dates and SA ID numbers', () => {
  it('reads dates typed in common South African ways', () => {
    expect(parseTypedDate('23/09/1983')).toBe('1983-09-23');
    expect(parseTypedDate('23-9-1983')).toBe('1983-09-23');
    expect(parseTypedDate('23 9 1983')).toBe('1983-09-23');
    expect(parseTypedDate('23091983')).toBe('1983-09-23');
    expect(parseTypedDate('1983-09-23')).toBe('1983-09-23');
    expect(parseTypedDate('31/02/1983')).toBeNull();
    expect(parseTypedDate('23/09')).toBeNull();
  });
  it('takes the birth date from a 13-digit ID number', () => {
    expect(dobFromSaId('8309236702087')).toBe('1983-09-23');
    expect(dobFromSaId('0501015800086')).toBe('2005-01-01');
    expect(dobFromSaId('83092367')).toBeNull();
  });
});
