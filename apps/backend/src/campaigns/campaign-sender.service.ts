import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import type Redis from 'ioredis';
import { EarnService } from '../earn/earn.service';
import {
  FX_QUOTE_PROVIDER,
  type FxQuoteProvider,
} from '../fx/fx-quote-provider.interface';
import {
  NOTICE_KIND,
  PUSH_SENDER,
} from '../notifications/push-sender.interface';
import type { PushSender } from '../notifications/push-sender.interface';
import { REDIS_CLIENT } from '../redis/redis.constants';
import {
  type CampaignOccurrence,
  type CampaignAudience,
  dueOccurrences,
  IDLE_DOLLARS_MIN_MICRO,
  type LiveFigures,
} from './campaign-calendar';
import {
  CAMPAIGN_RECIPIENTS,
  type CampaignDevice,
  type CampaignRecipients,
} from './campaign-recipients';

/** Outlives the late window by days, so a claim cannot lapse mid-window. */
const CLAIM_TTL_SECONDS = 7 * 24 * 60 * 60;

/**
 * On by default in production only, so a laptop or CI run pointed at a
 * database with real tokens in it never greets anyone. `false` in production
 * stops every campaign without a deploy.
 */
export function pushCampaignsEnabled(config: ConfigService): boolean {
  const value = config.get<boolean>('PUSH_CAMPAIGNS_ENABLED');
  return value ?? config.get<string>('NODE_ENV') === 'production';
}

/**
 * Sends the campaign pushes in the calendar when they fall due.
 *
 * Ticks hourly and decides what is due from the calendar in memory, so an
 * hour with nothing to send touches neither Postgres nor Redis and an idle
 * database can stay asleep.
 */
@Injectable()
export class CampaignSender {
  private readonly logger = new Logger(CampaignSender.name);

  constructor(
    private readonly config: ConfigService,
    @Inject(CAMPAIGN_RECIPIENTS)
    private readonly recipients: CampaignRecipients,
    @Inject(PUSH_SENDER) private readonly push: PushSender,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly earn: EarnService,
    @Inject(FX_QUOTE_PROVIDER) private readonly fx: FxQuoteProvider,
  ) {}

  @Cron('0 * * * *', { timeZone: 'UTC' })
  async tick(now = new Date()): Promise<void> {
    if (!pushCampaignsEnabled(this.config)) return;
    for (const occurrence of dueOccurrences(now)) {
      try {
        await this.send(occurrence);
      } catch (err) {
        this.logger.warn(`campaign.failed id=${occurrence.id}`, err);
      }
    }
  }

  private async send(occurrence: CampaignOccurrence): Promise<void> {
    // At most once. The claim is taken before anything goes out and is never
    // given back, so a send that fails halfway is not repeated: a second copy
    // of a greeting is worse than a missing one.
    const claimed = await this.redis.set(
      `push-campaign:${occurrence.id}`,
      new Date().toISOString(),
      'EX',
      CLAIM_TTL_SECONDS,
      'NX',
    );
    if (claimed !== 'OK') return;

    const { campaign } = occurrence;
    const message = campaign.compose(await this.liveFigures());
    if (!message) {
      this.logger.warn(
        `campaign.skipped id=${occurrence.id} reason=no_figures`,
      );
      return;
    }

    const devices = await this.audience(campaign.audience);
    if (devices.length === 0) {
      this.logger.log(`campaign.skipped id=${occurrence.id} reason=no_devices`);
      return;
    }

    const { invalidTokens } = await this.push.send(
      devices.map((d) => ({
        token: d.token,
        ...message,
        data: {
          kind: NOTICE_KIND.campaign,
          reference: occurrence.id,
          ...(campaign.screen ? { screen: campaign.screen } : {}),
        },
        expiresAt: occurrence.expiresAt,
      })),
    );
    const people = new Set(devices.map((d) => d.userId)).size;
    this.logger.log(
      `campaign.sent id=${occurrence.id} people=${people} devices=${devices.length} dead=${invalidTokens.length}`,
    );
    await this.recipients.forget(invalidTokens);
  }

  private async audience(
    audience: CampaignAudience,
  ): Promise<CampaignDevice[]> {
    const devices = await this.recipients.reachable();
    if (audience === 'everyone') return devices;

    const vaults = [
      ...new Set(devices.flatMap((d) => (d.vault ? [d.vault] : []))),
    ];
    const balances = await this.earn.usdcBalances(vaults);
    return devices.filter(
      (d) =>
        d.vault !== null &&
        (balances.get(d.vault) ?? 0n) >= IDLE_DOLLARS_MIN_MICRO,
    );
  }

  /** A figure that cannot be read is null; the campaign decides what that means. */
  private async liveFigures(): Promise<LiveFigures> {
    const [earn, quote] = await Promise.allSettled([
      this.earn.offer(),
      this.fx.getQuote(),
    ]);
    const perUsd =
      quote.status === 'fulfilled' ? Number(quote.value.ngnPerUsdc) : NaN;
    return {
      earn: earn.status === 'fulfilled' ? earn.value : null,
      nairaPerUsd: Number.isFinite(perUsd) && perUsd > 0 ? perUsd : null,
    };
  }
}
