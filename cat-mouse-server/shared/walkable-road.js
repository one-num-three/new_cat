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

function surfacePublic(tags) {
  const allowed=v=>v==null || ['yes','public','designated','official',true].includes(v);
  return allowed(tags.access) && allowed(tags.foot) && !tags['access:conditional'] && !tags['foot:conditional'] &&
    (!tags.layer || Number(tags.layer)===0) && !tags.brunnel &&
    ['indoor','bridge','tunnel','ford','construction','motorroad','area'].every(k=>!tags[k]||tags[k]==='no');
}
function roadsideWalk(tags,highway=tags.highway) {
  return surfacePublic(tags) && walkableRoad(tags,highway) &&
    (tags.footway==='sidewalk' || (['footway','pedestrian'].includes(highway) && ['yes','public','designated'].includes(tags.foot) && ['public','yes'].includes(tags.access)));
}
function publicMainRoad(tags,highway=tags.highway) {
  return ['primary','secondary','tertiary'].includes(highway) && surfacePublic(tags) &&
    !tags.ramp && !tags.service && tags.junction!=='roundabout';
}
function roadsideBarrier(tags){
  return ['gate','lift_gate','swing_gate','wicket_gate','fence','wall','city_wall','hedge','turnstile'].includes(tags.barrier || tags.class);
}
function restrictedArea(tags){
  return ['private','no','permit','customers','members'].includes(tags.access) || ['private','no','permit'].includes(tags.foot);
}
module.exports = {walkableRoad,roadsideWalk,publicMainRoad,roadsideBarrier,restrictedArea};
