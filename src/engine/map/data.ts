import type { Owner } from '../powers';

/**
 * Original world map for mid-1942. Territory boundaries, incomes and
 * adjacencies are this game's own design based on real geography.
 *
 * Land adjacency lists only name land neighbours; each sea zone lists the
 * sea zones next to it and the coastal territories it touches. The graph
 * builder makes every edge two-way.
 */

export interface LandDef {
  id: string;
  name: string;
  owner: Owner;
  income: number;
  lon: number;
  lat: number;
  land: string[];
  capital?: boolean;
  /** Victory city name, if any. */
  city?: string;
  factory?: boolean;
  island?: boolean;
}

export interface SeaDef {
  id: string;
  name: string;
  lon: number;
  lat: number;
  sea: string[];
  coast: string[];
}

export interface CanalDef {
  name: string;
  /** The two sea zones it joins. */
  seas: [string, string];
  /** Territory a power's team must control to use it. */
  controlledBy: string;
}

const L = (
  id: string,
  name: string,
  owner: Owner,
  income: number,
  lon: number,
  lat: number,
  land: string,
  extra: Partial<Pick<LandDef, 'capital' | 'city' | 'factory' | 'island'>> = {},
): LandDef => ({ id, name, owner, income, lon, lat, land: land.split(' ').filter(Boolean), ...extra });

const S = (id: string, name: string, lon: number, lat: number, sea: string, coast: string): SeaDef => ({
  id,
  name,
  lon,
  lat,
  sea: sea.split(' ').filter(Boolean),
  coast: coast.split(' ').filter(Boolean),
});

