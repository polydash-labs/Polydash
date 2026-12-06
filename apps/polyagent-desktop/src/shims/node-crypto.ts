/** Browser stand-in for the one Node import in polypad-agent's x402 helper. */
export function randomBytes(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  crypto.getRandomValues(bytes);
  return bytes;
}
