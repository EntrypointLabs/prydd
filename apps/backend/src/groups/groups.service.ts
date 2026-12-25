import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PublicKey, type TransactionInstruction } from '@solana/web3.js';
import { createHash } from 'node:crypto';
import {
  associatedTokenAddress,
  buildApproveGroupPayment,
  buildCloseGroupPayment,
  buildConfirmLeave,
  buildDeclineGroupPayment,
  buildFinishLeave,
  buildLeaveGroup,
  buildProposeGroupPayment,
  buildProvisionGroup,
  buildSpend,
  deriveAccountAddresses,
  deriveGroupPolicies,
  GROUP_THRESHOLD,
  groupPaymentTransfers,
  groupPolicySeeds,
  readTransaction,
  resolveSpendRoute,
  SETTINGS_TIME_LOCK_SECONDS,
  type AccountAddresses,
  type ProposalState,
} from '@prydd/smart-account';

import { SeedTakenError } from '../account/account.errors';
import {
  SPEND_CHAIN,
  SQUADS_ACCOUNT_STORE,
} from '../account/account.interface';
import type {
  SpendChain,
  SquadsAccountStore,
} from '../account/account.interface';
import type { JarArt } from '../earn/jars';
import { normalizeName } from '../names/name-rules';
import { NamesService } from '../names/names.service';
import { NAMES_STORE, type NamesStore } from '../names/names.store';
import {
  PREPARED_TX_STORE,
  PREPARED_TX_TTL_SECONDS,
  type PreparedTxStore,
} from '../prepared/prepared-tx.interface';
import { SendLimitsService } from '../transfer/send-limits';
import { TransferService } from '../transfer/transfer.service';
import {
  GROUP_RECORDS,
  type Group,
  type GroupLeave,
  type GroupMember,
  type GroupPayment,
  type GroupRecords,
} from './group-records';
import { GroupError } from './groups.errors';
import {
  GROUPS_CHAIN,
  type GroupSetupState,
  type GroupsChain,
} from './groups-chain';
import {
  ACTIVITY_LIMIT,
  MOVEMENT_LIMIT,
  GROUPS_STARTED,
  LEAVES_ASKED,
  MAX_GROUPS_JOINED,
  MAX_GROUPS_STARTED,
  closedAs,
  settledAs,
  shortAddress,
  USDC_DECIMALS,
  type ClosedPayment,
  type GroupKind,
  type GroupPaymentRoute,
} from './groups';

/** The seed comes from a counter every creator shares, so a lost race is retried. */
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const SEED_RETRIES = 3;
const HISTORIES_PER_READ = 3;
const REOPEN_AFTER_MS = 60_000;
const HISTORY_RETRY_MS = 10_000;

export interface GroupInput {
  name: string;
  kind: GroupKind;
  art: JarArt;
  /** Prydd names of everyone but the caller. */
  memberNames: string[];
  dailyLimitRaw: string;
}

export interface PaymentInput {
  recipientName?: string;
  recipientAddress?: string;
  amountRaw: string;
  note?: string | null;
}

type PaymentPin = {
  amountRaw: string;
  destination: string;
  destinationTokenAccount: string;
  recipientLabel: string;
  note: string | null;
  transactionIndex: string | null;
  /** Whether the fee payer opens the recipient's token account, at our rent. */
  opensAccount: boolean;
};

export interface Submitted {
  signature: string;
  status?: GroupPayment['status'];
  paymentId?: string;
}

/** What a prepared message was built to do, held until it comes back signed. */
type Pin = {
  groupId: string;
  userId: string;
  lastValidBlockHeight: number;
  /** Set once it is broadcast, so a retry asks after it instead of sending. */
  sent?: string;
  /** Set once the transaction lands, so a retry only finishes the records. */
  landed?: string;
  /** Set once the records are saved, so a retry gets the same answer. */
  outcome?: Submitted;
} & (
  | { kind: 'setup'; final: boolean }
  | ({ kind: 'alone' | 'propose' } & PaymentPin)
  | {
      kind: 'approve';
      paymentId: string;
      destination: string;
      /** Whether the fee payer opens the recipient's token account again. */
      opensAccount: boolean;
    }
  | {
      kind: 'decline';
      paymentId: string;
      /** The decline that settles the payment also closes it, in one go. */
      closes: boolean;
    }
  | { kind: 'leave'; transactionIndex: string }
  | { kind: 'confirm-leave' | 'finish-leave'; leaveId: string }
);

/** A member's leave still waiting, as the chain has it now. */
interface Leaving {
  leave: GroupLeave;
  leaver: GroupMember;
  /** When it can be carried out, once someone else has confirmed it. */
  readyAt: Date | null;
}

interface Unsigned {
  unsignedTxBase64: string;
  messageBase64: string;
  lastValidBlockHeight: number;
}

/**
 * Groups: one Squads Account shared by 2 to 5 Consumers. Each member pays
 * alone up to their own daily limit; anything above it waits for a second
 * member. Every transaction is signed on the members' phones with their
 * primary signers. Prydd only pays fees and rent, so the settlement authority
 * completes what a phone signed, and only ever a message this service built.
 */
@Injectable()
export class GroupsService {
  private readonly logger = new Logger(GroupsService.name);
  /** Sent transactions being asked after, so each has one follower. */
  private readonly following = new Set<string>();
  /**
   * Closed payments whose history could not say how they ended. Anyone can pad
   * a history, so each is read again less and less often.
   */
  private readonly unclear = new Map<string, { wait: number; at: number }>();
  private usdcTerms?: Promise<{ mint: PublicKey; tokenProgram: PublicKey }>;

  constructor(
    @Inject(GROUP_RECORDS) private readonly records: GroupRecords,
    @Inject(GROUPS_CHAIN) private readonly chain: GroupsChain,
    @Inject(SPEND_CHAIN) private readonly spend: SpendChain,
    @Inject(SQUADS_ACCOUNT_STORE) private readonly accounts: SquadsAccountStore,
    @Inject(NAMES_STORE) private readonly nameRecords: NamesStore,
    private readonly names: NamesService,
    @Inject(PREPARED_TX_STORE) private readonly prepared: PreparedTxStore,
    private readonly transfers: TransferService,
    private readonly config: ConfigService,
    private readonly sendLimits: SendLimitsService,
  ) {}

  /**
   * Money can reach a group as it is being closed, or long after, and only its
   * members can move it. A group closed a moment ago is left alone, since a
   * node running behind may still show what emptied it as not sent.
   */
  private async reopenFunded(userId: string): Promise<void> {
    const closed = await this.records.closedBefore(
      userId,
      new Date(Date.now() - REOPEN_AFTER_MS),
    );
    if (!closed.length) return;
    const balances = await this.balances(closed.map((g) => g.vaultAddress));
    for (const group of closed) {
      if (!balances.get(group.vaultAddress)) continue;
      await this.records.reopen(group.id);
      this.logger.log(`group.reopened group_id=${group.id}`);
    }
  }

