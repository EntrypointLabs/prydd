import type { ImageSource } from "expo-image";

import { currencyFlagUrl } from "@/utils/currencies";

export type AccountMark = { key: string; source: ImageSource | number };

/** The currencies someone can hold a bank account in. */
const ACCOUNT_CURRENCIES = ["NGN"] as const;

export const FIAT_MARKS: readonly AccountMark[] = ACCOUNT_CURRENCIES.map(
  (code) => ({ key: code, source: { uri: currencyFlagUrl(code) ?? undefined } })
);

export const CRYPTO_MARK: AccountMark = {
  key: "crypto",
  source: require("@/assets/icons/sol.png"),
};

/** Every way to be paid that the account details sheet holds. */
export const ACCOUNT_MARKS: readonly AccountMark[] = [
  ...FIAT_MARKS,
  CRYPTO_MARK,
];
