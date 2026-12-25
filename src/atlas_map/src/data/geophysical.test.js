import { expect, it } from "vitest";
import { isNonGeophysical } from "./geophysical.js";

it("tells the instruments off the geophysical list from those on it", () => {
  const off = [["dissolved_oxygen", null], ["spectrophotometer", null], ["dna_sampler", null], ["adcp", "RS03AXBS-LJ03A-10-ADCPTE303"],
    ["camera", "CE02SHBP-MJ01C-08-CAMDSB107"], ["sonar", "CE02SHBP-MJ01C-07-ZPLSCB101"], ["velocimeter", "RS03AXPS-SF03A-4B-VELPTD302"]];
  const on = [["camera", "RS01SUM2-MJ01B-05-CAMDSB103"], ["adcp", "RS01SUM2-MJ01B-12-ADCPSK101"], ["ctd", "RS01SLBS-LJ01A-12-CTDPFB101"], ["seismometer", null], ["sonar", null],
    ["camera", "RS03ASHS-PN03B-06-CAMHDA301"], ["velocimeter", "RS01SLBS-MJ01A-12-VEL3DB101"], ["thermistor_ph", null], ["hydrophone", null]];
  for (const [type, refdes] of off) expect(isNonGeophysical({ type, refdes }), `${type} ${refdes}`).toBe(true);
  for (const [type, refdes] of on) expect(isNonGeophysical({ type, refdes }), `${type} ${refdes}`).toBe(false);
});
