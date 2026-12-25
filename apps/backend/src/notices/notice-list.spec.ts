import { NOTICES, noticesAt, type Notice } from './notice-list';

const notice = (over: Partial<Notice>): Notice => ({
  id: 'n',
  kind: 'info',
  title: 'Title',
  subtitle: 'Subtitle',
  body: ['Body'],
  from: new Date('2026-12-20T00:00:00Z'),
  until: new Date('2026-12-27T00:00:00Z'),
  ...over,
});

describe('noticesAt', () => {
  const now = new Date('2026-12-23T12:00:00Z');

  it('leaves out a notice that has not started or has ended', () => {
    const running = noticesAt(now, [
      notice({ id: 'later', from: new Date('2026-12-24T00:00:00Z') }),
      notice({ id: 'over', until: new Date('2026-12-23T12:00:00Z') }),
      notice({ id: 'now' }),
    ]);
    expect(running.map((n) => n.id)).toEqual(['now']);
  });

  it('puts security ahead of everything, then the newest', () => {
    const running = noticesAt(now, [
      notice({ id: 'old-info', from: new Date('2026-12-20T00:00:00Z') }),
      notice({ id: 'new-info', from: new Date('2026-12-22T00:00:00Z') }),
      notice({
        id: 'security',
        kind: 'security',
        from: new Date('2026-12-19T00:00:00Z'),
      }),
    ]);
    expect(running.map((n) => n.id)).toEqual([
      'security',
      'new-info',
      'old-info',
    ]);
  });
});

describe('the notice list', () => {
  it('uses each id once', () => {
    const ids = NOTICES.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('fits every notice to the banner and links over https', () => {
    for (const n of NOTICES) {
      expect(n.title.length).toBeLessThanOrEqual(30);
      expect(n.subtitle.length).toBeLessThanOrEqual(38);
      expect(n.body.length).toBeGreaterThan(0);
      expect(n.from.getTime()).toBeLessThan(n.until.getTime());
      if (n.link) expect(n.link.url).toMatch(/^https:\/\//);
    }
  });
});
