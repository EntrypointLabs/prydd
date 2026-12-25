import {
  lockAmountLabel,
  requiredWait,
  TimeLockStateSchema,
  lockLengthLabel,
  waitLabel,
} from "../timeLock";

const lock = { delaySeconds: 300, leftUsd: 200 };

describe("requiredWait", () => {
  it("lets everything go without a time lock", () => {
    expect(requiredWait(null, 50_000)).toBeNull();
    expect(requiredWait(null, null)).toBeNull();
  });

  it("waits from exactly what is left, as the backend does", () => {
    expect(requiredWait(lock, 199.99)).toBeNull();
    expect(requiredWait(lock, 200)).toBe(300);
  });

  it("waits when nothing is left or nothing can be priced", () => {
    expect(requiredWait({ ...lock, leftUsd: 0 }, 0.01)).toBe(300);
    expect(requiredWait(lock, null)).toBe(300);
  });
});

it("names waits and amounts", () => {
  expect(waitLabel(300)).toBe("5 minutes");
  expect(waitLabel(3_600)).toBe("1 hour");
  expect(lockLengthLabel(300)).toBe("5-minute");
  expect(lockLengthLabel(3_600)).toBe("1-hour");
  expect(lockAmountLabel(0)).toBe("Every payment");
  expect(lockAmountLabel(1_000)).toBe("$1,000 or more");
});

it("reads a lock that is being turned off", () => {
  const state = {
    lock: { fromUsd: 500, delaySeconds: 3_600 },
    pending: { lock: null, at: "2026-12-23T09:00:00.000Z" },
  };
  expect(TimeLockStateSchema.parse(state)).toEqual(state);
});
