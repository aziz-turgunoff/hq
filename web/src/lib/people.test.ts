import { describe, expect, it } from 'vitest';
import { changedPersonFields, normalizeUsername, readPersonForm, usernameError } from './people';

describe('normalizeUsername', () => {
  it('stores lowercase without the @', () => {
    expect(normalizeUsername('@Aziz_Turgunoff')).toBe('aziz_turgunoff');
    expect(normalizeUsername('  islom_k  ')).toBe('islom_k');
  });

  it('accepts a pasted t.me link', () => {
    expect(normalizeUsername('https://t.me/Sardor_Dev')).toBe('sardor_dev');
    expect(normalizeUsername('t.me/sardor_dev/')).toBe('sardor_dev');
  });
});

describe('usernameError', () => {
  it('requires a value', () => {
    expect(usernameError('')).toBe('required');
    expect(usernameError(' @ ')).toBe('required');
  });

  it('follows Telegram rules: letters, digits, underscores; starts with a letter; 4–32 long', () => {
    expect(usernameError('@aziz_turgunoff')).toBeNull();
    expect(usernameError('abcd')).toBeNull();
    expect(usernameError('abc')).toBe('invalid'); // too short
    expect(usernameError('1abcde')).toBe('invalid'); // starts with a digit
    expect(usernameError('abc de')).toBe('invalid');
    expect(usernameError('abcde_')).toBe('invalid'); // ends with an underscore
    expect(usernameError('a'.repeat(33))).toBe('invalid');
    expect(usernameError('aziz-t')).toBe('invalid');
  });
});

describe('readPersonForm / changedPersonFields', () => {
  const form = { name: '  Islom Karimov ', telegram_username: '@Islom_K', language: 'ru' as const, can_create_projects: true };

  it('trims the name and normalises the username', () => {
    expect(readPersonForm(form)).toEqual({
      fields: { name: 'Islom Karimov', telegram_username: 'islom_k', language: 'ru', can_create_projects: true },
      errors: {},
    });
  });

  it('reports a missing name and a bad username', () => {
    expect(readPersonForm({ ...form, name: ' ', telegram_username: 'x y' }).errors).toEqual({ name: 'required', username: 'invalid' });
  });

  it('sends only changed fields', () => {
    const existing = { name: 'Islom Karimov', telegram_username: 'islom_k', language: 'ru' as const, can_create_projects: false };
    expect(changedPersonFields(existing, readPersonForm(form).fields!)).toEqual({ can_create_projects: true });
  });
});
