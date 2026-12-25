import {
  addMoneyFeeNote,
  dollarsToRaw,
  GroupDetailSchema,
  GroupListSchema,
  groupMoves,
  groupMovesFrom,
  groupsToEmptyUsd,
  groupsUsd,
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
    balanceRaw: "1000000",
    waitingCount: 1,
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
