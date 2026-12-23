import React from "react";
import Renderer, { act } from "react-test-renderer";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";

import { useAutoConvert } from "@/hooks/useNamedAccount";
import { apiClient } from "@/utils/apiClient";

jest.mock("@/contexts/AuthContext", () => ({ useAuth: jest.fn() }));
jest.mock("@/hooks/useUserId", () => ({ useUserId: () => "ada" }));
jest.mock("@/utils/apiClient", () => ({
  apiClient: { setNamedAccountAutoConvert: jest.fn() },
}));

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const KEY = ["fiat", "named-account", "ada"];
const view = (autoConvert: boolean) => ({ account: { autoConvert } });

/** Each save waits here until the test lets it through. */
let saves: { choice: boolean; finish: () => void; fail: () => void }[];
let client: QueryClient;
let screen: ReturnType<typeof useAutoConvert>;
let tree: Renderer.ReactTestRenderer;

function Switch({
  onRender,
}: {
  onRender: (now: ReturnType<typeof useAutoConvert>) => void;
}) {
  const { data } = useQuery({
    queryKey: KEY,
    queryFn: () => view(true),
    staleTime: Infinity,
  });
  onRender(useAutoConvert(data?.account.autoConvert ?? true));
  return null;
}

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
  });

beforeEach(async () => {
  saves = [];
  (apiClient.setNamedAccountAutoConvert as jest.Mock).mockImplementation(
    (choice: boolean) =>
      new Promise((resolve, reject) =>
        saves.push({
          choice,
          finish: () => resolve(view(choice)),
          fail: () => reject(new Error("offline")),
        })
      )
  );
  client = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Infinity },
      mutations: { gcTime: Infinity },
    },
  });
  client.setQueryData(KEY, view(true));
  await act(async () => {
    tree = Renderer.create(
      <QueryClientProvider client={client}>
        <Switch onRender={(now) => (screen = now)} />
      </QueryClientProvider>
    );
  });
});

afterEach(async () => {
  await act(async () => tree.unmount());
  client.clear();
});

describe("changing auto-convert twice in a row", () => {
  beforeEach(async () => {
    act(() => screen.choose(false));
    act(() => screen.choose(true));
    await settle();
  });

  it("sends the second choice only once the first is saved", async () => {
    expect(saves.map((save) => save.choice)).toEqual([false]);
    saves[0].finish();
    await settle();
    expect(saves.map((save) => save.choice)).toEqual([false, true]);
  });

  it("shows the second choice all the way through", async () => {
    expect(screen.on).toBe(true);
    saves[0].finish();
    await settle();
    expect(screen.on).toBe(true);
    saves[1].finish();
    await settle();
    expect(screen.on).toBe(true);
    expect(client.getQueryData(KEY)).toEqual(view(true));
  });

  it("goes back to the first choice when only the second fails to save", async () => {
    saves[0].finish();
    await settle();
    saves[1].fail();
    await settle();
    expect(screen.on).toBe(false);
    expect(screen.error).toBeTruthy();
  });
});

it("ignores a read that began before the save finished", async () => {
  let answer: (value: unknown) => void = () => {};
  act(() => screen.choose(false));
  await settle();
  void client
    .fetchQuery({
      queryKey: KEY,
      queryFn: () => new Promise((resolve) => (answer = resolve)),
    })
    .catch(() => {});
  saves[0].finish();
  await settle();
  answer(view(true));
  await settle();
  expect(screen.on).toBe(false);
});
