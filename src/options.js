// Every choice a post can have. The API validates against these and the
// web page builds its forms and filters from them (GET /api/options).
// Edit freely: add a location or an activity here and it shows up everywhere.

export const ACTIVITIES = [
  { id: 'shenanigans', label: 'Shenanigans / anything goes' },
  { id: 'bounty', label: 'Bounty hunting' },
  { id: 'merc', label: 'Mercenary / combat missions' },
  { id: 'bunker', label: 'Bunker / ground missions' },
  { id: 'contested', label: 'Contested zones' },
  { id: 'hangar', label: 'Executive hangar run' },
  { id: 'event', label: 'Dynamic / live event' },
  { id: 'cargo', label: 'Cargo hauling' },
  { id: 'trade', label: 'Trading' },
  { id: 'mining_ship', label: 'Mining (ship)' },
  { id: 'mining_ground', label: 'Mining (ROC / hand)' },
  { id: 'salvage', label: 'Salvage' },
  { id: 'medical', label: 'Medical / rescue' },
  { id: 'escort', label: 'Escort / security' },
  { id: 'exploration', label: 'Exploration / sightseeing' },
  { id: 'racing', label: 'Racing' },
  { id: 'piracy', label: 'Piracy' },
  { id: 'pvp', label: 'PvP / dogfighting' },
  { id: 'new_player', label: 'Helping new players' },
  { id: 'other', label: 'Other' },
];

// Systems and well-known meet-up spots. "Other" lets people type their own.
export const SYSTEMS = [
  {
    id: 'stanton', label: 'Stanton',
    locations: ['Area18', 'Lorville', 'New Babbage', 'Orison', 'GrimHEX', 'Port Tressler',
      'Everus Harbor', 'Baijini Point', 'Seraphim Station', 'A Rest Stop / Lagrange station'],
  },
  {
    id: 'pyro', label: 'Pyro',
    locations: ['Ruin Station', 'Checkmate', 'Orbituary', 'Starlight Service Station',
      'Patch City', 'Endgame', 'Gaslight', 'Rod\'s Fuel \'N Supplies'],
  },
  { id: 'nyx', label: 'Nyx', locations: ['Levski'] },
  { id: 'any', label: 'Anywhere / flexible', locations: [] },
];

export const FOCUS = [
  { id: 'ship', label: 'Ship side' },
  { id: 'ground', label: 'Ground / FPS' },
  { id: 'both', label: 'Both, be ready for anything' },
];

export const STYLES = [
  { id: 'casual', label: 'Casual' },
  { id: 'roleplay', label: 'Roleplay' },
  { id: 'serious', label: 'Focused / efficient' },
  { id: 'chill', label: 'Chill / social' },
];

export const ROLES = [
  { id: 'pilot', label: 'Pilot' },
  { id: 'copilot', label: 'Co-pilot' },
  { id: 'gunner', label: 'Turret gunner' },
  { id: 'engineer', label: 'Engineer' },
  { id: 'medic', label: 'Medic' },
  { id: 'ground', label: 'Ground team' },
  { id: 'escort', label: 'Escort fighter' },
  { id: 'cargo', label: 'Cargo / loader' },
  { id: 'miner', label: 'Mining operator' },
  { id: 'salvager', label: 'Salvage operator' },
  { id: 'scout', label: 'Scout' },
  { id: 'any', label: 'Anything needed' },
];

export const REGIONS = [
  { id: 'na', label: 'North America' },
  { id: 'eu', label: 'Europe' },
  { id: 'apac', label: 'Asia / Pacific' },
  { id: 'sa', label: 'South America' },
  { id: 'any', label: 'Any region' },
];

export const VOICE = [
  { id: 'required', label: 'Voice required' },
  { id: 'preferred', label: 'Voice preferred' },
  { id: 'text', label: 'Text is fine' },
];

export const EXPERIENCE = [
  { id: 'any', label: 'Everyone welcome' },
  { id: 'new_friendly', label: 'New players welcome' },
  { id: 'experienced', label: 'Experienced players' },
];

export const LEGALITY = [
  { id: 'lawful', label: 'Lawful' },
  { id: 'outlaw', label: 'Outlaw' },
  { id: 'any', label: 'Either' },
];

export const RISK = [
  { id: 'pve', label: 'PvE only' },
  { id: 'pvp_ok', label: 'PvP possible' },
  { id: 'pvp', label: 'Looking for PvP' },
];

export const PAYOUT = [
  { id: 'equal', label: 'Equal split' },
  { id: 'host', label: 'Host keeps it (just for fun)' },
  { id: 'negotiable', label: 'Talk it over' },
  { id: 'none', label: 'No payout involved' },
];

export const LANGUAGES = ['English', 'Deutsch', 'Français', 'Español', 'Português', 'Italiano',
  'Polski', 'Русский', 'Nederlands', '中文', '日本語', '한국어', 'Other'];

export const ALL = {
  activities: ACTIVITIES, systems: SYSTEMS, focus: FOCUS, styles: STYLES, roles: ROLES,
  regions: REGIONS, voice: VOICE, experience: EXPERIENCE, legality: LEGALITY, risk: RISK,
  payout: PAYOUT, languages: LANGUAGES,
};

export const ids = (list) => list.map((o) => (typeof o === 'string' ? o : o.id));
