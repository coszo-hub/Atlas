# Removal request: 13 task recipes

Pulled out on 2026-12-24 because their sensors are not on the geophysical sensor list.

| Task | Title |
|---|---|
| `oxygen_saturation` | Compute dissolved oxygen saturation and apparent oxygen utilization (AOU) from an OOI oxygen sensor, fixed or on a profiler |
| `low_oxygen_days` | Count hypoxic (low-oxygen) days and their runs at a fixed OOI oxygen sensor |
| `oxygen_minimum_depth` | Find the oxygen minimum zone's depth and its hypoxic layer in an OOI profiler's daily oxygen profiles |
| `carbonate_saturation` | Compute aragonite and calcite saturation (Ω), DIC and pCO2 from an OOI pH sensor with PyCO2SYS |
| `corrosive_water_days` | Count corrosive-water days (aragonite saturation below 1) at a fixed OOI pH sensor |
| `ph_pco2_crosscheck` | Cross-check an OOI pH sensor against the pCO2 sensor on the same platform |
| `nitrate_profiles` | Plot a shallow profiler's nitrate profiles and section and find the nitracline depth |
| `chlorophyll_profiles` | Find phytoplankton blooms and the chlorophyll maximum's depth from a shallow profiler's fluorometer |
| `euphotic_depth` | Get the euphotic depth and light attenuation (Kd of PAR) from a shallow profiler's PAR sensor |
| `spectral_irradiance` | Get Kd at each wavelength (Kd(490) and the rest) from a shallow profiler's spectral irradiance sensor |
| `optaa_spectra` | Get absorption and attenuation spectra, chlorophyll from the 676 nm line height and POC from an OOI AC-S spectrophotometer, with a fouling check |
| `particle_backscatter` | Map particle backscatter (bbp) through the water column from a deep profiler, with the bottom nepheloid layer |
| `zplsc_echogram` | Make an echogram from an OOI bio-acoustic sonar (ZPLSC) and compare backscatter by depth between day and night (diel vertical migration) |

- `recipes/`: the scripts, from `src/task_recipes/recipes/`
- `tasks.json`: their entries from `src/task_recipes/tasks.json`
- `corpus/`: their rows from `data/TaskRecipes`
- `worker_task_recipes.json`: their entries from the Worker's `task_recipes.json`
- `test_results.json`: their sandbox test results

To restore one, put its script, its `tasks.json` entry and its test result back and run `src/task_recipes/build_task_recipes.py`.

The download recipes of the same sensor types are in `download_recipes/`, with their own README.
