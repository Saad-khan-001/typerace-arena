'use strict';
// Built-in passage pool. Server picks the passage — clients never choose
// ranked text, which is part of the anti-cheat design.
const PASSAGES = {
  easy: [
    'the quick brown fox jumps over the lazy dog near the river bank',
    'a small cat sat on the warm mat and watched the birds fly by',
    'we went to the park to play ball and eat lunch under a big tree',
    'the sun came up and the town woke to a bright and happy day',
    'she likes to read good books and drink hot tea in the morning',
    'my dog runs fast when he sees a ball roll down the long hill',
    'the red car drove past the farm and stopped near the old gate',
    'kids love to swim in the pool on a hot summer day with friends',
    'he put the keys on the desk and went out to buy some fresh bread',
    'birds sing sweet songs in the trees when the sun starts to rise',
    'the boat sailed on the calm sea under a clear blue sky all day',
    'we can learn new things each day if we try hard and stay calm',
  ],
  medium: [
    'Practice makes progress, and every small step forward brings you closer to the goal you set for yourself.',
    'The old lighthouse stood at the edge of the harbor, guiding ships safely home through the darkest nights.',
    'When the train finally arrived at the station, Maria grabbed her bag and hurried toward the open doors.',
    'Good habits are built slowly, one honest day at a time, until they become part of who you are.',
    'The farmer planted rows of wheat in spring and watched them turn gold under the summer sun.',
    'Technology changes quickly, but curiosity and patience will always help you learn whatever comes next.',
    'A library is a quiet place where a thousand voices wait patiently on the shelves for a reader.',
    'Before the race began, the runners stretched their legs and checked their shoes one last time.',
    'The city lights reflected on the wet streets as people hurried home with umbrellas held high.',
    'Honest work and a kind heart will carry you further than luck ever could on its own.',
    'She typed the letter carefully, read it twice, and sealed the envelope with a hopeful smile.',
    'Mountains look calm from far away, yet every climber knows how strong the wind can be up there.',
  ],
  hard: [
    'The committee announced that approximately 47% of participants had exceeded expectations, while the remainder required additional support.',
    'Dr. Alvarez noted that the experiment, conducted between March 3rd and April 18th, produced results consistent with earlier findings.',
    'In 1969, Apollo 11 carried Armstrong, Aldrin, and Collins 384,400 kilometers to the Moon and back in just over eight days.',
    'The quarterly report showed revenue of $2.4 million, up 12.5% year-over-year, despite supply-chain disruptions in Q3.',
    '"We must be willing to let go of the life we planned," she wrote, "so as to have the life that is waiting for us."',
    'Photosynthesis converts sunlight, water, and carbon dioxide into glucose and oxygen; the equation is 6CO2 + 6H2O -> C6H12O6 + 6O2.',
    'The defendant\'s attorney argued that the evidence, gathered on 14/02/2024, had been obtained without a valid warrant.',
    'She scored 98.6 on the final examination, placing her 3rd among 1,204 candidates from 37 different schools.',
    'WebSocket connections begin with an HTTP upgrade request; afterwards, both sides can send messages at any time.',
    'The recipe calls for 250g of flour, 2 eggs, 100ml of milk, and a pinch of salt; bake at 180 degrees for 25 minutes.',
    'Mr. O\'Brien\'s flight (BA-249) departed Heathrow at 07:45 and landed in Toronto at 10:20 local time, 35 minutes early.',
    'Encryption protects data in transit, but authentication verifies identity; a secure system requires both, correctly implemented.',
  ],
};

const BOT_NAMES = [
  'SpeedySam', 'TurboTina', 'KeyboardKing', 'NitroNina', 'RapidRaj',
  'SwiftSana', 'ZoomZara', 'FlashFarhan', 'QuickQuinn', 'BlazeBilal',
  'RocketRida', 'DashDaniyal',
];

function pickPassage(difficulty) {
  const pool = PASSAGES[difficulty] || PASSAGES.medium;
  return pool[Math.floor(Math.random() * pool.length)];
}

module.exports = { PASSAGES, BOT_NAMES, pickPassage };
