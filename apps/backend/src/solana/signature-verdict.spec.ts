import { signatureVerdict } from './signature-verdict';

describe('signatureVerdict', () => {
  const err = { InstructionError: [0, 'Custom'] };

  it.each([
    [undefined, 'unseen'],
    [{ confirmationStatus: null, err: null }, 'unseen'],
    [{ confirmationStatus: 'processed', err: null }, 'landing'],
    [{ confirmationStatus: 'processed', err }, 'landing'],
    [{ confirmationStatus: 'confirmed', err }, 'failed'],
    [{ confirmationStatus: 'finalized', err }, 'failed'],
    [{ confirmationStatus: 'confirmed', err: null }, 'confirmed'],
    [{ confirmationStatus: 'finalized', err: null }, 'confirmed'],
  ] as const)('reads %j as %s', (status, verdict) => {
    expect(signatureVerdict(status)).toBe(verdict);
  });
});
