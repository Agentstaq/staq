export const TEAM_WALLETS = [
  "0xee478415cc7a4576E6E03150223044127Eb4D6B2",
  "0x9eC31e9bBaCC1fD4E9165b93989767c9EfD81c27",
  "0xaeF8A4BAf27e62f107fc86C031DB8c9ABaeA6C14",
].map((wallet) => wallet.toLowerCase());

export const isTeam = (wallet) => TEAM_WALLETS.includes(String(wallet).toLowerCase());
