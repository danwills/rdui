/**
 * Presets from Dan's Ready collection (public/vti) shown in a Rules menu family as well, by name: History+Wave had
 * only two rules and three scenes, while the collection holds hundreds of Dan's History+Wave files (Dan: get the best
 * of them in there). Each is the collection preset itself (`vti:<family>:<md5>`), run by its own .vti formula.
 */
/** `size`: the grid it opens at, when the file's own is too small for it (only for presets without a stored start, which
 * then just starts from its noise on the bigger grid) */
export interface FamilyPick { id: string; label: string; group: string; sub?: string; note: string; size?: number }

export const FAMILY_PICKS: FamilyPick[] = [
  { id: 'vti:f001:ce0b10c2eaa53912ce1758bc71fd4986', label: 'Fuse worms (gliders with wiggly trails)', group: 'History + Wave', sub: 'Worms',
    note: 'Dan\'s grayscott-historyWave_fuseWorms (Ready, Experiments): gliding dots drawing long wiggly wakes behind them, in the history and wave they leave.', size: 512 }, // (Dan: better at 512² than its file's 256²)
  { id: 'vti:f001:3a9f2f3c9744f7f11449f141be7c8843', label: 'Oscillating worms', group: 'History + Wave', sub: 'Worms', note: 'Dan\'s grayscott-historyWave_oscWorms: dots grow into worms that fill the field, their ends pulsing as they grow.' },
  { id: 'vti:f001:86e6c2755203b78f09f2eb936a2ca590', label: 'Dot-worm generator', group: 'History + Wave', sub: 'Worms', note: 'Dan\'s grayscott-historyWave_fuseWorms_justglidersNetwork_oscDotWormGen: a glider network where dots seed worms and the worms throw off dots.' },
  { id: 'vti:f001:e12cb53e8b80c076263fbb5248080ec2', label: 'Wiggle trains', group: 'History + Wave', sub: 'Worms', note: 'Dan\'s grayscott-historyWave_fuseWorms_justglidersNetwork_wormsWon_fight_wiggletrains_cornerDwellers: the worms win the fight, and trains of wiggles run along them.' },
  { id: 'vti:f001:7e9555f87831e87ae0632afd7024818d', label: 'Jiggly worm net', group: 'History + Wave', sub: 'Worms', note: 'Dan\'s grayscott-historyWave_fuseWorms_justglidersNetwork_jigglyWormNet: worms and dots in a jiggling net.' },
  { id: 'vti:f001:ffcd7f73d674f53f8855dd7454464060', label: 'Sparse moving solitons', group: 'History + Wave', sub: 'Gliders and solitons', note: 'Dan\'s grayscott-historyWave_sparseMovingSolitons-fuseWormsInitialState_fuse_256_again_builtback: a few gliders with comet wakes behind them.' },
  { id: 'vti:f000:b5304ebe4bccff964baf6f29b98f4ba6', label: 'Glider chaos', group: 'History + Wave', sub: 'Gliders and solitons', note: 'Dan\'s grayscott-historyWave_fuseWormsDev_gliderChaos_128: a swarm of gliders with wakes, splitting and colliding, on a small grid.' },
  { id: 'vti:f000:a4869a4b816696ec2de86fb0e4b617c0', label: 'Dr Seuss puffy gliders', group: 'History + Wave', sub: 'Gliders and solitons', note: 'Dan\'s grayscott-historyWave_dotdotdot_puffyGliders_activation_temporalWeb_microGrowth_kaSpirahlz_drSeuss2_smoky: a busy start that thins to a few smoky gliders trailing tails.' },
  { id: 'vti:f005:2aa59808aa0a893af38a5b149289f748', label: 'uSkate rings', group: 'History + Wave', sub: 'Gliders and solitons', note: 'Dan\'s grayscott-historyWaveDC-abPowers_uSkateish3: dots grow into rings that bump, merge and pop.' },
  { id: 'vti:f005:2b9beb9cd4711f8738143e138abb3113', label: 'uSkate baggy', group: 'History + Wave', sub: 'Bagworms', note: 'Dan\'s grayscott-historyWaveDC-abPowers_uSkateish3_baggy_init: dots grow into cells with wobbling walls.' },
  { id: 'vti:f005:a7118f52bbda73eceecc3477041b30bb', label: 'Bagworm glyphs', group: 'History + Wave', sub: 'Bagworms', note: 'Dan\'s grayscott-historyWaveDC-abPowers_uSkateish3_bagworms_heating_dualPhase_adjForB_tinyTweaks_heiro2_blah_256px: short bagworms spread into a hieroglyph maze.' },
  { id: 'vti:f005:fafa5c7138316c6e560a0c7be8b25db3', label: 'Bagworm spiral', group: 'History + Wave', sub: 'Bagworms', note: 'Dan\'s grayscott-historyWaveDC-abPowers_uSkateish3_bagworms_heating_dualPhase_adjForB_tinyTweaks_heiro_256px: two rings unwind into a big spiral of worms.' },
  { id: 'vti:f005:5b77cb40c25135800b7114db6768edb0', label: 'Bagworms, dual phase', group: 'History + Wave', sub: 'Bagworms', note: 'Dan\'s grayscott-historyWaveDC-abPowers_uSkateish3_bagworms_heating_dualPhase_adjForB_256px: rings break into stripes with glowing patches.' },
  { id: 'vti:f000:3b111dc4cff71c586c31b58482a8c60a', label: 'Walking ridges', group: 'History + Wave', sub: 'Meshes and bubbles', note: 'Dan\'s grayscott-historyWave_dotdotdot_activeMesh_waveTune_3b_bb_refilling_walkingRidges_bbbbb_2ride2_bonesd_un2b: spots bloom into a field of ridges that walk and rearrange.' },
  { id: 'vti:f000:35af43a1f4f9199a3117c49d1174dc5d', label: 'Active mesh', group: 'History + Wave', sub: 'Meshes and bubbles', note: 'Dan\'s grayscott-historyWave_dotdotdot_activeMesh_waveTune: a mesh that breeds swirling blobs.' },
  { id: 'vti:f000:cab7bd897122c597923744efac0c5f6f', label: 'Bubble dynasties', group: 'History + Wave', sub: 'Meshes and bubbles', note: 'Dan\'s grayscott-historyWave_ddd_bubbleDynasties_init: spots grow into nested bubbles and swirls.' },
];