export const LANDS: LandDef[] = [
  // ---- Germany & Axis Europe ----
  L('north_germany', 'Northern Germany', 'germany', 10, 11, 53, 'low_countries south_germany poland france', { capital: true, city: 'Berlin', factory: true }),
  L('south_germany', 'Southern Germany', 'germany', 4, 12, 48.5, 'north_germany france switzerland italy balkans poland', { factory: true }),
  L('france', 'France', 'germany', 6, 2.5, 46.5, 'low_countries north_germany south_germany switzerland italy spain', { city: 'Paris' }),
  L('low_countries', 'Low Countries', 'germany', 2, 5, 51.5, 'france north_germany'),
  L('italy', 'Italy', 'germany', 4, 12.5, 42.5, 'france switzerland south_germany balkans', { city: 'Rome', factory: true }),
  L('balkans', 'Balkans', 'germany', 3, 20, 44, 'south_germany italy greece romania turkey'),
  L('greece', 'Greece', 'germany', 1, 22, 39.5, 'balkans turkey'),
  L('romania', 'Romania', 'germany', 3, 25, 45.8, 'balkans poland ukraine'),
  L('poland', 'Poland', 'germany', 3, 20, 52, 'north_germany south_germany baltic_states belorussia ukraine romania', { city: 'Warsaw' }),
  L('baltic_states', 'Baltic States', 'germany', 2, 24, 56.5, 'poland belorussia leningrad'),
  L('belorussia', 'Belorussia', 'germany', 2, 28, 53.5, 'poland baltic_states leningrad smolensk ukraine'),
  L('ukraine', 'Ukraine', 'germany', 3, 32, 49, 'romania poland belorussia smolensk voronezh rostov', { city: 'Kiev' }),
  L('norway', 'Norway', 'germany', 2, 10, 62, 'sweden finland'),
  L('finland', 'Finland', 'germany', 1, 27, 64, 'norway sweden leningrad archangel'),
  L('libya', 'Libya', 'germany', 1, 18, 29, 'egypt french_north_africa'),
  L('french_north_africa', 'French North Africa', 'germany', 1, 3, 31, 'libya west_africa'),

  // ---- Soviet Union ----
  L('moscow', 'Moscow', 'ussr', 8, 37.6, 55.7, 'leningrad smolensk voronezh volga archangel', { capital: true, city: 'Moscow', factory: true }),
  L('leningrad', 'Leningrad', 'ussr', 2, 31, 59.5, 'finland baltic_states belorussia smolensk moscow archangel', { city: 'Leningrad' }),
  L('smolensk', 'Smolensk', 'ussr', 1, 33, 54.5, 'belorussia leningrad moscow ukraine voronezh'),
  L('voronezh', 'Voronezh', 'ussr', 1, 39, 51.5, 'smolensk ukraine moscow rostov stalingrad volga'),
  L('rostov', 'Don Basin', 'ussr', 2, 39.5, 47.5, 'ukraine voronezh stalingrad caucasus'),
  L('stalingrad', 'Stalingrad', 'ussr', 3, 44.5, 49, 'voronezh rostov caucasus volga kazakhstan', { city: 'Stalingrad' }),
  L('caucasus', 'Caucasus', 'ussr', 3, 45, 43, 'rostov stalingrad kazakhstan persia turkey'),
  L('volga', 'Volga Region', 'ussr', 2, 49, 55, 'moscow archangel voronezh stalingrad urals kazakhstan'),
  L('archangel', 'Archangel', 'ussr', 2, 41, 64.5, 'finland leningrad moscow volga urals'),
  L('urals', 'Ural Mountains', 'ussr', 3, 60, 57, 'archangel volga kazakhstan west_siberia', { factory: true }),
  L('kazakhstan', 'Kazakhstan', 'ussr', 2, 67, 47, 'volga stalingrad caucasus urals west_siberia persia afghanistan sinkiang'),
  L('west_siberia', 'Western Siberia', 'ussr', 1, 80, 58, 'urals kazakhstan central_siberia sinkiang mongolia'),
  L('central_siberia', 'Central Siberia', 'ussr', 1, 98, 62, 'west_siberia yakutia buryatia mongolia'),
  L('yakutia', 'Yakutia', 'ussr', 1, 125, 64, 'central_siberia buryatia soviet_far_east kamchatka'),
  L('buryatia', 'Buryatia', 'ussr', 1, 110, 53, 'central_siberia yakutia soviet_far_east mongolia manchuria'),
  L('soviet_far_east', 'Soviet Far East', 'ussr', 2, 135, 48, 'buryatia yakutia manchuria korea kamchatka', { city: 'Vladivostok' }),
  L('kamchatka', 'Kamchatka', 'ussr', 1, 159, 57, 'yakutia soviet_far_east'),

  // ---- Japan & occupied Asia/Pacific ----
  L('japan', 'Japan', 'japan', 8, 138, 36, '', { capital: true, city: 'Tokyo', factory: true, island: true }),
  L('manchuria', 'Manchuria', 'japan', 3, 125, 45, 'buryatia soviet_far_east mongolia korea north_china', { factory: true }),
  L('korea', 'Korea', 'japan', 2, 127.5, 37.5, 'manchuria soviet_far_east'),
  L('north_china', 'Northern China', 'japan', 2, 115, 38, 'manchuria mongolia east_china west_china'),
  L('east_china', 'Eastern China', 'japan', 2, 118, 31, 'north_china west_china south_china', { city: 'Shanghai' }),
  L('south_china', 'Southern China', 'japan', 2, 112, 24, 'east_china west_china yunnan indochina'),
  L('formosa', 'Formosa', 'japan', 1, 121, 23.7, '', { island: true }),
  L('okinawa', 'Ryukyu Islands', 'japan', 0, 127.8, 26.4, '', { island: true }),
  L('indochina', 'Indochina & Siam', 'japan', 2, 104, 15, 'south_china yunnan burma malaya'),
  L('malaya', 'Malaya', 'japan', 2, 102, 4, 'indochina', { city: 'Singapore' }),
  L('east_indies', 'East Indies', 'japan', 4, 110, -6, '', { island: true }),
  L('borneo', 'Borneo', 'japan', 2, 114, 1, '', { island: true }),
  L('philippines', 'Philippines', 'japan', 2, 122, 12, '', { city: 'Manila', island: true }),
  L('new_guinea', 'New Guinea', 'japan', 1, 143, -5.5, '', { island: true }),
  L('solomons', 'Solomon Islands', 'japan', 0, 159, -8.5, '', { island: true }),
  L('caroline_islands', 'Caroline Islands', 'japan', 0, 151.8, 7.4, '', { island: true }),
  L('marshall_islands', 'Marshall Islands', 'japan', 0, 168, 9, '', { island: true }),
  L('marianas', 'Mariana Islands', 'japan', 0, 145.7, 15.2, '', { island: true }),
  L('wake', 'Wake Island', 'japan', 0, 166.6, 19.3, '', { island: true }),

  // ---- United Kingdom & Commonwealth ----
  L('united_kingdom', 'United Kingdom', 'uk', 8, -2, 53.5, '', { capital: true, city: 'London', factory: true, island: true }),
  L('gibraltar', 'Gibraltar', 'uk', 0, -5.35, 36.1, 'spain'),
  L('malta', 'Malta', 'uk', 0, 14.4, 35.9, '', { island: true }),
  L('iceland', 'Iceland', 'uk', 0, -19, 65, '', { island: true }),
  L('egypt', 'Egypt', 'uk', 2, 30, 27, 'levant libya sudan', { city: 'Cairo' }),
  L('sudan', 'Anglo-Egyptian Sudan', 'uk', 1, 30, 15, 'egypt east_africa central_africa'),
  L('east_africa', 'East Africa', 'uk', 1, 40, 4, 'sudan central_africa'),
  L('central_africa', 'Central Africa', 'uk', 1, 22, -2, 'west_africa sudan east_africa south_africa'),
  L('west_africa', 'West Africa', 'uk', 1, -5, 12, 'french_north_africa central_africa'),
  L('south_africa', 'South Africa', 'uk', 2, 25, -29, 'central_africa', { factory: true }),
  L('madagascar', 'Madagascar', 'uk', 0, 46.8, -19, '', { island: true }),
  L('levant', 'Levant', 'uk', 1, 36, 32.5, 'iraq turkey saudi_arabia egypt'),
  L('iraq', 'Iraq', 'uk', 1, 44, 33, 'persia turkey levant saudi_arabia'),
  L('persia', 'Persia', 'uk', 2, 53, 32.5, 'india afghanistan kazakhstan caucasus turkey iraq'),
  L('india', 'India', 'uk', 4, 79, 22, 'burma afghanistan persia', { city: 'Calcutta', factory: true }),
  L('burma', 'Burma', 'uk', 1, 96, 21, 'india yunnan indochina'),
  L('east_australia', 'Eastern Australia', 'uk', 2, 148, -28, 'west_australia', { city: 'Sydney', factory: true }),
  L('west_australia', 'Western Australia', 'uk', 1, 125, -24, 'east_australia'),
  L('new_zealand', 'New Zealand', 'uk', 1, 174, -41, '', { island: true }),
  L('fiji', 'Fiji Islands', 'uk', 0, 178, -18, '', { island: true }),
  L('canada_east', 'Eastern Canada', 'uk', 2, -75, 50, 'eastern_usa central_usa canada_west', { city: 'Ottawa' }),
  L('canada_west', 'Western Canada', 'uk', 1, -115, 56, 'canada_east central_usa western_usa alaska'),

  // ---- United States & Allied China ----
  L('eastern_usa', 'Eastern United States', 'usa', 12, -78, 38, 'central_usa canada_east', { capital: true, city: 'Washington', factory: true }),
  L('central_usa', 'Central United States', 'usa', 6, -96, 38, 'eastern_usa western_usa canada_west canada_east mexico', { factory: true }),
  L('western_usa', 'Western United States', 'usa', 8, -119, 40, 'central_usa canada_west mexico', { city: 'San Francisco', factory: true }),
  L('alaska', 'Alaska', 'usa', 1, -152, 63, 'canada_west'),
  L('aleutians', 'Aleutian Islands', 'usa', 0, -175, 52, '', { island: true }),
  L('hawaii', 'Hawaiian Islands', 'usa', 1, -157.9, 21.3, '', { city: 'Honolulu', island: true }),
  L('midway', 'Midway', 'usa', 0, -177.4, 28.2, '', { island: true }),
  L('mexico', 'Mexico', 'usa', 2, -102, 23, 'central_usa western_usa central_america'),
  L('central_america', 'Central America', 'usa', 1, -86, 13, 'mexico andean_states'),
  L('west_indies', 'West Indies', 'usa', 1, -72, 19, '', { island: true }),
  L('brazil', 'Brazil', 'usa', 3, -50, -10, 'andean_states argentina'),
  L('greenland', 'Greenland', 'usa', 0, -42, 70, '', { island: true }),
  L('west_china', 'Western China', 'usa', 2, 106, 31, 'north_china east_china south_china yunnan sinkiang', { city: 'Chungking' }),
  L('yunnan', 'Yunnan', 'usa', 1, 101, 25, 'west_china south_china indochina burma'),
  L('sinkiang', 'Sinkiang', 'usa', 1, 85, 41, 'kazakhstan west_siberia mongolia west_china afghanistan'),

  // ---- Neutrals (impassable unless the optional rule allows entry) ----
  L('spain', 'Iberia', 'neutral', 0, -4, 40, 'france gibraltar'),
  L('switzerland', 'Switzerland', 'neutral', 0, 8.2, 46.8, 'france south_germany italy'),
  L('sweden', 'Sweden', 'neutral', 0, 16, 62, 'norway finland'),
  L('turkey', 'Turkey', 'neutral', 0, 35, 39, 'balkans greece caucasus persia iraq levant'),
  L('saudi_arabia', 'Arabia', 'neutral', 0, 45, 23, 'iraq levant'),
  L('afghanistan', 'Afghanistan', 'neutral', 0, 66, 34, 'india persia kazakhstan sinkiang'),
  L('mongolia', 'Mongolia', 'neutral', 0, 103, 46.5, 'west_siberia central_siberia buryatia manchuria north_china sinkiang'),
  L('andean_states', 'Andean States', 'neutral', 0, -74, -5, 'central_america brazil argentina'),
  L('argentina', 'Argentina & Chile', 'neutral', 0, -65, -35, 'brazil andean_states'),
];

