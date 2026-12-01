const { DeliveryZone, DeliveryZonePincode } = require('../models');

const PINCODE_CACHE = new Map();
const MAX_CACHE_ENTRIES = 500;

const cleanPart = (value) => {
  const s = String(value || '').trim();
  if (!s || s.toUpperCase() === 'NA' || s.toUpperCase() === 'N/A') return '';
  return s;
};

const stripSubdistrictSuffix = (county) =>
  cleanPart(county)
    .replace(/\s+(subdistrict|sub-district|taluka|taluk|tehsil|mandal|block)$/i, '')
    .trim();

const fetchFromIndiaPost = async (pincode) => {
  const res = await fetch(`https://api.postalpincode.in/pincode/${pincode}`, {
    signal: AbortSignal.timeout(2800),
  });
  if (!res.ok) return null;
  const payload = await res.json();
  const entry = Array.isArray(payload) ? payload[0] : null;
  if (!entry || entry.Status !== 'Success' || !Array.isArray(entry.PostOffice) || !entry.PostOffice.length) {
    return null;
  }

  const list = entry.PostOffice;
  const primary = list.find((p) => String(p.DeliveryStatus || '').toLowerCase() === 'delivery') || list[0];
  const state = cleanPart(primary.State);
  const district = cleanPart(primary.District);
  const rawBlock = cleanPart(primary.Block);
  const rawTaluk = cleanPart(primary.Taluk);
  const rawRegion = cleanPart(primary.Region);
  const rawDivision = cleanPart(primary.Division);
  const divisionCity = rawDivision.replace(/\s+(city|east|west|north|south|rural|hq).*$/i, '').trim();
  const city =
    (rawRegion && rawRegion !== 'HQ' ? rawRegion : '') ||
    divisionCity ||
    district;
  const taluka = rawBlock || rawTaluk || city || district;
  const postOffices = [...new Set(list.map((p) => cleanPart(p.Name)).filter(Boolean))].slice(0, 10);

  if (!state && !district && !city) return null;
  return {
    source: 'india_post',
    state,
    district,
    taluka,
    city,
    postOffices,
    country: cleanPart(primary.Country) || 'India',
  };
};

const fetchFromNominatim = async (pincode) => {
  const url = `https://nominatim.openstreetmap.org/search?postalcode=${encodeURIComponent(
    pincode
  )}&countrycodes=in&format=jsonv2&addressdetails=1&limit=1`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Taantira/1.0' },
    signal: AbortSignal.timeout(3500),
  });
  if (!res.ok) return null;
  const payload = await res.json();
  const addr = Array.isArray(payload) && payload[0]?.address ? payload[0].address : null;
  if (!addr) return null;

  const state = cleanPart(addr.state);
  const district = cleanPart(addr.state_district);
  const taluka = stripSubdistrictSuffix(addr.county) || cleanPart(addr.suburb) || district;
  const city =
    cleanPart(addr.city) ||
    cleanPart(addr.town) ||
    cleanPart(addr.village) ||
    district ||
    taluka;

  if (!state && !district && !city) return null;
  return {
    source: 'nominatim',
    state,
    district,
    taluka,
    city,
    postOffices: [],
    country: cleanPart(addr.country) || 'India',
  };
};

const lookupIndianPincode = async (rawPincode) => {
  const pincode = String(rawPincode || '').trim();
  if (!/^\d{6}$/.test(pincode)) {
    return null;
  }

  if (PINCODE_CACHE.has(pincode)) {
    return PINCODE_CACHE.get(pincode);
  }

  const [indiaPostRes, nominatimRes] = await Promise.allSettled([
    fetchFromIndiaPost(pincode),
    fetchFromNominatim(pincode),
  ]);

  const ip = indiaPostRes.status === 'fulfilled' ? indiaPostRes.value : null;
  const nom = nominatimRes.status === 'fulfilled' ? nominatimRes.value : null;

  let resolved = null;
  if (ip || nom) {
    resolved = {
      location_found: true,
      state: ip?.state || nom?.state || '',
      district: ip?.district || nom?.district || '',
      taluka: ip?.taluka || nom?.taluka || '',
      city: ip?.city || nom?.city || ip?.district || nom?.district || '',
      post_offices: ip?.postOffices?.length ? ip.postOffices : [],
      country: ip?.country || nom?.country || 'India',
      source: ip ? 'india_post' : 'nominatim',
    };
  } else {
    try {
      const dbPin = await DeliveryZonePincode.findOne({
        where: { pincode },
        include: [{ model: DeliveryZone, as: 'zone' }],
      });
      if (dbPin?.zone) {
        resolved = {
          location_found: true,
          state: cleanPart(dbPin.zone.state),
          district: cleanPart(dbPin.zone.city),
          taluka: cleanPart(dbPin.zone.city),
          city: cleanPart(dbPin.zone.city),
          post_offices: [],
          country: 'India',
          source: 'local_zone',
        };
      }
    } catch {
    }
  }

  if (!resolved) {
    return {
      location_found: false,
      state: '',
      district: '',
      taluka: '',
      city: '',
      post_offices: [],
      country: 'India',
      source: 'none',
    };
  }

  if (PINCODE_CACHE.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = PINCODE_CACHE.keys().next().value;
    PINCODE_CACHE.delete(oldestKey);
  }
  PINCODE_CACHE.set(pincode, resolved);
  return resolved;
};

module.exports = {
  lookupIndianPincode,
  stripSubdistrictSuffix,
};
