/** The level (0 to 16) a score's loudest track plays at. Nearly every song is saved at this. */
export const FULL_LEVEL = 15;

/**
 * The factor that brings a mix's loudest level up to FULL_LEVEL. The synth cubes levels, so a
 * mix saved at half level plays about 20 dB down. One factor for the whole song keeps its
 * balance. Never turns a song down, and leaves a silent one alone. Plan §29.
 */
export function mixBoost(levels: number[]): number {
  const loudest = Math.max(0, ...levels);
  return loudest > 0 && loudest < FULL_LEVEL ? FULL_LEVEL / loudest : 1;
}

/** A level times the boost, on the 1/8 steps that MIDI volume (0 to 127) can hold. */
export function boosted(level: number, boost: number): number {
  return Math.round(level * boost * 8) / 8;
}