  async list(userId: string) {
    await this.reopenFunded(userId);
    const all = await this.records.forUser(userId);
    if (!all.length)
      return {
        groups: [],
        movements: [],
        movementsCompleteAfter: null,
        canCreate: await this.canStart(userId),
      };
    const leaving = new Map<string, Leaving>();
    const left = new Set<string>();
    await Promise.all(
      (await this.records.openLeaves(all.map((g) => g.id))).map(
        async (leave) => {
          const group = all.find((g) => g.id === leave.groupId)!;
          const now = await this.settleLeave(
            group,
            await this.records.members(group.id),
            leave,
          );
          if (!now.members.some((m) => m.userId === userId)) left.add(group.id);
          else if (now.leaving) leaving.set(group.id, now.leaving);
        },
      ),
    );
    const groups = all.filter((g) => !left.has(g.id));
    if (!groups.length)
      return {
        groups: [],
        movements: [],
        movementsCompleteAfter: null,
        canCreate: await this.canStart(userId),
      };
    const ids = groups.map((g) => g.id);
    const [balances, others, memberCounts, moved, started, toEmpty] =
      await Promise.all([
        this.balances(groups.map((g) => g.vaultAddress)),
        this.records.waitingCounts(ids, userId),
        this.records.memberCounts(ids),
        this.records.movements(
          groups,
          this.config.getOrThrow<string>('EXPO_PUBLIC_USDC_MINT_ADDRESS'),
          MOVEMENT_LIMIT,
        ),
        this.records.startedCount(userId),
        this.records.vaultsToEmpty(userId),
      ]);
    // Votes live on chain, so only groups with someone else's payment
    // waiting are asked which of those this member has not voted on yet.
    const waiting = new Map(
      await Promise.all(
        groups
          .filter((g) => others.has(g.id))
          .map(
            async (g) => [g.id, await this.awaitingVote(userId, g)] as const,
          ),
      ),
    );
    return {
      groups: groups.map((g) => {
        const leave = leaving.get(g.id);
        return {
          ...summary(g, {
            balance: balances.get(g.vaultAddress) ?? 0n,
            memberCount: memberCounts.get(g.id) ?? 0,
            waitingCount:
              (waiting.get(g.id) ?? 0) + (toConfirm(leave, userId) ? 1 : 0),
            leavingReadyAt: leave?.readyAt ?? null,
          }),
          mustEmpty: toEmpty.includes(g.vaultAddress),
        };
      }),
      // Every member's total includes all of a group's money, so whoever
      // moves it moves everyone's total. The balance chart replays these.
      movements: moved.movements.map((m) => ({
        groupId: m.groupId,
        direction: m.direction,
        amountRaw: m.amountRaw.toString(),
        counterparty: m.counterparty,
        at: m.at.toISOString(),
      })),
      // The chart replays nothing older, so it never walks past a movement
      // the limit left out.
      movementsCompleteAfter: moved.completeAfter?.toISOString() ?? null,
      canCreate: started < MAX_GROUPS_STARTED && (await this.canStart(userId)),
    };
  }

  async get(userId: string, groupId: string) {
    const { group, members, me, leaving } = await this.membership(
      userId,
      groupId,
    );
    const waiting = await this.reconcile(
      group,
      members,
      await this.records.waiting(groupId),
    );
    const [recent, balances] = await Promise.all([
      this.records.recent(groupId, ACTIVITY_LIMIT),
      this.balances([group.vaultAddress]),
    ]);
    const names = await this.nameRecords.activeNamesFor([
      ...new Set([
        ...members.map((m) => m.userId),
        ...recent.map((p) => p.proposedBy),
      ]),
    ]);
    const balance = balances.get(group.vaultAddress) ?? 0n;
    const person = (id: string) => ({
      userId: id,
      name: names.get(id) ?? null,
      isMe: id === userId,
    });
    return {
      ...summary(group, {
        balance,
        memberCount: members.length,
        waitingCount:
          waiting.filter((entry) => needsVote(entry, me)).length +
          (toConfirm(leaving, userId) ? 1 : 0),
        leavingReadyAt: leaving?.readyAt ?? null,
      }),
      seats: group.seats,
      settingsAddress: group.settingsAddress,
      vaultAddress: group.vaultAddress,
      dailyLimitRaw: group.dailyLimitRaw.toString(),
      myRemainingTodayRaw: (
        await this.remainingToday(group, me, balance)
      ).toString(),
      members: members.map((m) => ({
        ...person(m.userId),
        isCreator: m.userId === group.createdBy,
        position: m.position,
        signer: m.signer,
      })),
      waiting: waiting.map(({ payment: p, proposal }) => ({
        id: p.id,
        amountRaw: p.amountRaw.toString(),
        recipientLabel: p.recipientLabel,
        destination: p.destination,
        note: p.note,
        proposedBy: person(p.proposedBy),
        createdAt: p.createdAt.toISOString(),
        transactionIndex: p.transactionIndex!.toString(),
        myVote: voteOf(proposal, me.signer),
      })),
      leaving: leaving && {
        member: person(leaving.leaver.userId),
        transactionIndex: leaving.leave.transactionIndex.toString(),
        requestedAt: leaving.leave.requestedAt.toISOString(),
        readyAt: leaving.readyAt?.toISOString() ?? null,
      },
      activity: recent.map((p) => ({
        id: p.id,
        amountRaw: p.amountRaw.toString(),
        recipientLabel: p.recipientLabel,
        by: person(p.proposedBy),
        status: p.status,
        route: p.route,
        createdAt: p.createdAt.toISOString(),
      })),
    };
  }

  async create(userId: string, input: GroupInput) {
    const mine = await this.accounts.findByUserId(userId);
    if (!mine)
      throw new GroupError(
        'GROUP_NEEDS_ACCOUNT',
        'Finish setting up your Account before starting a group.',
      );
    const others = await this.resolveMembers(userId, input.memberNames);
    const members = [
      { userId, signer: mine.primarySigner, name: null as string | null },
      ...others,
    ];

    return this.records.oneAtATime(userId, async () => {
      if ((await this.records.startedCount(userId)) >= MAX_GROUPS_STARTED)
        throw new GroupError(
          'GROUP_LIMIT',
          `You can have up to ${MAX_GROUPS_STARTED} groups you started.`,
        );
      const counts = await this.records.joinedCounts(
        others.map((m) => m.userId),
      );
      const full = others.find(
        (m) => (counts.get(m.userId) ?? 0) >= MAX_GROUPS_JOINED,
      );
      if (full)
        throw new GroupError(
          'GROUP_LIMIT',
          `${full.name} is already in ${MAX_GROUPS_JOINED} groups.`,
          { name: full.name! },
        );

      if (!(await this.canStart(userId)))
        throw new GroupError(
          'GROUP_LIMIT',
          `You can start up to ${GROUPS_STARTED.max} groups every ${GROUPS_STARTED.days} days.`,
        );

      const created = await this.createOnChain(mine.primarySigner);
      const group = await this.records.create(
        {
          name: input.name.trim(),
          kind: input.kind,
          art: input.art,
          settingsSeed: created.settingsSeed,
          settingsAddress: created.settingsAddress,
          vaultAddress: created.vaultAddress,
          createdBy: userId,
          seats: members.length,
          dailyLimitRaw: BigInt(input.dailyLimitRaw),
        },
        members.map((m, position) => ({
          userId: m.userId,
          signer: m.signer,
          position,
        })),
      );
      this.logger.log(
        `group.created group_id=${group.id} user_id=${userId} members=${members.length} signature=${created.signature}`,
      );
      return { id: group.id };
    });
  }

