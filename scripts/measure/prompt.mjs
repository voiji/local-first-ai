/**
 * The prompt of the peak-memory measurement (`scripts/measure/peak.ts`), in a module of
 * its own so that `scripts/measure/analyze.ts` can compute the router's token estimate
 * from the same text.
 */
/** Twenty distinct sentences with no digits, cycled. Qwen splits digits one by one, so digits would make the count uneven. */
export const FILLER = Object.freeze([
  'The river town keeps a careful record of every bridge, ferry and boat that crosses the water.',
  'In spring the market opens early, and the bakers sell warm bread before the sun is high.',
  'A narrow road climbs from the harbor to the old library on the hill above the square.',
  'The library holds maps of the coast drawn by sailors who came back from long voyages.',
  'Children learn to swim in the shallow bay where the sand is soft and the waves are small.',
  'Every autumn the farmers bring apples, pears and plums to the fair beside the town hall.',
  'The lighthouse keeper writes a short note about the weather each evening in a thick book.',
  'Fishermen mend their nets on the pier and talk about the tides and the price of salt.',
  'A choir sings in the stone church on winter nights, and the sound carries over the roofs.',
  'The school teaches history through the letters that families kept in wooden chests.',
  'Merchants once traded wool and timber here, and their warehouses still line the quay.',
  'A small museum shows tools that the shipbuilders used before engines replaced the sails.',
  'Gardens behind the houses grow herbs, beans and flowers in long neat rows.',
  'The town council meets in a hall whose walls carry paintings of storms and rescues.',
  'Travelers rest at an inn where the cook serves fish soup with thick slices of bread.',
  'On clear days one can see the islands from the cliff path that runs along the coast.',
  'The clock in the square was repaired by a watchmaker who learned the craft from his aunt.',
  'Musicians gather in the tavern on weekends and play old songs about the sea.',
  'A canal joins the river to the bay, and barges carry grain along it in the summer.',
  'When fog rolls in, the ferry waits at the dock until the captain can see the far shore.',
]);

/** @param {number} sentences */
export function promptOf(sentences) {
  /** @type {string[]} */
  const body = [];
  for (let i = 0; i < sentences; i++) body.push(FILLER[i % FILLER.length] ?? '');
  return `Read the notes below. Then answer in one short sentence: what place do the notes describe?\n\n${body.join(' ')}`;
}