export const SEAS: SeaDef[] = [
  // ---- Arctic & North Atlantic ----
  S('sz_barents', 'Barents Sea', 40, 72, 'sz_norwegian', 'norway archangel finland'),
  S('sz_norwegian', 'Norwegian Sea', 3, 68, 'sz_barents sz_north_sea sz_north_atlantic sz_denmark_strait', 'norway'),
  S('sz_denmark_strait', 'Denmark Strait', -25, 67, 'sz_norwegian sz_north_atlantic sz_labrador', 'greenland iceland'),
  S('sz_north_sea', 'North Sea', 3, 56, 'sz_norwegian sz_baltic sz_channel sz_north_atlantic', 'united_kingdom norway low_countries north_germany'),
  S('sz_baltic', 'Baltic Sea', 19, 57, 'sz_north_sea', 'north_germany poland baltic_states leningrad finland sweden'),
  S('sz_channel', 'English Channel', -2, 49.8, 'sz_north_sea sz_western_approaches sz_biscay', 'united_kingdom france low_countries'),
  S('sz_western_approaches', 'Western Approaches', -12, 52, 'sz_channel sz_north_atlantic sz_biscay sz_mid_atlantic', 'united_kingdom'),
  S('sz_north_atlantic', 'North Atlantic', -25, 57, 'sz_norwegian sz_denmark_strait sz_north_sea sz_western_approaches sz_mid_atlantic sz_labrador', 'iceland'),
  S('sz_labrador', 'Labrador Sea', -52, 55, 'sz_denmark_strait sz_north_atlantic sz_us_east_coast', 'canada_east greenland'),
  S('sz_us_east_coast', 'US Atlantic Coast', -68, 38, 'sz_labrador sz_mid_atlantic sz_caribbean sz_gulf_mexico', 'eastern_usa canada_east'),
  S('sz_mid_atlantic', 'Mid Atlantic', -35, 38, 'sz_north_atlantic sz_western_approaches sz_biscay sz_gibraltar sz_canaries sz_us_east_coast sz_caribbean sz_central_atlantic sz_brazil_coast', ''),
  S('sz_biscay', 'Bay of Biscay', -6, 45.5, 'sz_channel sz_western_approaches sz_mid_atlantic sz_gibraltar', 'france spain'),
  S('sz_gibraltar', 'Strait of Gibraltar', -9, 36, 'sz_biscay sz_mid_atlantic sz_canaries sz_west_med', 'gibraltar spain french_north_africa'),
  S('sz_canaries', 'Canary Basin', -20, 25, 'sz_gibraltar sz_mid_atlantic sz_central_atlantic sz_gulf_guinea', 'french_north_africa west_africa'),

  // ---- Mediterranean & Black Sea ----
  S('sz_west_med', 'Western Mediterranean', 5, 39, 'sz_gibraltar sz_central_med', 'gibraltar spain france italy french_north_africa'),
  S('sz_central_med', 'Central Mediterranean', 16, 36.5, 'sz_west_med sz_east_med', 'italy malta libya french_north_africa greece balkans'),
  S('sz_east_med', 'Eastern Mediterranean', 30, 33.5, 'sz_central_med', 'greece egypt levant turkey libya'),
  S('sz_black_sea', 'Black Sea', 34, 43.5, '', 'romania ukraine rostov caucasus turkey balkans'),

  // ---- Americas & South Atlantic ----
  S('sz_gulf_mexico', 'Gulf of Mexico', -90, 25, 'sz_us_east_coast sz_caribbean', 'central_usa mexico eastern_usa'),
  S('sz_caribbean', 'Caribbean Sea', -75, 15, 'sz_gulf_mexico sz_us_east_coast sz_mid_atlantic sz_brazil_coast', 'west_indies central_america mexico andean_states'),
  S('sz_brazil_coast', 'Brazilian Coast', -35, -5, 'sz_caribbean sz_mid_atlantic sz_central_atlantic sz_south_atlantic', 'brazil'),
  S('sz_central_atlantic', 'Central Atlantic', -20, 5, 'sz_mid_atlantic sz_canaries sz_brazil_coast sz_gulf_guinea sz_south_atlantic', ''),
  S('sz_gulf_guinea', 'Gulf of Guinea', 3, 0, 'sz_canaries sz_central_atlantic sz_south_atlantic', 'west_africa central_africa'),
  S('sz_south_atlantic', 'South Atlantic', -15, -30, 'sz_brazil_coast sz_central_atlantic sz_gulf_guinea sz_cape', 'argentina brazil'),
  S('sz_cape', 'Cape of Good Hope', 18, -38, 'sz_south_atlantic sz_mozambique sz_south_indian', 'south_africa'),

  // ---- Indian Ocean ----
  S('sz_mozambique', 'Mozambique Channel', 41, -20, 'sz_cape sz_west_indian sz_south_indian', 'south_africa madagascar east_africa'),
  S('sz_red_sea', 'Red Sea', 39, 19, 'sz_arabian_sea', 'egypt sudan east_africa saudi_arabia'),
  S('sz_persian_gulf', 'Persian Gulf', 51, 27, 'sz_arabian_sea', 'persia iraq saudi_arabia'),
  S('sz_arabian_sea', 'Arabian Sea', 63, 15, 'sz_red_sea sz_persian_gulf sz_west_indian sz_bay_of_bengal sz_central_indian', 'india persia east_africa saudi_arabia'),
  S('sz_west_indian', 'Western Indian Ocean', 55, -5, 'sz_mozambique sz_arabian_sea sz_central_indian sz_south_indian', 'east_africa madagascar'),
  S('sz_bay_of_bengal', 'Bay of Bengal', 88, 14, 'sz_arabian_sea sz_central_indian sz_andaman', 'india burma'),
  S('sz_andaman', 'Andaman Sea', 95, 7, 'sz_bay_of_bengal sz_central_indian sz_java_sea sz_south_china_sea', 'burma malaya indochina east_indies'),
  S('sz_central_indian', 'Central Indian Ocean', 80, -10, 'sz_arabian_sea sz_west_indian sz_bay_of_bengal sz_andaman sz_south_indian sz_west_australia', ''),
  S('sz_south_indian', 'Southern Indian Ocean', 70, -35, 'sz_cape sz_mozambique sz_west_indian sz_central_indian sz_west_australia', ''),
  S('sz_west_australia', 'West Australian Waters', 108, -28, 'sz_central_indian sz_south_indian sz_timor sz_bight', 'west_australia east_indies'),
  S('sz_bight', 'Great Australian Bight', 132, -40, 'sz_west_australia sz_tasman', 'west_australia east_australia'),

  // ---- Western Pacific & East Asia ----
  S('sz_timor', 'Timor Sea', 128, -11, 'sz_west_australia sz_java_sea sz_coral_sea sz_celebes', 'west_australia new_guinea east_indies'),
  S('sz_java_sea', 'Java Sea', 110, -4, 'sz_andaman sz_south_china_sea sz_timor sz_celebes', 'east_indies borneo malaya'),
  S('sz_south_china_sea', 'South China Sea', 114, 13, 'sz_java_sea sz_andaman sz_east_china_sea sz_philippine_sea sz_celebes', 'south_china indochina malaya borneo philippines formosa'),
  S('sz_celebes', 'Celebes Sea', 124, 1, 'sz_java_sea sz_south_china_sea sz_philippine_sea sz_timor sz_bismarck', 'borneo philippines east_indies new_guinea'),
  S('sz_east_china_sea', 'East China Sea', 124, 31, 'sz_south_china_sea sz_philippine_sea sz_sea_of_japan', 'east_china north_china formosa okinawa korea japan'),
  S('sz_sea_of_japan', 'Sea of Japan', 135, 40, 'sz_east_china_sea sz_okhotsk sz_japan_east', 'japan korea soviet_far_east'),
  S('sz_okhotsk', 'Sea of Okhotsk', 150, 53, 'sz_sea_of_japan sz_kuriles', 'soviet_far_east kamchatka'),
  S('sz_kuriles', 'Kuril Waters', 158, 45, 'sz_okhotsk sz_japan_east sz_aleutians sz_open_pacific', 'kamchatka'),
  S('sz_japan_east', 'Japanese Home Waters', 145, 33, 'sz_sea_of_japan sz_kuriles sz_open_pacific sz_philippine_sea sz_marianas', 'japan okinawa'),
  S('sz_philippine_sea', 'Philippine Sea', 133, 18, 'sz_south_china_sea sz_east_china_sea sz_japan_east sz_marianas sz_carolines sz_celebes', 'philippines formosa okinawa'),
  S('sz_marianas', 'Mariana Waters', 148, 18, 'sz_japan_east sz_philippine_sea sz_carolines sz_wake', 'marianas'),
  S('sz_carolines', 'Caroline Waters', 152, 6, 'sz_marianas sz_philippine_sea sz_bismarck sz_marshalls sz_celebes', 'caroline_islands'),
  S('sz_bismarck', 'Bismarck Sea', 148, -3, 'sz_carolines sz_celebes sz_coral_sea sz_solomon_sea', 'new_guinea'),
  S('sz_solomon_sea', 'Solomon Sea', 158, -10, 'sz_bismarck sz_coral_sea sz_marshalls sz_fiji', 'solomons new_guinea'),
  S('sz_coral_sea', 'Coral Sea', 152, -18, 'sz_timor sz_bismarck sz_solomon_sea sz_tasman sz_fiji', 'east_australia new_guinea'),
  S('sz_tasman', 'Tasman Sea', 162, -38, 'sz_coral_sea sz_fiji sz_bight', 'east_australia new_zealand'),

  // ---- Central & Eastern Pacific ----
  S('sz_open_pacific', 'Northwest Pacific', 165, 33, 'sz_kuriles sz_japan_east sz_wake sz_midway sz_aleutians', ''),
  S('sz_wake', 'Wake Waters', 170, 20, 'sz_open_pacific sz_marianas sz_marshalls sz_midway', 'wake'),
  S('sz_marshalls', 'Marshall Waters', 170, 7, 'sz_wake sz_carolines sz_solomon_sea sz_line_islands sz_fiji', 'marshall_islands'),
  S('sz_fiji', 'Fiji Waters', -178, -17, 'sz_solomon_sea sz_coral_sea sz_tasman sz_marshalls sz_line_islands', 'fiji'),
  S('sz_midway', 'Midway Waters', -177, 29, 'sz_open_pacific sz_wake sz_hawaii sz_north_pacific', 'midway'),
  S('sz_aleutians', 'Aleutian Waters', -175, 50, 'sz_kuriles sz_open_pacific sz_north_pacific sz_gulf_alaska', 'aleutians alaska'),
  S('sz_north_pacific', 'North Pacific', -150, 42, 'sz_aleutians sz_gulf_alaska sz_us_west_coast sz_hawaii sz_midway', ''),
  S('sz_gulf_alaska', 'Gulf of Alaska', -145, 56, 'sz_aleutians sz_north_pacific sz_us_west_coast', 'alaska canada_west'),
  S('sz_hawaii', 'Hawaiian Waters', -157, 18, 'sz_midway sz_north_pacific sz_east_pacific sz_line_islands', 'hawaii'),
  S('sz_line_islands', 'Line Islands', -160, 0, 'sz_hawaii sz_marshalls sz_fiji sz_east_pacific', ''),
  S('sz_us_west_coast', 'US Pacific Coast', -128, 38, 'sz_gulf_alaska sz_north_pacific sz_east_pacific sz_mexico_pacific', 'western_usa canada_west'),
  S('sz_east_pacific', 'Eastern Pacific', -130, 15, 'sz_us_west_coast sz_hawaii sz_line_islands sz_mexico_pacific', ''),
  S('sz_mexico_pacific', 'Mexican Pacific Coast', -100, 12, 'sz_us_west_coast sz_east_pacific', 'mexico central_america andean_states'),
];

export const CANALS: CanalDef[] = [
  { name: 'Suez Canal', seas: ['sz_east_med', 'sz_red_sea'], controlledBy: 'egypt' },
  { name: 'Panama Canal', seas: ['sz_caribbean', 'sz_mexico_pacific'], controlledBy: 'central_america' },
];