  /**
   * The next provisioning step, worked out from the chain rather than
   * remembered, so an interrupted setup resumes wherever it actually got to.
   */
  async prepareSetup(userId: string, groupId: string) {
    const { group, members } = await this.membership(userId, groupId);
    if (group.createdBy !== userId)
      throw new GroupError(
        'GROUP_NOT_CREATOR',
        'Only the person who started this group can set it up.',
      );
    if (group.status === 'active') return { done: true as const };

    const addresses = deriveAccountAddresses(group.settingsSeed);
    const { mint } = await this.usdc();
    const { steps, policies } = buildProvisionGroup({
      addresses,
      members: members.map((m) => ({
        signer: new PublicKey(m.signer),
        maxPerPeriod: group.dailyLimitRaw,
        period: 'Daily',
      })),
      mint,
      feePayer: new PublicKey(this.spend.feePayer),
      timeLockSeconds: SETTINGS_TIME_LOCK_SECONDS,
    });
    const policyAddresses = [...policies.limits, policies.shared].map((p) =>
      p.toBase58(),
    );
    const state = await this.chain.readSetup(
      addresses.settings.toBase58(),
      policyAddresses,
      group.seats,
    );
    const next = steps.findIndex(
      (step) => !applied(step, policyAddresses, state),
    );
    // Setup builds on whatever it finds, and until the others are added the
    // creator could have written anything into the group: check it all
    // before they join, and again before anyone can put money in.
    if (next < 0) {
      await this.activate(group.id);
      return { done: true as const };
    }
    if (next === steps.length - 1)
      await this.assertUntouched(group, members, mint, false);

    const unsigned = await this.spend.compile({ instructions: [steps[next]] });
    if (next === steps.length - 1)
      await this.assertRoomToJoin(members.filter((m) => m.userId !== userId));
    await this.pin(unsigned, {
      kind: 'setup',
      groupId,
      userId,
      final: next === steps.length - 1,
      lastValidBlockHeight: unsigned.lastValidBlockHeight,
    });
    return {
      done: false as const,
      step: next + 1,
      steps: steps.length,
      transactionBase64: unsigned.unsignedTxBase64,
      lastValidBlockHeight: unsigned.lastValidBlockHeight,
    };
  }

  async preparePayment(userId: string, groupId: string, input: PaymentInput) {
    const { group, me } = await this.activeMembership(userId, groupId);
    const amount = BigInt(input.amountRaw);
    const { destination, recipientLabel } = await this.recipient(input);
    const { mint, tokenProgram } = await this.usdc();
    const balance =
      (await this.balances([group.vaultAddress])).get(group.vaultAddress) ?? 0n;
    if (amount > balance)
      throw new GroupError(
        'GROUP_BALANCE_SHORT',
        "The group doesn't have enough for this payment.",
        { balanceRaw: balance.toString() },
      );

    const addresses = deriveAccountAddresses(group.settingsSeed);
    const policies = deriveGroupPolicies(addresses.settings, group.seats);
    const limitPolicy = policies.limits[me.position];
    const signer = new PublicKey(me.signer);
    const recipient = new PublicKey(destination);
    const request = { mint, amount, destination: recipient };

    const route = await this.route(
      addresses,
      limitPolicy,
      policies.shared,
      signer,
      request,
      tokenProgram,
    );
    let transactionIndex: bigint | null = null;
    let payment: TransactionInstruction[];
    if (route === 'alone') {
      payment = [
        buildSpend({
          addresses,
          request,
          route: { kind: 'spending-limit', policy: limitPolicy },
          signers: [signer],
          decimals: USDC_DECIMALS,
          tokenProgram,
        }),
      ];
    } else {
      transactionIndex =
        (await this.chain.readTransactionIndex(policies.shared.toBase58())) +
        1n;
      payment = buildProposeGroupPayment({
        addresses,
        policy: policies.shared,
        transactionIndex,
        proposer: signer,
        rentPayer: new PublicKey(this.spend.feePayer),
        transfers: groupPaymentTransfers({
          addresses,
          mint,
          tokenProgram,
          decimals: USDC_DECIMALS,
          amount,
          destination: recipient,
        }),
      });
    }

    // A recipient who has never held USDC has no account to receive it, and
    // neither route opens one. Rent falls to the fee payer, as for a Send.
    const open = await this.spend.createDestinationTokenAccount({
      mint: mint.toBase58(),
      destination,
      tokenProgram,
    });
    // The recipient can close that account and keep the rent, so group
    // payments count against the same allowance as a Send. There is no fee
    // to pay past it here, so the payment is refused instead.
    await this.sendLimits.assertAllowed(userId, {
      destination,
      opensAccount: open !== null,
    });
    const unsigned = await this.spend.compile({
      instructions: open ? [open, ...payment] : payment,
    });
    await this.pin(unsigned, {
      kind: route === 'alone' ? 'alone' : 'propose',
      groupId,
      userId,
      amountRaw: amount.toString(),
      destination,
      destinationTokenAccount: associatedTokenAddress(
        recipient,
        mint,
        tokenProgram,
      ).toBase58(),
      recipientLabel,
      note: input.note?.trim() || null,
      transactionIndex: transactionIndex?.toString() ?? null,
      opensAccount: open !== null,
      lastValidBlockHeight: unsigned.lastValidBlockHeight,
    });
    this.logger.log(
      `group.payment_prepared group_id=${groupId} user_id=${userId} route=${route}`,
    );
    return {
      route,
      transactionBase64: unsigned.unsignedTxBase64,
      lastValidBlockHeight: unsigned.lastValidBlockHeight,
      destination,
      recipientLabel,
      transactionIndex: transactionIndex?.toString() ?? null,
    };
  }

  prepareApprove(userId: string, groupId: string, paymentId: string) {
    return this.prepareDecision(userId, groupId, paymentId, 'approve');
  }

  prepareDecline(userId: string, groupId: string, paymentId: string) {
    return this.prepareDecision(userId, groupId, paymentId, 'decline');
  }

