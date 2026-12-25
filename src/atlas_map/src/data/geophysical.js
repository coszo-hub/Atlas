// The instruments left off the project's geophysical list (2026-12-24): their cards say so and point to OOI's data page.
// Most types are off it whole; of the ADCPs, cameras, sonars and current meters only some are.
export const OOI_DATA_URL = "https://oceanobservatories.org/data-access/";
const TYPES = new Set(["dissolved_oxygen", "ph", "pco2", "nitrate", "fluorometer", "par", "irradiance", "spectrophotometer",
  "mass_spectrometer", "dissolved_gas", "osmotic_sampler", "fluid_sampler", "dna_sampler"]);
// On the list, unlike the others of their type: Southern Hydrate Ridge's ADCP, and its and the International District's still cameras.
const KEPT = new Set(["RS01SUM2-MJ01B-12-ADCPSK101", "RS01SUM2-MJ01B-05-CAMDSB103", "RS03INT1-MJ03C-05-CAMDSB303"]);

export function isNonGeophysical({ type, refdes }) {
  if (KEPT.has(refdes)) return false;
  return type === "adcp" || TYPES.has(type) || /-(?:CAMDS|ZPLSC|VELPT)\w*$/.test(refdes || "");   // still cameras, bio-acoustic sonars, profilers' current meters
}
