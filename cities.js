// Starter cities. bbox = [south, west, north, east] in degrees.
// osm = OpenStreetMap region files on download.geofabrik.de that cover the city
// (used by the data pipeline). Add a city by copying one block and adjusting it.
window.CITIES = [
  { id: 'vienna',        name: 'Vienna',                 country: 'Austria',        bbox: [47.95, 16.00, 48.45, 16.75],
    osm: ['europe/austria'] },
  { id: 'frankfurt',     name: 'Frankfurt Rhein-Main',   country: 'Germany',        bbox: [49.90,  8.40, 50.30,  9.00],
    osm: ['europe/germany/hessen', 'europe/germany/rheinland-pfalz'] },
  { id: 'randstad-zuid', name: 'Rotterdam – The Hague',  country: 'Netherlands',    bbox: [51.83,  4.10, 52.15,  4.60],
    osm: ['europe/netherlands/zuid-holland'] },
  { id: 'paris',         name: 'Paris – Île-de-France',  country: 'France',         bbox: [48.65,  2.00, 49.05,  2.70],
    osm: ['europe/france/ile-de-france'] },
  { id: 'london',        name: 'London',                 country: 'United Kingdom', bbox: [51.30, -0.55, 51.72,  0.30],
    osm: ['europe/united-kingdom/england/greater-london'] },
  { id: 'moscow',        name: 'Moscow',                 country: 'Russia',         bbox: [55.45, 37.20, 56.05, 38.00],
    osm: ['russia/central-fed-district'] },
  { id: 'nyc',           name: 'New York',               country: 'United States',  bbox: [40.45,-74.35, 41.00,-73.65],
    osm: ['north-america/us/new-york', 'north-america/us/new-jersey'] }
];