  /**
   * Asks to leave. The money stays in the group. Leaving changes who approves,
   * so it is a settings change: another member confirms it and it takes
   * effect after the time lock. A group of two cannot shrink, so leaving it
   * closes it, and only once it is empty.
   */
  async prepareLeave(userId: string, groupId: string) {
    const { group, members, me, leaving } = await this.activeMembership(
      userId,
      groupId,
    );
    if (leaving)
      throw new GroupError(
        'GROUP_LEAVE_PENDING',
        leaving.leaver.userId === userId
          ? "You're already leaving this group."
          : 'Someone is already leaving this group. Try again once they have.',
      );

    if (members.length <= GROUP_THRESHOLD) {
      const balance =
        (await this.balances([group.vaultAddress])).get(group.vaultAddress) ??
        0n;
      if (balance > 0n)
        throw new GroupError(
          'GROUP_LEAVE_NOT_EMPTY',
          'Pay out what is in the group first, then you can close it.',
          { balanceRaw: balance.toString() },
        );
      // What emptied the group may not have been saved as sent yet.
      const waiting = await this.reconcile(
        group,
        members,
        await this.records.waiting(group.id),
        true,
      );
      // Closing changes nothing on chain, so one proposed there can still be
      // approved. It stays waiting, and shows again if the group reopens.
      const proposed = waiting
        .filter((w) => w.payment.transactionIndex !== null)
        .map((w) => w.payment.id);
      const cancelled = await this.records.close(
        group.id,
        new Date(),
        proposed,
      );
      this.logger.log(
        `group.closed group_id=${group.id} user_id=${userId} cancelled=${cancelled.length} waiting=${proposed.length}`,
      );
      return { closed: true as const };
    }

    const settings = await this.chain.readSettings(group.settingsAddress);
    const onChain = new Set(settings.signers.map((s) => s.key.toBase58()));
    if (
      onChain.size !== members.length ||
      members.some((m) => !onChain.has(m.signer))
    )
      throw new GroupError(
        'GROUP_CHANGED',
        "This group was changed outside Prydd, so Prydd can't change it.",
      );
    const transactionIndex = settings.transactionIndex + 1n;
    const asked = await this.records.leavesAskedSince(
      { groupId, userId, transactionIndex },
      new Date(Date.now() - LEAVES_ASKED.hours * HOUR_MS),
    );
    if (
      asked.group >= LEAVES_ASKED.perGroup ||
      asked.user >= LEAVES_ASKED.perUser
    )
      throw leaveLimit();
    const seeds = groupPolicySeeds(group.seats);
    const unsigned = await this.spend.compile({
      instructions: buildLeaveGroup({
        addresses: deriveAccountAddresses(group.settingsSeed),
        members: members.map((m) => new PublicKey(m.signer)),
        leaver: new PublicKey(me.signer),
        leaverSeed: seeds.limits[me.position],
        sharedSeed: seeds.shared,
        mint: (await this.usdc()).mint,
        transactionIndex,
        rentPayer: new PublicKey(this.spend.feePayer),
      }),
    });
    await this.pin(unsigned, {
      kind: 'leave',
      groupId,
      userId,
      transactionIndex: transactionIndex.toString(),
      lastValidBlockHeight: unsigned.lastValidBlockHeight,
    });
    return {
      closed: false as const,
      transactionBase64: unsigned.unsignedTxBase64,
      lastValidBlockHeight: unsigned.lastValidBlockHeight,
      transactionIndex: transactionIndex.toString(),
    };
  }

  private async canStart(userId: string) {
    const since = new Date(Date.now() - GROUPS_STARTED.days * DAY_MS);
    return (
      (await this.records.startedSince(userId, since)) < GROUPS_STARTED.max
    );
  }

  /** Another member agreeing to a leave. Nobody can refuse one. */
  async prepareConfirmLeave(userId: string, groupId: string) {
    const { group, me, leaving } = await this.activeMembership(userId, groupId);
    if (!leaving)
      throw new GroupError(
        'GROUP_LEAVE_NOT_FOUND',
        'No one is leaving this group.',
      );
    if (leaving.leaver.userId === userId)
      throw new GroupError(
        'GROUP_OWN_LEAVE',
        'Someone else in the group confirms this.',
      );
    if (leaving.readyAt)
      throw new GroupError(
        'GROUP_ALREADY_DECIDED',
        'Someone has already confirmed this.',
      );
    const unsigned = await this.spend.compile({
      instructions: [
        buildConfirmLeave({
          addresses: deriveAccountAddresses(group.settingsSeed),
          transactionIndex: leaving.leave.transactionIndex,
          signer: new PublicKey(me.signer),
        }),
      ],
    });
    await this.pin(unsigned, {
      kind: 'confirm-leave',
      groupId,
      userId,
      leaveId: leaving.leave.id,
      lastValidBlockHeight: unsigned.lastValidBlockHeight,
    });
    return {
      transactionBase64: unsigned.unsignedTxBase64,
      lastValidBlockHeight: unsigned.lastValidBlockHeight,
    };
  }

  /**
   * Carries out a confirmed leave once the time lock has run. Any member's
   * phone may do it, the leaver's included, and no one is asked: they all
   * agreed already.
   */
  async prepareFinishLeave(userId: string, groupId: string) {
    const { group, me, leaving } = await this.activeMembership(userId, groupId);
    if (!leaving) return { done: true as const };
    if (!leaving.readyAt)
      throw new GroupError(
        'GROUP_LEAVE_NOT_READY',
        'Someone else in the group has to confirm this first.',
      );
    if (leaving.readyAt.getTime() > Date.now())
      throw new GroupError(
        'GROUP_LEAVE_NOT_READY',
        'This takes effect 24 hours after it was confirmed.',
        { readyAt: leaving.readyAt.toISOString() },
      );
    const seeds = groupPolicySeeds(group.seats);
    const unsigned = await this.spend.compile({
      instructions: buildFinishLeave({
        addresses: deriveAccountAddresses(group.settingsSeed),
        transactionIndex: leaving.leave.transactionIndex,
        signer: new PublicKey(me.signer),
        leaverSeed: seeds.limits[leaving.leaver.position],
        sharedSeed: seeds.shared,
        rentCollector: new PublicKey(this.spend.feePayer),
      }),
    });
    await this.pin(unsigned, {
      kind: 'finish-leave',
      groupId,
      userId,
      leaveId: leaving.leave.id,
      lastValidBlockHeight: unsigned.lastValidBlockHeight,
    });
    return {
      done: false as const,
      transactionBase64: unsigned.unsignedTxBase64,
      lastValidBlockHeight: unsigned.lastValidBlockHeight,
    };
  }

  async submit(
    userId: string,
    groupId: string,
    signedTxBase64: string,
    presenceProof?: string,
  ) {
    const key = preparedKey(messageOf(signedTxBase64));
    const pin = await this.prepared.get<Pin>(key);
    if (!pin || pin.userId !== userId || pin.groupId !== groupId)
      throw notPrepared();
    if (pin.outcome) return pin.outcome;

    let signature = pin.landed;
    if (!signature) {
      let sent = pin.sent;
      if (!sent) {
        if (
          (pin.kind === 'alone' ||
            pin.kind === 'propose' ||
            pin.kind === 'approve') &&
          (await this.records.find(groupId))?.status !== 'active'
        )
          throw new GroupError('GROUP_NOT_FOUND', 'No such group.');
        // The primary signer signs from a session without asking, so anything
        // that moves money also needs the device key, as a Send does.
        if (pin.kind === 'alone' || pin.kind === 'propose') {
          await this.transfers.requirePaymentPresence(
            userId,
            groupId,
            signedTxBase64,
            presenceProof,
          );
          await this.sendLimits.reserve(userId, {
            intentId: key,
            destination: pin.destination,
            // Prepared before this was pinned: counted as the costly kind.
            opensAccount: pin.opensAccount ?? true,
          });
        }
        if (pin.kind === 'approve') {
          await this.transfers.requirePaymentPresence(
            userId,
            pin.paymentId,
            signedTxBase64,
            presenceProof,
          );
          // Approving is what sends it, so it is the approver's send.
          await this.sendLimits.reserve(userId, {
            intentId: key,
            destination: pin.destination,
            opensAccount: pin.opensAccount,
          });
        }

        if (
          pin.kind === 'leave' &&
          !(await this.records.reserveLeave(
            {
              groupId,
              userId,
              transactionIndex: BigInt(pin.transactionIndex),
            },
            new Date(),
            LEAVES_ASKED,
          ))
        )
          throw leaveLimit();

        const signed = await this.chain.sign(signedTxBase64);
        sent = signed.signature;
        // Kept before it goes out: whether it lands may not be known in time,
        // and the same signed transaction sent again only asks after this one
        // rather than paying twice.
        await this.prepared.set<Pin>(
          key,
          { ...pin, sent },
          PREPARED_TX_TTL_SECONDS,
        );
        try {
          await this.chain.broadcast(signed.wire, sent);
        } catch (cause) {
          if (stillConfirming(cause))
            this.followUp(userId, groupId, signedTxBase64, key);
          // Refused outright, so it never went out and may be sent again.
          else await this.prepared.set<Pin>(key, pin, PREPARED_TX_TTL_SECONDS);
          throw cause;
        }
      }
      try {
        await this.chain.waitFor(
          sent,
          signedTxBase64,
          pin.lastValidBlockHeight,
        );
      } catch (cause) {
        if (stillConfirming(cause))
          this.followUp(userId, groupId, signedTxBase64, key);
        throw cause;
      }
      signature = sent;
      this.logger.log(
        `group.submitted group_id=${groupId} user_id=${userId} kind=${pin.kind} signature=${signature}`,
      );
      // The money has moved. If saving it below fails, the same signed
      // transaction sent again lands here and only saves it.
      await this.prepared.set<Pin>(
        key,
        { ...pin, sent, landed: signature },
        PREPARED_TX_TTL_SECONDS,
      );
    }

    const outcome = await this.record(pin, signature);
    // Kept rather than deleted: a reply lost on the way back makes the phone
    // send the same transaction again, and it must hear that it worked.
    await this.prepared.set<Pin>(
      key,
      { ...pin, landed: signature, outcome },
      PREPARED_TX_TTL_SECONDS,
    );
    return outcome;
  }

