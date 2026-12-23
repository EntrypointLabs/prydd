import {
  addMoneyFeeNote,
  dollarsToRaw,
  GroupDetailSchema,
  GroupLeaveFinishPreparedSchema,
  GroupLeavePreparedSchema,
  GroupSummarySchema,
  GroupListSchema,
  groupMoves,
  groupMovesFrom,
  groupsToEmptyUsd,
  groupsUsd,
  leaveKind,
  leaverName,
  leaveTime,
  leavingCard,
  looksLikeAddress,
  normaliseName,
  personLabel,
  rawToDollars,
} from "../groups";

describe("group money", () => {
  it("says what the new recipient fee takes out of money added to a group", () => {
    expect(addMoneyFeeNote(5_000_000n, 0n)).toBeNull();
    expect(addMoneyFeeNote(0n, 100_000n)).toBe("$0.10 new recipient fee.");
    expect(addMoneyFeeNote(5_000_000n, 100_000n)).toBe(
      "$0.10 new recipient fee. The group gets $4.90."
    );
    expect(addMoneyFeeNote(100_000n, 100_000n)).toBe(
      "Add more than the $0.10 new recipient fee."
    );
  });

  it("totals the groups in dollars, and knows nothing before they are read", () => {
    const summary = (balanceRaw: string) => ({
      id: "00000000-0000-4000-8000-00000000b001",
      name: "Lisbon",
      kind: "trip" as const,
      art: "travel" as const,
      status: "active" as const,
      memberCount: 3,
      vaultAddress: "GroupVault1111111111111111111111111111111111",
      balanceRaw,
      waitingCount: 0,
      leavingReadyAt: null,
    });
    expect(groupsUsd(undefined)).toBeNull();
    expect(groupsUsd(GroupListSchema.parse({ groups: [] }))).toBe(0);
    expect(
      groupsUsd(
        GroupListSchema.parse({
          groups: [summary("1240500000"), summary("2880000000")],
        })
      )
    ).toBe(4120.5);
    expect(groupsToEmptyUsd(undefined)).toBeNull();
    expect(
      groupsToEmptyUsd(
        GroupListSchema.parse({
          groups: [
            summary("1240500000"),
            { ...summary("2880000000"), mustEmpty: false },
          ],
        })
      )
    ).toBe(1240.5);
  });

  it("turns money moving in the groups into changes to the total", () => {
    const lisbon = "GroupVault1111111111111111111111111111111111";
    const flat = "GroupVault2222222222222222222222222222222222";
    const me = "MyVault111111111111111111111111111111111111";
    const summary = (id: string, vaultAddress: string) => ({
      id,
      name: "Group",
      kind: "trip",
      art: "travel",
      status: "active",
      memberCount: 3,
      vaultAddress,
      balanceRaw: "0",
      waitingCount: 0,
    });
    const move = (
      direction: "in" | "out",
      counterparty: string,
      at: string
    ) => ({
      groupId: "00000000-0000-4000-8000-00000000b001",
      direction,
      amountRaw: "50000000",
      counterparty,
      at,
    });
    const list = GroupListSchema.parse({
      groups: [
        summary("00000000-0000-4000-8000-00000000b001", lisbon),
        summary("00000000-0000-4000-8000-00000000b002", flat),
      ],
      movements: [
        move("out", "shop", "2026-12-16T12:00:00.000Z"),
        move("in", "tolu", "2026-12-16T11:00:00.000Z"),
        move("out", me, "2026-12-16T10:00:00.000Z"),
        move("in", me, "2026-12-16T09:00:00.000Z"),
        move("out", flat, "2026-12-16T08:00:00.000Z"),
        move("out", "cafe", "2026-12-01T08:00:00.000Z"),
      ],
    });
    expect(groupMoves(list, { self: me })).toEqual([
      { at: Date.parse("2026-12-16T12:00:00.000Z"), delta: -50 },
      { at: Date.parse("2026-12-16T11:00:00.000Z"), delta: 50 },
      { at: Date.parse("2026-12-01T08:00:00.000Z"), delta: -50 },
    ]);
    expect(groupMoves(undefined, { self: me })).toEqual([]);
    expect(GroupListSchema.parse({ groups: [] }).movements).toEqual([]);
  });

  it("takes the backend's word on whether another group fits", () => {
    expect(GroupListSchema.parse({ groups: [] }).canCreate).toBe(true);
    expect(
      GroupListSchema.parse({ groups: [], canCreate: false }).canCreate
    ).toBe(false);
  });

  it("says from when the movements it was given are all there", () => {
    const cut = "2026-12-10T00:00:00.000Z";
    expect(
      groupMovesFrom(
        GroupListSchema.parse({ groups: [], movementsCompleteAfter: cut })
      )
    ).toBe(Date.parse(cut) + 1);
    expect(groupMovesFrom(GroupListSchema.parse({ groups: [] }))).toBe(
      -Infinity
    );
    expect(groupMovesFrom(undefined)).toBe(-Infinity);
  });

  it("turns dollars into raw USDC to the cent, without float drift", () => {
    expect(dollarsToRaw(200)).toBe("200000000");
    expect(dollarsToRaw(0.1 + 0.2)).toBe("300000");
    expect(dollarsToRaw(19.999)).toBe("20000000");
  });

  it("reads raw USDC back as dollars", () => {
    expect(rawToDollars("1240500000")).toBe(1240.5);
    expect(rawToDollars(null)).toBeNull();
  });
});

