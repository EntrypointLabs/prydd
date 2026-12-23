import { Controller, Get, Header } from '@nestjs/common';
import { noticesAt, type NoticeKind, type NoticeLink } from './notice-list';

export interface NoticeResponse {
  id: string;
  kind: NoticeKind;
  title: string;
  subtitle: string;
  body: string[];
  link: NoticeLink | null;
  /** When it stops running, so a phone holding it offline can drop it. */
  until: string;
}

/**
 * The notices running right now, most pressing first.
 *
 * Unauthenticated, because the same words go to everyone and the app reads
 * them before anyone signs in. Never cached: a warning that a proxy held back,
 * or kept serving after it was withdrawn, would defeat the point.
 */
@Controller('notices')
export class NoticesController {
  @Get()
  @Header('Cache-Control', 'no-store')
  current(): NoticeResponse[] {
    return noticesAt(new Date()).map((notice) => ({
      id: notice.id,
      kind: notice.kind,
      title: notice.title,
      subtitle: notice.subtitle,
      body: notice.body,
      link: notice.link ?? null,
      until: notice.until.toISOString(),
    }));
  }
}