  private async record(pin: Pin, signature: string): Promise<Submitted> {
    const { groupId, userId } = pin;
    const at = new Date();
    switch (pin.kind) {
      case 'setup':
        if (pin.final) await this.activate(groupId);
        return { signature };
      case 'alone':
      case 'propose': {
        const payment = await this.records.insertPayment({
          groupId,
          proposedBy: userId,
          route: pin.kind === 'alone' ? 'alone' : 'shared',
          transactionIndex:
            pin.transactionIndex === null ? null : BigInt(pin.transactionIndex),
          amountRaw: BigInt(pin.amountRaw),
          destination: pin.destination,
          destinationTokenAccount: pin.destinationTokenAccount,
          recipientLabel: pin.recipientLabel,
          note: pin.note,
          status: pin.kind === 'alone' ? 'sent' : 'waiting',
          signature,
          decidedAt: pin.kind === 'alone' ? at : null,
        });
        return { signature, status: payment.status, paymentId: payment.id };
      }
      case 'approve':
        await this.records.decide(pin.paymentId, {
          status: 'sent',
          decidedBy: userId,
          signature,
          at,
        });
        return { signature, status: 'sent', paymentId: pin.paymentId };
      case 'decline': {
        // In a bigger group one decline is a vote: the others can still
        // approve, so the payment only closes once the chain says so.
        const left = pin.closes
          ? null
          : await this.rejectedAndOpen(groupId, pin.paymentId);
        if (!pin.closes && !left)
          return { signature, status: 'waiting', paymentId: pin.paymentId };
        await this.records.decide(pin.paymentId, {
          status: 'declined',
          decidedBy: userId,
          at,
        });
        if (left) void this.closeSettled(left.policy, left.transactionIndex);
        return { signature, status: 'declined', paymentId: pin.paymentId };
      }
      case 'leave': {
        const leave = await this.records.insertLeave({
          groupId,
          userId,
          transactionIndex: BigInt(pin.transactionIndex),
          requestedAt: at,
        });
        if (!leave)
          this.logger.warn(
            `group.leave_unrecorded group_id=${groupId} user_id=${userId} index=${pin.transactionIndex}`,
          );
        return { signature };
      }
      case 'confirm-leave':
        await this.records.confirmLeave(pin.leaveId, userId, at);
        return { signature };
      case 'finish-leave': {
        const [group, [leave]] = await Promise.all([
          this.records.find(groupId),
          this.records.openLeaves([groupId]),
        ]);
        if (group && leave?.id === pin.leaveId)
          await this.completeLeave(group, leave, at);
        return { signature };
      }
    }
  }

  /**
   * Brings a waiting leave in line with the chain. It took effect once the
   * leaver's key is off the Account, whoever carried it out. It is void once
   * its change is settled any other way, or made stale by another change.
   */
  private async settleLeave(
    group: Group,
    members: GroupMember[],
    leave: GroupLeave,
  ): Promise<{ members: GroupMember[]; leaving: Leaving | null }> {
    const at = new Date();
    const leaver = members.find((m) => m.userId === leave.userId);
    if (!leaver) {
      await this.records.voidLeave(leave.id, at);
      return { members, leaving: null };
    }
    const { settings, proposal } = await this.chain.readSettingsChange(
      group.settingsAddress,
      leave.transactionIndex,
    );
    if (!settings.signers.some((s) => s.key.toBase58() === leaver.signer)) {
      await this.completeLeave(group, leave, at);
      return { members: members.filter((m) => m !== leaver), leaving: null };
    }
    // A node a moment behind may not show a proposal that just landed.
    const gone =
      !proposal &&
      at.getTime() - leave.requestedAt.getTime() > LEAVE_SETTLE_GRACE_MS;
    if (
      gone ||
      proposal?.settled ||
      settings.staleTransactionIndex >= leave.transactionIndex
    ) {
      await this.records.voidLeave(leave.id, at);
      this.logger.log(
        `group.leave_void group_id=${group.id} user_id=${leave.userId} status=${proposal?.status ?? 'closed'}`,
      );
      return { members, leaving: null };
    }
    let readyAt: Date | null = null;
    if (proposal?.status === 'Approved' && proposal.statusTimestamp !== null) {
      readyAt = new Date(
        (Number(proposal.statusTimestamp) + settings.timeLockSeconds) * 1000 +
          CHAIN_CLOCK_MARGIN_MS,
      );
      if (!leave.confirmedAt) {
        const by = members.find(
          (m) => m !== leaver && proposal.approved.includes(m.signer),
        );
        await this.records.confirmLeave(leave.id, by?.userId ?? null, at);
      }
    }
    return { members, leaving: { leave, leaver, readyAt } };
  }

  /**
   * Changing who approves voids every payment waiting on the shared policy.
   * Each is settled from the chain the next time the group is read.
   */
  private async completeLeave(group: Group, leave: GroupLeave, at: Date) {
    await this.records.finishLeave(leave, at);
    this.logger.log(
      `group.member_left group_id=${group.id} user_id=${leave.userId}`,
    );
  }

  /**
   * Opens a finished group for money, once the chain shows it holds exactly
   * what setup made. The last step only adds the members, so anything the
   * creator wrote into the group between preparing it and sending it is
   * caught here, before anyone can put money in.
   */
  private async activate(groupId: string) {
    const group = await this.records.find(groupId);
    if (!group || group.status === 'active') return;
    const [members, { mint }] = await Promise.all([
      this.records.members(groupId),
      this.usdc(),
    ]);
    await this.assertUntouched(group, members, mint, true);
    await this.records.activate(groupId, new Date());
    this.logger.log(`group.active group_id=${groupId}`);
  }

