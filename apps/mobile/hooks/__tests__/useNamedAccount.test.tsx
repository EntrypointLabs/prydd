import React from "react";
import Renderer, { act } from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import {
  useAutoConvert,
  useConvertNamedAccount,
  useNamedAccount,
  useOpenNamedAccount,
} from "@/hooks/useNamedAccount";
import { useUserId } from "@/hooks/useUserId";
import { apiClient } from "@/utils/apiClient";

jest.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ isAuthenticated: true }),
}));
jest.mock("@/hooks/useUserId", () => ({ useUserId: jest.fn() }));
jest.mock("@/utils/apiClient", () => ({
  apiClient: {
    namedAccount: jest.fn(),
    openNamedAccount: jest.fn(),
    setNamedAccountAutoConvert: jest.fn(),
    convertNamedAccount: jest.fn(),
  },
}));

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const api = apiClient as unknown as Record<string, jest.Mock>;
const ownedBy = (accountName: string) => ({ account: { accountName } });

function useSaves() {
  return {
    shown: useNamedAccount().data?.account?.accountName,
    open: useOpenNamedAccount().mutate,
    autoConvert: useAutoConvert(true).choose,
    convert: useConvertNamedAccount().mutate,
  };
}
type Saves = ReturnType<typeof useSaves>;

let screen: Saves;
function Sheet({ onRender }: { onRender: (now: Saves) => void }) {
  onRender(useSaves());
  return null;
}

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
  });

it.each([
  ["opening", "openNamedAccount", () => screen.open(true)],
  [
    "an auto-convert change",
    "setNamedAccountAutoConvert",
    () => screen.autoConvert(false),
  ],
  ["a convert", "convertNamedAccount", () => screen.convert()],
])(
  "keeps %s that finishes after sign-out from the next person",
  async (_, call, save) => {
    const client = new QueryClient({
      defaultOptions: {
        queries: { gcTime: Infinity },
        mutations: { gcTime: Infinity },
      },
    });
    const sheet = () => (
      <QueryClientProvider client={client}>
        <Sheet onRender={(now) => (screen = now)} />
      </QueryClientProvider>
    );
    let finish: (view: unknown) => void = () => {};
    api[call].mockReturnValue(new Promise((resolve) => (finish = resolve)));

    (useUserId as jest.Mock).mockReturnValue("ada");
    api.namedAccount.mockResolvedValue(ownedBy("Ada"));
    let tree!: Renderer.ReactTestRenderer;
    await act(async () => {
      tree = Renderer.create(sheet());
    });
    await settle();
    expect(screen.shown).toBe("Ada");
    act(save);
    await settle();
    expect(api[call]).toHaveBeenCalled();

    client.clear();
    (useUserId as jest.Mock).mockReturnValue("bola");
    api.namedAccount.mockResolvedValue(ownedBy("Bola"));
    await act(async () => tree.update(sheet()));
    await settle();
    expect(screen.shown).toBe("Bola");

    finish(ownedBy("Ada"));
    await settle();
    expect(screen.shown).toBe("Bola");

    await act(async () => tree.unmount());
    client.clear();
  }
);
