import { describe, expect, it } from 'vitest';
import { appBase, LIVE_APP_URL } from './app-base.mjs';

describe('appBase (dev-login --base)', () => {
  it('defaults_to_the_live_app', () => {
    expect(appBase(undefined)).toEqual({ url: LIVE_APP_URL });
    expect(LIVE_APP_URL).toBe('https://aziz-turgunoff.github.io/hq/');
  });

  it('allows_local_previews_and_the_live_origin_and_strips_query_and_hash', () => {
    expect(appBase('http://localhost:4173/hq/')).toEqual({ url: 'http://localhost:4173/hq/' });
    expect(appBase('http://127.0.0.1:5173/hq/?x=1#/board')).toEqual({ url: 'http://127.0.0.1:5173/hq/' });
    expect(appBase('https://aziz-turgunoff.github.io/hq/')).toEqual({ url: 'https://aziz-turgunoff.github.io/hq/' });
  });

  it('refuses_any_other_host_so_a_typo_cannot_send_a_live_token_away', () => {
    for (const bad of [
      'https://aziz-turgunof.github.io/hq/',
      'https://evil.example/hq/',
      'http://localhost.evil.example/hq/',
      'http://localhost@evil.example/hq/',
      'http://user:pw@localhost:4173/hq/',
      'http://aziz-turgunoff.github.io/hq/',
      'https://aziz-turgunoff.github.io.evil.example/hq/',
      'ftp://localhost/hq/',
      'localhost:4173/hq/',
      '',
    ]) {
      expect(appBase(bad), bad).toHaveProperty('error');
    }
  });
});