  private async assertUntouched(
    group: Group,
    members: GroupMember[],
    mint: PublicKey,
    membersAdded: boolean,
  ) {
    const problem = await this.chain.checkAccounts(
      {
        settings: new PublicKey(group.settingsAddress),
        signers: members.map((m) => new PublicKey(m.signer)),
        dailyLimit: group.dailyLimitRaw,
        mint,
        timeLockSeconds: SETTINGS_TIME_LOCK_SECONDS,
      },
      membersAdded,
    );
    if (!problem) return;
    this.logger.warn(
      `group.setup_invalid group_id=${group.id} members_added=${membersAdded}: ${problem}`,
    );
    throw new GroupError(
      'GROUP_SETUP_INVALID',
      "This group was changed outside Prydd, so it can't be finished. Start a new group.",
    );
  }

  private async assertRoomToJoin(members: GroupMember[]) {
    const counts = await this.records.joinedCounts(
      members.map((m) => m.userId),
    );
    const full = members.find(
      (m) => (counts.get(m.userId) ?? 0) >= MAX_GROUPS_JOINED,
    );
    if (!full) return;
    const name = (await this.nameRecords.activeNamesFor([full.userId])).get(
      full.userId,
    );
    throw new GroupError(
      'GROUP_LIMIT',
      name
        ? `${name} is already in ${MAX_GROUPS_JOINED} groups.`
        : `Someone in this group is already in ${MAX_GROUPS_JOINED} groups.`,
      name ? { name } : {},
    );
  }

  /**
   * Keeps asking after a sent transaction nobody could confirm, and records it
   * once it lands, so a payment is saved and shown to the other members even
   * when the phone that sent it never asks again.
   */
  private followUp(
    userId: string,
    groupId: string,
    signedTxBase64: string,
    key: string,
  ) {
    if (this.following.has(key)) return;
    this.following.add(key);
    void (async () => {
      try {
        for (let attempt = 0; attempt < FOLLOW_UP_ATTEMPTS; attempt++) {
          await new Promise((resolve) =>
            setTimeout(resolve, FOLLOW_UP_INTERVAL_MS),
          );
          try {
            await this.submit(userId, groupId, signedTxBase64);
            return;
          } catch (cause) {
            if (!stillConfirming(cause)) {
              this.logger.warn(
                `group.follow_up_stopped group_id=${groupId} user_id=${userId}: ${cause instanceof Error ? cause.message : String(cause)}`,
              );
              return;
            }
          }
        }
        this.logger.warn(
          `group.follow_up_gave_up group_id=${groupId} user_id=${userId}`,
        );
      } finally {
        this.following.delete(key);
      }
    })();
  }

  private async prepareDecision(
    userId: string,
    groupId: string,
    paymentId: string,
    kind: 'approve' | 'decline',
  ) {
    const { group, members, me } = await this.activeMembership(userId, groupId);
    const payment = await this.records.findPayment(groupId, paymentId);
    if (!payment)
      throw new GroupError('GROUP_PAYMENT_NOT_FOUND', 'No such payment.');
    if (payment.proposedBy === userId)
      throw new GroupError(
        'GROUP_OWN_PAYMENT',
        'Another member of the group decides on this payment.',
      );
    const [entry] =
      payment.status === 'waiting' && payment.transactionIndex !== null
        ? await this.reconcile(group, members, [payment])
        : [];
    if (!entry)
      throw new GroupError(
        'GROUP_PAYMENT_NOT_WAITING',
        'This payment is no longer waiting for approval.',
      );
    const { payment: waiting, proposal } = entry;
    if (
      proposal?.approved.includes(me.signer) ||
      proposal?.rejected.includes(me.signer)
    )
      throw new GroupError(
        'GROUP_ALREADY_DECIDED',
        'You have already decided on this payment.',
      );

    const addresses = deriveAccountAddresses(group.settingsSeed);
    const { shared } = deriveGroupPolicies(addresses.settings, group.seats);
    const transactionIndex = waiting.transactionIndex!;
    const signer = new PublicKey(me.signer);
    let instructions: TransactionInstruction[];
    let opensAccount = false;
    if (kind === 'approve') {
      const { mint, tokenProgram } = await this.usdc();
      // An empty account can be closed by its owner at any time, so the one
      // opened when this was proposed may be gone by the time it is approved.
      const open = await this.spend.createDestinationTokenAccount({
        mint: mint.toBase58(),
        destination: waiting.destination,
        tokenProgram,
      });
      opensAccount = open !== null;
      await this.sendLimits.assertAllowed(userId, {
        destination: waiting.destination,
        opensAccount,
      });
      instructions = [
        ...(open ? [open] : []),
        ...buildApproveGroupPayment({
          addresses,
          policy: shared,
          transactionIndex,
          approver: signer,
          transfers: groupPaymentTransfers({
            addresses,
            mint,
            tokenProgram,
            decimals: USDC_DECIMALS,
            amount: waiting.amountRaw,
            destination: new PublicKey(waiting.destination),
          }),
        }),
        buildCloseGroupPayment({
          policy: shared,
          transactionIndex,
          rentCollector: new PublicKey(this.spend.feePayer),
        }),
      ];
    } else {
      instructions = [
        buildDeclineGroupPayment({ policy: shared, transactionIndex, signer }),
      ];
      // Squads settles a proposal as rejected once approving is out of reach,
      // and closing it in the same transaction returns its rent.
      if (
        (proposal?.rejected.length ?? 0) + 1 >=
        rejectionsToSettle(members.length)
      )
        instructions.push(
          buildCloseGroupPayment({
            policy: shared,
            transactionIndex,
            rentCollector: new PublicKey(this.spend.feePayer),
          }),
        );
    }

    const unsigned = await this.spend.compile({ instructions });
    await this.pin(unsigned, {
      ...(kind === 'approve'
        ? { kind, destination: waiting.destination, opensAccount }
        : { kind, closes: instructions.length > 1 }),
      groupId,
      userId,
      paymentId,
      lastValidBlockHeight: unsigned.lastValidBlockHeight,
    });
    return {
      transactionBase64: unsigned.unsignedTxBase64,
      lastValidBlockHeight: unsigned.lastValidBlockHeight,
    };
  }

  /**
   * Settles waiting payments the chain has already decided, and returns the
   * ones still waiting. A proposal that is gone was closed after it settled,
   * but nothing left says how, so that payment is left as it was.
   */
  private async awaitingVote(userId: string, group: Group) {
    const members = await this.records.members(group.id);
    const me = members.find((m) => m.userId === userId);
    if (!me) return 0;
    const waiting = await this.reconcile(
      group,
      members,
      await this.records.waiting(group.id),
    );
    return waiting.filter((entry) => needsVote(entry, me)).length;
  }

  private async closedPayments(
    policy: string,
    indexes: bigint[],
    all: boolean,
  ): Promise<Map<bigint, ClosedPayment | null>> {
    if (all) {
      const found = new Map<bigint, ClosedPayment | null>();
      for (let i = 0; i < indexes.length; i += HISTORIES_PER_READ)
        await Promise.all(
          indexes.slice(i, i + HISTORIES_PER_READ).map(async (index) => {
            found.set(index, await this.chain.closedPayment(policy, index));
          }),
        );
      return found;
    }
    const now = Date.now();
    const due = indexes
      .map((index) => ({ index, key: `${policy}:${index}` }))
      .filter(({ key }) => (this.unclear.get(key)?.at ?? 0) <= now)
      .slice(0, HISTORIES_PER_READ);
    return new Map(
      await Promise.all(
        due.map(async ({ index, key }) => {
          const wait = Math.min(
            (this.unclear.get(key)?.wait ?? HISTORY_RETRY_MS / 2) * 2,
            DAY_MS,
          );
          this.unclear.set(key, { wait, at: now + wait });
          const outcome = await this.chain.closedPayment(policy, index);
          if (outcome) this.unclear.delete(key);
          return [index, outcome] as const;
        }),
      ),
    );
  }

