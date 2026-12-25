import { CIS4 } from '@concordium/web-sdk';
import { describe, expect, it } from 'vitest';
import { assertCredentialsActive } from '../src/identity-chain.js';

describe('assertCredentialsActive', () => {
  it('pins the SDK values the check relies on', () => {
    expect(CIS4.CredentialStatus.Active).toBe(0);
    expect(CIS4.CredentialStatus.Revoked).toBe(1);
    expect(CIS4.CredentialStatus.Expired).toBe(2);
    expect(CIS4.CredentialStatus.NotActivated).toBe(3);
  });

  it('accepts Active credentials', () => {
    expect(() => assertCredentialsActive([{ status: CIS4.CredentialStatus.Active }])).not.toThrow();
    expect(() => assertCredentialsActive([{ status: CIS4.CredentialStatus.Active }, { status: CIS4.CredentialStatus.Active }])).not.toThrow();
  });

  it.each([
    ['Revoked', CIS4.CredentialStatus.Revoked],
    ['Expired', CIS4.CredentialStatus.Expired],
    ['NotActivated', CIS4.CredentialStatus.NotActivated],
  ])('refuses %s', (name, status) => {
    expect(() => assertCredentialsActive([{ status }])).toThrow(`credential is not active (status ${status}, ${name})`);
  });

  it('refuses if any one credential is not Active', () => {
    expect(() => assertCredentialsActive([{ status: CIS4.CredentialStatus.Active }, { status: CIS4.CredentialStatus.Revoked }])).toThrow(/Revoked/);
  });
});
