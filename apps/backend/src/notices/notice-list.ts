/**
 * What Prydd needs every Consumer to see on Home right now: a security
 * warning, an outage, a change to how money moves.
 *
 * A notice is the first banner on Home for as long as it runs, ahead of
 * everything the app would put there itself, and a tap opens its full words.
 * The app reads this list on launch and when it returns to the foreground, so
 * a notice reaches every installed build once this server is deployed. Adding
 * one is a dated entry here, reviewed like any other change.
 */

export type NoticeKind =
  /** Something that puts money or an Account at risk. Shown first. */
  | 'security'
  /** Anything else worth interrupting Home for. */
  | 'info';

export interface NoticeLink {
  label: string;
  /** https only; the app refuses anything else. */
  url: string;
}

export interface Notice {
  /** Never reused: the app tells notices apart by it. */
  id: string;
  kind: NoticeKind;
  /** The banner's first line. The banner does not wrap, so about 28 characters. */
  title: string;
  /** The banner's second line, about 34 characters. */
  subtitle: string;
  /** The page a tap opens: one short paragraph each. */
  body: string[];
  link?: NoticeLink;
  from: Date;
  until: Date;
}

export const NOTICES: Notice[] = [];

const ORDER: Record<NoticeKind, number> = { security: 0, info: 1 };

/** The notices running at `now`: security first, then the newest. */
export function noticesAt(now: Date, notices: Notice[] = NOTICES): Notice[] {
  return notices
    .filter((notice) => notice.from <= now && now < notice.until)
    .sort(
      (a, b) =>
        ORDER[a.kind] - ORDER[b.kind] || b.from.getTime() - a.from.getTime(),
    );
}