  private async reconcile(
    group: Group,
    members: GroupMember[],
    waiting: GroupPayment[],
    everyHistory = false,
  ): Promise<{ payment: GroupPayment; proposal?: ProposalState }[]> {
    const shared = waiting.filter((p) => p.transactionIndex !== null);
    if (!shared.length) return waiting.map((payment) => ({ payment }));
    const { shared: policy } = deriveGroupPolicies(
      new PublicKey(group.settingsAddress),
      group.seats,
    );
    // Only a member leaving changes the shared policy, which voids what was
    // waiting on it. Read first: a payment sent just before that has to show
    // as sent by the time the proposals are read, not as void.
    const stale =
      group.seats > members.length
        ? await this.chain.readStaleIndex(policy.toBase58())
        : -1n;
    const proposals = await this.chain.readProposals(
      policy.toBase58(),
      shared.map((p) => p.transactionIndex!),
    );
    // An approval executes and closes in one transaction, so a payment that
    // went out looks just like one that was voided. Only its history tells.
    const closed = await this.closedPayments(
      policy.toBase58(),
      shared
        .map((p) => p.transactionIndex!)
        .filter((index) => !proposals.has(index)),
      everyHistory,
    );
    const still: { payment: GroupPayment; proposal?: ProposalState }[] = [];
    for (const payment of waiting) {
      const proposal =
        payment.transactionIndex === null
          ? undefined
          : proposals.get(payment.transactionIndex);
      const voided =
        payment.transactionIndex !== null && payment.transactionIndex <= stale;
      const status = proposal
        ? (settledAs(proposal.status) ?? (voided ? 'cancelled' : null))
        : payment.transactionIndex === null
          ? null
          : closedAs(closed.get(payment.transactionIndex) ?? null, voided);
      if (!status) {
        still.push({ payment, proposal });
        continue;
      }
      const proposer = members.find((m) => m.userId === payment.proposedBy);
      const decider = proposal
        ? votersFor(proposal).find((v) => v !== proposer?.signer)
        : undefined;
      await this.records.decide(payment.id, {
        status,
        decidedBy: members.find((m) => m.signer === decider)?.userId ?? null,
        at: new Date(),
      });
      this.logger.log(
        `group.payment_reconciled group_id=${group.id} payment_id=${payment.id} status=${status}`,
      );
      if (proposal)
        void this.closeSettled(policy.toBase58(), payment.transactionIndex!);
    }
    return still;
  }

  /**
   * 'alone' when the member's own limit admits the amount. The stored counter
   * only refills when something spends under the limit, so a period that has
   * rolled over still reads as spent; the program is asked before giving up on
   * it, the same way a Send does.
   */
  private async route(
    addresses: AccountAddresses,
    limitPolicy: PublicKey,
    sharedPolicy: PublicKey,
    signer: PublicKey,
    request: { mint: PublicKey; amount: bigint; destination: PublicKey },
    tokenProgram: PublicKey,
  ): Promise<GroupPaymentRoute> {
    const limit = await this.chain.readLimit(limitPolicy.toBase58());
    if (!limit) return 'shared';
    const resolved = resolveSpendRoute(request, [limit], sharedPolicy);
    if (resolved.kind === 'spending-limit') return 'alone';
    if (resolved.reason !== 'exceeds-remaining') return 'shared';
    return (await this.limitAdmits(
      addresses,
      limitPolicy,
      signer,
      request.amount,
      tokenProgram,
    ))
      ? 'alone'
      : 'shared';
  }

  private async remainingToday(
    group: Group,
    me: GroupMember,
    balance: bigint,
  ): Promise<bigint> {
    if (group.status !== 'active') return 0n;
    const addresses = deriveAccountAddresses(group.settingsSeed);
    const policy = deriveGroupPolicies(addresses.settings, group.seats).limits[
      me.position
    ];
    const limit = await this.chain.readLimit(policy.toBase58());
    if (!limit) return 0n;
    if (limit.remainingInPeriod >= limit.maxPerPeriod)
      return limit.remainingInPeriod;
    const probe = limit.remainingInPeriod + 1n;
    // The probe has to be able to move the money. When the group holds less,
    // the balance is the tighter bound whichever way the period stands.
    if (balance < probe) return limit.remainingInPeriod;
    const { tokenProgram } = await this.usdc();
    return (await this.limitAdmits(
      addresses,
      policy,
      new PublicKey(me.signer),
      probe,
      tokenProgram,
    ))
      ? limit.maxPerPeriod
      : limit.remainingInPeriod;
  }

  /**
   * Whether the member's limit would take `amount` now, asked by simulation.
   * A group limit names no destinations, so who is paid does not change the
   * answer; the fee payer stands in because its token account exists, where a
   * new recipient's does not until the payment opens it.
   */
  private async limitAdmits(
    addresses: AccountAddresses,
    policy: PublicKey,
    signer: PublicKey,
    amount: bigint,
    tokenProgram: PublicKey,
  ): Promise<boolean> {
    const { mint } = await this.usdc();
    return this.spend.wouldSucceed(
      buildSpend({
        addresses,
        request: {
          mint,
          amount,
          destination: new PublicKey(this.spend.feePayer),
        },
        route: { kind: 'spending-limit', policy },
        signers: [signer],
        decimals: USDC_DECIMALS,
        tokenProgram,
      }),
    );
  }

  private async resolveMembers(userId: string, memberNames: string[]) {
    const seen = new Set<string>();
    const members: { userId: string; signer: string; name: string | null }[] =
      [];
    for (const raw of memberNames) {
      const name = normalizeName(raw);
      if (seen.has(name))
        throw new GroupError(
          'GROUP_MEMBER_REPEATED',
          `${name} is on the list twice.`,
          { name },
        );
      seen.add(name);
      const held = await this.nameRecords.liveForName(name);
      const account =
        held?.status === 'active'
          ? await this.accounts.findByUserId(held.userId)
          : null;
      if (!held || !account)
        throw new GroupError(
          'GROUP_MEMBER_UNKNOWN',
          `No one on Prydd goes by ${name}.`,
          { name },
        );
      if (held.userId === userId)
        throw new GroupError(
          'GROUP_MEMBER_REPEATED',
          "You're in the group already. Add the others.",
          { name },
        );
      members.push({
        userId: held.userId,
        signer: account.primarySigner,
        name,
      });
    }
    return members;
  }

  private async createOnChain(creator: string) {
    for (let attempt = 1; attempt <= SEED_RETRIES; attempt++) {
      try {
        return await this.chain.createGroup(creator);
      } catch (cause) {
        if (!(cause instanceof SeedTakenError)) throw cause;
        this.logger.warn(`group.seed_taken attempt=${attempt}/${SEED_RETRIES}`);
      }
    }
    throw new GroupError(
      'GROUP_CHAIN_FAILED',
      "Couldn't start the group. Try again.",
    );
  }