describe("people in a group", () => {
  it("labels members by name, with the reader as You", () => {
    expect(personLabel({ name: "tolu", isMe: false })).toBe("@tolu");
    expect(personLabel({ name: "tolu", isMe: true })).toBe("You");
    expect(personLabel({ name: null, isMe: false })).toBe("Someone");
  });

  it("takes a typed name with or without the @", () => {
    expect(normaliseName("  @Tolu ")).toBe("tolu");
    expect(looksLikeAddress("tolu")).toBe(false);
    expect(
      looksLikeAddress("So11111111111111111111111111111111111111112")
    ).toBe(true);
  });
});

describe("a group from the server", () => {
  const person = { userId: "u1", name: "tolu", isMe: false };
  const detail = {
    id: "00000000-0000-4000-8000-00000000b001",
    name: "Our home",
    kind: "joint",
    art: "home",
    status: "active",
    memberCount: 2,
    seats: 2,
    balanceRaw: "1000000",
    waitingCount: 1,
    leavingReadyAt: null,
    leaving: null,
    settingsAddress: "S",
    vaultAddress: "V",
    dailyLimitRaw: "200000000",
    myRemainingTodayRaw: "200000000",
    members: [{ ...person, isCreator: true, position: 0, signer: "K" }],
    waiting: [
      {
        id: "p1",
        amountRaw: "450000000",
        recipientLabel: "@ade",
        destination: "D",
        note: null,
        proposedBy: person,
        createdAt: "2026-12-16T08:40:00.000Z",
        transactionIndex: "3",
        myVote: "declined",
      },
    ],
    activity: [],
  };

  it("keeps the reader's own vote on a waiting payment", () => {
    expect(GroupDetailSchema.parse(detail).waiting[0].myVote).toBe("declined");
  });

  it("treats a missing vote, or an art it does not know, as harmless", () => {
    const { myVote: _ignored, ...older } = detail.waiting[0];
    const parsed = GroupDetailSchema.parse({
      ...detail,
      art: "spaceship",
      waiting: [older],
    });
    expect(parsed.waiting[0].myVote).toBeNull();
    expect(parsed.art).toBe("home");
  });
});

