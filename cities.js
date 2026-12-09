// Starter cities. bbox = [south, west, north, east] in degrees.
// osm = OpenStreetMap region files on download.geofabrik.de that cover the city
// and its whole regional network (used by the data pipeline). Every line that
// reaches the wider area around the bbox is kept with its full length.
// sbahnTracks = names of tracks under construction / planned that belong to the
// S-Bahn (they are drawn as S-Bahn, striped, with their stations).
// pop = country codes (ISO3) of the WorldPop population files that cover the
// city (used by the population pipeline for the simulation).
// Add a city by copying one block and adjusting it.
window.CITIES = [
  { id: 'vienna',        name: 'Vienna',                 country: 'Austria',        pop: ['AUT'], bbox: [47.95, 16.00, 48.45, 16.75],
    osm: ['europe/austria'], sbahnTracks: ['Verbindungsbahn'] },  // Stammstrecke Meidling – Praterstern (rebuild)
  { id: 'frankfurt',     name: 'Frankfurt Rhein-Main',   country: 'Germany',        pop: ['DEU'], bbox: [49.85,  8.15, 50.35,  9.05],
    osm: ['europe/germany/hessen', 'europe/germany/rheinland-pfalz', 'europe/germany/bayern/unterfranken'] },
  { id: 'randstad-zuid', name: 'Rotterdam – The Hague',  country: 'Netherlands',    pop: ['NLD'], bbox: [51.83,  4.10, 52.15,  4.60],
    osm: ['europe/netherlands/zuid-holland', 'europe/netherlands/noord-holland', 'europe/netherlands/utrecht', 'europe/netherlands/noord-brabant'] },
  { id: 'paris',         name: 'Paris – Île-de-France',  country: 'France',         pop: ['FRA'], bbox: [48.65,  2.00, 49.05,  2.70],
    osm: ['europe/france/ile-de-france'] },
  { id: 'london',        name: 'London',                 country: 'United Kingdom', pop: ['GBR'], bbox: [51.30, -0.55, 51.72,  0.30],
    osm: ['europe/united-kingdom/england/greater-london', 'europe/united-kingdom/england/surrey', 'europe/united-kingdom/england/kent',
          'europe/united-kingdom/england/essex', 'europe/united-kingdom/england/hertfordshire', 'europe/united-kingdom/england/berkshire',
          'europe/united-kingdom/england/buckinghamshire', 'europe/united-kingdom/england/bedfordshire', 'europe/united-kingdom/england/west-sussex',
          'europe/united-kingdom/england/east-sussex', 'europe/united-kingdom/england/cambridgeshire'] },
  { id: 'moscow',        name: 'Moscow',                 country: 'Russia',         pop: ['RUS'], bbox: [55.45, 37.20, 56.05, 38.00],
    osm: ['russia/central-fed-district'] },
  { id: 'nyc',           name: 'New York',               country: 'United States',  pop: ['USA'], bbox: [40.45,-74.35, 41.00,-73.65],
    osm: ['north-america/us/new-york', 'north-america/us/new-jersey', 'north-america/us/connecticut'] }
];