  private async recipient(input: PaymentInput) {
    if (input.recipientName) {
      const name = normalizeName(input.recipientName);
      const found = await this.names.lookup(name);
      if (!found)
        throw new GroupError(
          'GROUP_RECIPIENT_UNKNOWN',
          `No one on Prydd goes by ${name}.`,
          { name },
        );
      return { destination: found.address, recipientLabel: found.name };
    }
    let address: string;
    try {
      address = new PublicKey(input.recipientAddress ?? '').toBase58();
    } catch {
      throw new GroupError(
        'GROUP_RECIPIENT_UNKNOWN',
        "That isn't a Solana address.",
      );
    }
    return { destination: address, recipientLabel: shortAddress(address) };
  }

  /** Whether the proposal behind a payment is rejected, or closed after it. */
  /**
   * Where a decline that did not close the payment left it, when that decline
   * still settled it. A proposal that is already gone says nothing: another
   * member may have approved and closed it, and whoever closed it records the
   * outcome.
   */
  private async rejectedAndOpen(groupId: string, paymentId: string) {
    const group = await this.records.find(groupId);
    const payment = await this.records.findPayment(groupId, paymentId);
    if (!group || payment?.transactionIndex == null) return null;
    const { shared } = deriveGroupPolicies(
      new PublicKey(group.settingsAddress),
      group.seats,
    );
    const policy = shared.toBase58();
    const proposal = (
      await this.chain.readProposals(policy, [payment.transactionIndex])
    ).get(payment.transactionIndex);
    return proposal?.status === 'Rejected'
      ? { policy, transactionIndex: payment.transactionIndex }
      : null;
  }

  /**
   * Votes that settle a payment together, each prepared before the other
   * landed, leave it settled but open, with the rent Prydd paid still in it.
   * Closing a settled payment needs no member, so the fee payer takes it
   * back. Failing that costs rent, not money, so nobody waits on it and the
   * outcome stands either way.
   */
  private async closeSettled(policy: string, transactionIndex: bigint) {
    try {
      await this.chain.closePayment(policy, transactionIndex);
      this.logger.log(
        `group.payment_closed policy=${policy} index=${transactionIndex}`,
      );
    } catch (cause) {
      this.logger.warn(
        `group.close_failed policy=${policy} index=${transactionIndex}: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
  }

  /** A waiting leave is settled first, so a member who has left is out. */
  private async membership(userId: string, groupId: string) {
    const group = await this.records.find(groupId);
    let members =
      group && group.status !== 'closed'
        ? await this.records.members(groupId)
        : [];
    let leaving: Leaving | null = null;
    if (
      group?.status === 'active' &&
      members.some((m) => m.userId === userId)
    ) {
      const [open] = await this.records.openLeaves([groupId]);
      if (open)
        ({ members, leaving } = await this.settleLeave(group, members, open));
    }
    const me = members.find((m) => m.userId === userId);
    if (!group || !me)
      throw new GroupError('GROUP_NOT_FOUND', 'No such group.');
    return { group, members, me, leaving };
  }

  private async activeMembership(userId: string, groupId: string) {
    const found = await this.membership(userId, groupId);
    if (found.group.status !== 'active')
      throw new GroupError('GROUP_NOT_ACTIVE', "This group isn't set up yet.");
    return found;
  }

  private async balances(vaults: string[]) {
    const { mint, tokenProgram } = await this.usdc();
    return this.chain.tokenBalances(vaults, mint, tokenProgram);
  }

  private usdc() {
    this.usdcTerms ??= (async () => {
      const mint = this.config.getOrThrow<string>(
        'EXPO_PUBLIC_USDC_MINT_ADDRESS',
      );
      return {
        mint: new PublicKey(mint),
        tokenProgram: await this.spend.tokenProgramFor(mint),
      };
    })().catch((cause: unknown) => {
      this.usdcTerms = undefined;
      throw cause;
    });
    return this.usdcTerms;
  }

  private async pin(unsigned: Unsigned, pin: Pin) {
    await this.prepared.set(
      preparedKey(unsigned.messageBase64),
      pin,
      PREPARED_TX_TTL_SECONDS,
    );
  }
}

function summary(
  group: Group,
  now: {
    balance: bigint;
    /** Those still in it. */
    memberCount: number;
    waitingCount: number;
    leavingReadyAt: Date | null;
  },
) {
  return {
    id: group.id,
    name: group.name,
    kind: group.kind,
    art: group.art,
    status: group.status,
    memberCount: now.memberCount,
    vaultAddress: group.vaultAddress,
    balanceRaw: now.balance.toString(),
    waitingCount: now.waitingCount,
    leavingReadyAt: now.leavingReadyAt?.toISOString() ?? null,
  };
}

/** Someone else's leave this member can still confirm. */
function toConfirm(leaving: Leaving | null | undefined, userId: string) {
  return !!leaving && leaving.leaver.userId !== userId && !leaving.readyAt;
}

/**
 * A step that creates policies has landed when they all exist; the closing
 * step creates none and has landed once the other members are signers.
 */
function applied(
  step: TransactionInstruction,
  policies: string[],
  state: GroupSetupState,
): boolean {
  const creates = step.keys
    .map((k) => k.pubkey.toBase58())
    .filter((k) => policies.includes(k));
  return creates.length
    ? creates.every((p) => state.policies.has(p))
    : state.membersAdded;
}

/**
 * Together inside the five minutes a prepared transaction is kept, with room
 * for each check to wait out the transaction's last valid block.
 */
const FOLLOW_UP_ATTEMPTS = 6;
const FOLLOW_UP_INTERVAL_MS = 20_000;

/** How long a just-recorded leave may go unseen on chain before it is void. */
const LEAVE_SETTLE_GRACE_MS = 2 * 60_000;
/**
 * The chain's clock can trail the server's, and a change carried out before
 * the program thinks its time lock has run fails.
 */
const CHAIN_CLOCK_MARGIN_MS = 60_000;

function stillConfirming(cause: unknown): boolean {
  return cause instanceof GroupError && cause.code === 'GROUP_STILL_CONFIRMING';
}

function voteOf(proposal: ProposalState | undefined, signer: string) {
  return proposal?.approved.includes(signer)
    ? ('approved' as const)
    : proposal?.rejected.includes(signer)
      ? ('declined' as const)
      : null;
}

/** Someone else's payment this member has not voted on yet. */
function needsVote(
  { payment, proposal }: { payment: GroupPayment; proposal?: ProposalState },
  me: GroupMember,
): boolean {
  return payment.proposedBy !== me.userId && !voteOf(proposal, me.signer);
}

/** Rejections that leave too few members to reach the threshold. */
function rejectionsToSettle(memberCount: number): number {
  return memberCount - GROUP_THRESHOLD + 1;
}

function votersFor(proposal: ProposalState): string[] {
  if (proposal.status === 'Executed') return proposal.approved;
  if (proposal.status === 'Rejected') return proposal.rejected;
  return proposal.cancelled;
}

function leaveLimit() {
  return new GroupError(
    'GROUP_LEAVE_LIMIT',
    'This has been asked for too many times today. Try again tomorrow.',
  );
}

function notPrepared() {
  return new GroupError(
    'GROUP_NOT_PREPARED',
    'That transaction is not one Prydd prepared for you. Start again.',
  );
}

function messageOf(signedTxBase64: string): string {
  try {
    return Buffer.from(
      readTransaction(
        Buffer.from(signedTxBase64, 'base64'),
      ).message.serialize(),
    ).toString('base64');
  } catch {
    throw notPrepared();
  }
}

function preparedKey(messageBase64: string): string {
  return `group:${createHash('sha256').update(messageBase64).digest('hex')}`;
}