describe("leaving a group", () => {
  const now = new Date(2026, 11, 17, 9, 30);
  const at = (day: number, hours: number, minutes: number) =>
    new Date(2026, 11, day, hours, minutes).toISOString();
  type Person = { userId: string; name: string | null; isMe: boolean };
  const tolu: Person = { userId: "u1", name: "tolu", isMe: false };
  const me: Person = { userId: "u0", name: null, isMe: true };
  const asked = (member: Person, readyAt: string | null = null) => ({
    member,
    transactionIndex: "4",
    requestedAt: at(16, 18, 20),
    readyAt,
  });

  it("says when a leave takes effect in the phone's own time", () => {
    expect(leaveTime(at(17, 14, 5), now)).toBe("today at 14:05");
    expect(leaveTime(at(18, 9, 0), now)).toBe("tomorrow at 09:00");
    expect(leaveTime(at(19, 23, 45), now)).toBe("on Dec 19 at 23:45");
    expect(leaveTime(at(17, 9, 0), now)).toBe("in a moment");
  });

  it("counts tomorrow by the calendar, not by 24 hours", () => {
    const late = new Date(2026, 11, 17, 23, 50);
    expect(leaveTime(at(18, 0, 10), late)).toBe("tomorrow at 00:10");
    const newYear = new Date(2026, 11, 31, 20, 0);
    expect(leaveTime(new Date(2027, 0, 1, 20, 0).toISOString(), newYear)).toBe(
      "tomorrow at 20:00"
    );
  });

  it("asks the others to confirm someone else's leave", () => {
    expect(leavingCard(asked(tolu), now)).toEqual({
      title: "@tolu is leaving",
      line: "Confirm, and they're out 24 hours later. The money stays in the group.",
      canConfirm: true,
    });
    expect(leavingCard(asked({ ...tolu, name: null }), now).title).toBe(
      "A member is leaving"
    );
  });

  it("tells the one leaving they are waiting on someone else", () => {
    expect(leavingCard(asked(me), now)).toEqual({
      title: "You're leaving",
      line: "Waiting for someone in the group to confirm.",
      canConfirm: false,
    });
  });

  it("says when a confirmed leave takes effect, to everyone", () => {
    expect(leavingCard(asked(tolu, at(18, 14, 5)), now)).toEqual({
      title: "@tolu leaves tomorrow at 14:05",
      line: "Until then they can still pay from the group.",
      canConfirm: false,
    });
    expect(leavingCard(asked(me, at(18, 14, 5)), now)).toEqual({
      title: "You leave tomorrow at 14:05",
      line: "Until then you can still pay from the group.",
      canConfirm: false,
    });
  });

  it("names a member with no Prydd name plainly", () => {
    expect(leaverName({ name: "kemi" })).toBe("@kemi");
    expect(leaverName({ name: null })).toBe("A member");
  });

  it("closes a group of two only once it is empty", () => {
    expect(leaveKind({ memberCount: 3, balanceRaw: "5000000" })).toBe("leave");
    expect(leaveKind({ memberCount: 2, balanceRaw: "0" })).toBe("close");
    expect(leaveKind({ memberCount: 2, balanceRaw: "1" })).toBe("empty-first");
  });

  it("reads a leave and a cancelled payment from the server", () => {
    const parsed = GroupDetailSchema.parse({
      id: "00000000-0000-4000-8000-00000000b002",
      name: "Lisbon trip",
      kind: "trip",
      art: "travel",
      status: "active",
      memberCount: 3,
      seats: 4,
      balanceRaw: "0",
      waitingCount: 1,
      leavingReadyAt: null,
      leaving: asked(tolu),
      settingsAddress: "S",
      vaultAddress: "V",
      dailyLimitRaw: "100000000",
      myRemainingTodayRaw: "100000000",
      members: [],
      waiting: [],
      activity: [
        {
          id: "a1",
          amountRaw: "1",
          recipientLabel: "@ade",
          by: tolu,
          status: "cancelled",
          route: "shared",
          createdAt: at(16, 8, 0),
        },
      ],
    });
    expect(parsed.seats).toBe(4);
    expect(parsed.leaving?.member.name).toBe("tolu");
    expect(parsed.activity[0].status).toBe("cancelled");
  });

  it("treats a list row with no leave field as nothing to finish", () => {
    const row = GroupSummarySchema.parse({
      id: "00000000-0000-4000-8000-00000000b002",
      name: "Lisbon trip",
      kind: "trip",
      art: "travel",
      status: "active",
      memberCount: 3,
      vaultAddress: "V",
      balanceRaw: "0",
      waitingCount: 0,
    });
    expect(row.leavingReadyAt).toBeNull();
  });

  it("tells a closed group apart from a leave to sign", () => {
    expect(GroupLeavePreparedSchema.parse({ closed: true })).toEqual({
      closed: true,
    });
    const staged = GroupLeavePreparedSchema.parse({
      closed: false,
      transactionBase64: "AA==",
      lastValidBlockHeight: 1,
      transactionIndex: "7",
    });
    expect(staged.closed ? null : staged.transactionIndex).toBe("7");
    expect(GroupLeaveFinishPreparedSchema.parse({ done: true })).toEqual({
      done: true,
    });
  });
});
