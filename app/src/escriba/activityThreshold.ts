// Activity uses the same 16-bit PCM threshold as the Work provider (around
// -45 dBFS). Medical needs no vendor streaming client to measure quiet time.
export const GAP_DEFAULTS = Object.freeze({ speechRms: 185 })
