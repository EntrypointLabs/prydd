import { bankLogoKeyForName } from './bank-logos';

describe('bankLogoKeyForName', () => {
  it.each([
    ['GTBank', 'gtbank'],
    ['GTBank Plc', 'gtbank'],
    ['Guaranty Trust Bank', 'gtbank'],
    ['ACCESS BANK', 'access-bank'],
    ['First Bank of Nigeria', 'first-bank'],
    ['First City Monument Bank', 'fcmb'],
    ['United Bank for Africa', 'uba'],
    ['Kuda Microfinance Bank', 'kuda'],
    ['Moniepoint MFB', 'moniepoint'],
    ['Paycom (Opay)', 'opay'],
  ])('knows %s', (name, key) => {
    expect(bankLogoKeyForName(name)).toBe(key);
  });

  it('leaves a bank it has no logo for to the monogram', () => {
    expect(bankLogoKeyForName('Nombank MFB')).toBeNull();
    expect(bankLogoKeyForName('First Generation Mortgage Bank')).toBeNull();
    expect(bankLogoKeyForName('Bank')).toBeNull();
  });
});
