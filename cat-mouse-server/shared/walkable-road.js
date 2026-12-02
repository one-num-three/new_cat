'use strict';

// Use the same pedestrian classes when building the local maps and when reading
// the transportation layer of OpenMapTiles. A mapped crossing is not a stop.
function walkableRoad(tags, highway = tags.highway) {
  if (!['footway', 'pedestrian', 'path', 'living_street'].includes(highway)) return false;
  if (['crossing', 'traffic_island'].includes(tags.footway) || tags.crossing && tags.crossing !== 'no') return false;
  if (['bridge', 'tunnel', 'ford'].includes(tags.brunnel)) return false;
  if (['bridge', 'tunnel', 'ford', 'indoor', 'construction'].some(k => tags[k] && tags[k] !== 'no')) return false;
  const publicAccess = value => value == null || ['yes', 'designated', 'permissive', 'public', 'official', true].includes(value);
  return publicAccess(tags.foot) && publicAccess(tags.access);
}

module.exports = {walkableRoad};
