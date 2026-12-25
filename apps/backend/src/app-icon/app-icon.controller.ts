import { Controller, Get, Header, Query } from '@nestjs/common';
import {
  iconSeasonAt,
  isIconPlatform,
  type SeasonalIconName,
} from './icon-seasons';

export interface AppIconResponse {
  /** The season whose icon the app should wear, or null for the usual icon. */
  season: {
    id: string;
    icon: SeasonalIconName;
    from: string;
    /** When it comes off, so a phone that stays offline still takes it off. */
    until: string;
  } | null;
}

/**
 * The icon the app should have on the home screen right now.
 *
 * Unauthenticated, because the icon belongs to the phone and not to an
 * Account, and the answer is the same for everyone on a platform. Never
 * cached: a season taken out of the list has to stop reaching phones on their
 * next look.
 */
@Controller('app-icon')
export class AppIconController {
  @Get()
  @Header('Cache-Control', 'no-store')
  current(@Query('platform') platform?: string): AppIconResponse {
    // A build that does not say what it runs on is left on its usual icon.
    const season = isIconPlatform(platform)
      ? iconSeasonAt(new Date(), platform)
      : null;
    return {
      season: season && {
        id: season.id,
        icon: season.icon,
        from: season.from.toISOString(),
        until: season.until.toISOString(),
      },
    };
  }
}
