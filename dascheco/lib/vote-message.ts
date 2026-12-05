/** Message a voter signs to prove wallet ownership. Shared by the DAO page and the vote API. */
export function voteMessage(pollId: string, optionIndex: number, wallet: string, issuedAt: string) {
  return `Polydash DAO vote\n\nPoll: ${pollId}\nOption: ${optionIndex}\nWallet: ${wallet.toLowerCase()}\nIssued: ${issuedAt}`
}
