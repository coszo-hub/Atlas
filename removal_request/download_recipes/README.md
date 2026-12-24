# Removal request: 64 download recipes

Taken out on 2026-12-24: the download recipes of the sensor types behind the 13 removed tasks (dissolved oxygen, pH, pCO2, nitrate, fluorometers, PAR, spectral irradiance, AC-S spectrophotometers and the two bio-acoustic sonars), and the overviews of the first eight types.

- `corpus/`: their rows from `data/DataRecipes` (each recipe's text and scripts are in `chunks.jsonl`)
- `worker_recipe_ids.json`: their entries from the Worker's `recipe_ids.json`
- `tests.json`, `test_results.json`: their sandbox tests and results

To restore one, take its ID out of `src/data_recipes/removed_recipes.json`, put its test results back in `runtime_data/DataRecipes/test_results.json`, and run `src/data_recipes/build_data_recipes.py`.

| ID | Recipe |
|---|---|
| `CE04OSBP-LJ01C-06-DOSTAD108` | Oregon Offshore Benthic Package Dissolved Oxygen on the seafloor (CE04OSBP-LJ01C-06-DOSTAD108) |
| `CE04OSBP-LJ01C-08-OPTAAC104` | Oregon Offshore Benthic Package Spectrophotometer on the seafloor (CE04OSBP-LJ01C-08-OPTAAC104) |
| `CE04OSBP-LJ01C-09-PCO2WB104` | Oregon Offshore Benthic Package pCO2 Sensor on the seafloor (CE04OSBP-LJ01C-09-PCO2WB104) |
| `CE04OSBP-LJ01C-10-PHSEND107` | Oregon Offshore Benthic Package pH Sensor on the seafloor (CE04OSBP-LJ01C-10-PHSEND107) |
| `CE04OSPD-DP01B-03-FLCDRA103` | Oregon Offshore Cabled Deep Profiler Mooring CDOM Fluorometer on its deep profiler vehicle (CE04OSPD-DP01B-03-FLCDRA103) |
| `CE04OSPD-DP01B-04-FLNTUA103` | Oregon Offshore Cabled Deep Profiler Mooring 2-Wavelength Fluorometer on its deep profiler vehicle (CE04OSPD-DP01B-04-FLNTUA103) |
| `CE04OSPD-DP01B-06-DOSTAD105` | Oregon Offshore Cabled Deep Profiler Mooring Dissolved Oxygen on its deep profiler vehicle (CE04OSPD-DP01B-06-DOSTAD105) |
| `CE04OSPS-PC01B-05-ZPLSCB102` | Oregon Offshore Cabled Shallow Profiler Mooring Bio-acoustic Sonar on its 200 m platform (CE04OSPS-PC01B-05-ZPLSCB102) |
| `CE04OSPS-PC01B-4A-DOSTAD109` | Oregon Offshore Cabled Shallow Profiler Mooring Dissolved Oxygen on its 200 m platform (CE04OSPS-PC01B-4A-DOSTAD109) |
| `CE04OSPS-PC01B-4B-PHSENA106` | Oregon Offshore Cabled Shallow Profiler Mooring pH Sensor (SAMI-pH) on its 200 m platform (CE04OSPS-PC01B-4B-PHSENA106) |
| `CE04OSPS-PC01B-4C-PHSENH109` | Oregon Offshore Cabled Shallow Profiler Mooring pH Sensor (Deep SeapHOx (2000 m)) on its 200 m platform (CE04OSPS-PC01B-4C-PHSENH109) |
| `CE04OSPS-PC01B-4D-PCO2WA105` | Oregon Offshore Cabled Shallow Profiler Mooring pCO2 Sensor on its 200 m platform (CE04OSPS-PC01B-4D-PCO2WA105) |
| `CE04OSPS-SF01B-2A-DOFSTA107` | Oregon Offshore Cabled Shallow Profiler Mooring Dissolved Oxygen on its shallow profiler vehicle (CE04OSPS-SF01B-2A-DOFSTA107) |
| `CE04OSPS-SF01B-2B-PHSENA108` | Oregon Offshore Cabled Shallow Profiler Mooring pH Sensor on its shallow profiler vehicle (CE04OSPS-SF01B-2B-PHSENA108) |
| `CE04OSPS-SF01B-3A-FLORTD104` | Oregon Offshore Cabled Shallow Profiler Mooring 3-Wavelength Fluorometer on its shallow profiler vehicle (CE04OSPS-SF01B-3A-FLORTD104) |
| `CE04OSPS-SF01B-3B-OPTAAD105` | Oregon Offshore Cabled Shallow Profiler Mooring Spectrophotometer on its shallow profiler vehicle (CE04OSPS-SF01B-3B-OPTAAD105) |
| `CE04OSPS-SF01B-3C-PARADA102` | Oregon Offshore Cabled Shallow Profiler Mooring PAR Sensor on its shallow profiler vehicle (CE04OSPS-SF01B-3C-PARADA102) |
| `CE04OSPS-SF01B-3D-SPKIRA102` | Oregon Offshore Cabled Shallow Profiler Mooring Spectral Irradiance on its shallow profiler vehicle (CE04OSPS-SF01B-3D-SPKIRA102) |
| `CE04OSPS-SF01B-4A-NUTNRA102` | Oregon Offshore Cabled Shallow Profiler Mooring Nitrate Sensor on its shallow profiler vehicle (CE04OSPS-SF01B-4A-NUTNRA102) |
| `CE04OSPS-SF01B-4F-PCO2WA102` | Oregon Offshore Cabled Shallow Profiler Mooring pCO2 Sensor on its shallow profiler vehicle (CE04OSPS-SF01B-4F-PCO2WA102) |
| `CE02SHBP-LJ01D-06-DOSTAD106` | Oregon Shelf Benthic Package Dissolved Oxygen on the seafloor (CE02SHBP-LJ01D-06-DOSTAD106) |
| `CE02SHBP-LJ01D-08-OPTAAD106` | Oregon Shelf Benthic Package Spectrophotometer on the seafloor (CE02SHBP-LJ01D-08-OPTAAD106) |
| `CE02SHBP-LJ01D-09-PCO2WB103` | Oregon Shelf Benthic Package pCO2 Sensor on the seafloor (CE02SHBP-LJ01D-09-PCO2WB103) |
| `CE02SHBP-LJ01D-10-PHSEND103` | Oregon Shelf Benthic Package pH Sensor (SAMI-pH) on the seafloor (CE02SHBP-LJ01D-10-PHSEND103) |
| `CE02SHBP-LJ01D-10-PHSENH110` | Oregon Shelf Benthic Package pH Sensor (Deep SeapHOx (2000 m)) on the seafloor (CE02SHBP-LJ01D-10-PHSENH110) |
| `CE02SHBP-MJ01C-07-ZPLSCB101` | Oregon Shelf Benthic Package Bio-acoustic Sonar on the seafloor (CE02SHBP-MJ01C-07-ZPLSCB101) |
| `RS03AXBS-LJ03A-11-OPTAAC303` | Axial Seamount Base Spectrophotometer (AC-S) (RS03AXBS-LJ03A-11-OPTAAC303) |
| `RS03AXBS-LJ03A-12-DOSTAD301` | Axial Seamount Base Seafloor Dissolved Oxygen (RS03AXBS-LJ03A-12-DOSTAD301) |
| `RS03AXPD-DP03A-03-FLCDRA302` | Axial Seamount Deep Profiler Fluorometer (WFP) on its deep profiler vehicle (RS03AXPD-DP03A-03-FLCDRA302) |
| `RS03AXPD-DP03A-03-FLNTUA302` | Axial Seamount Deep Profiler Fluorometer/Turbidity (WFP) on its deep profiler vehicle (RS03AXPD-DP03A-03-FLNTUA302) |
| `RS03AXPD-DP03A-05-OPTAAC302` | Axial Seamount Deep Profiler Spectrophotometer (AC-S) on its deep profiler vehicle (RS03AXPD-DP03A-05-OPTAAC302) |
| `RS03AXPD-DP03A-06-DOSTAD304` | Axial Seamount Deep Profiler Dissolved Oxygen on its deep profiler vehicle (RS03AXPD-DP03A-06-DOSTAD304) |
| `RS03AXPS-PC03A-4A-DOSTAD303` | Axial Seamount Shallow Profiler Dissolved Oxygen on its 200 m platform (RS03AXPS-PC03A-4A-DOSTAD303) |
| `RS03AXPS-PC03A-4B-PHSENA302` | Axial Seamount Shallow Profiler pH Sensor on its 200 m platform (RS03AXPS-PC03A-4B-PHSENA302) |
| `RS03AXPS-PC03A-4C-FLORDD303` | Axial Seamount Shallow Profiler Fluorometer/Backscatter on its 200 m platform (RS03AXPS-PC03A-4C-FLORDD303) |
| `RS03AXPS-SF03A-2A-DOFSTA302` | Axial Seamount Shallow Profiler Dissolved Oxygen on its shallow profiler vehicle (RS03AXPS-SF03A-2A-DOFSTA302) |
| `RS03AXPS-SF03A-2D-PHSENA301` | Axial Seamount Shallow Profiler pH Sensor on its shallow profiler vehicle (RS03AXPS-SF03A-2D-PHSENA301) |
| `RS03AXPS-SF03A-3A-FLORTD301` | Axial Seamount Shallow Profiler Fluorometer on its shallow profiler vehicle (RS03AXPS-SF03A-3A-FLORTD301) |
| `RS03AXPS-SF03A-3B-OPTAAD301` | Axial Seamount Shallow Profiler Spectrophotometer (AC-S) on its shallow profiler vehicle (RS03AXPS-SF03A-3B-OPTAAD301) |
| `RS03AXPS-SF03A-3C-PARADA301` | Axial Seamount Shallow Profiler PAR Sensor on its shallow profiler vehicle (RS03AXPS-SF03A-3C-PARADA301) |
| `RS03AXPS-SF03A-3D-SPKIRA301` | Axial Seamount Shallow Profiler Spectral Irradiance on its shallow profiler vehicle (RS03AXPS-SF03A-3D-SPKIRA301) |
| `RS03AXPS-SF03A-4A-NUTNRA301` | Axial Seamount Shallow Profiler Nitrate Sensor on its shallow profiler vehicle (RS03AXPS-SF03A-4A-NUTNRA301) |
| `RS03AXPS-SF03A-4F-PCO2WA301` | Axial Seamount Shallow Profiler pCO2 Sensor on its shallow profiler vehicle (RS03AXPS-SF03A-4F-PCO2WA301) |
| `RS01SBPD-DP01A-03-FLCDRA102` | Oregon Slope Base Deep Profiler Fluorometer (WFP) on its deep profiler vehicle (RS01SBPD-DP01A-03-FLCDRA102) |
| `RS01SBPD-DP01A-03-FLCDRA104` | Oregon Slope Base Deep Profiler CDOM Fluorometer (2nd deployment) on its deep profiler vehicle (RS01SBPD-DP01A-03-FLCDRA104) |
| `RS01SBPD-DP01A-04-FLNTUA102` | Oregon Slope Base Deep Profiler Fluorometer/Turbidity (WFP) on its deep profiler vehicle (RS01SBPD-DP01A-04-FLNTUA102) |
| `RS01SBPD-DP01A-04-FLNTUA104` | Oregon Slope Base Deep Profiler Fluorometer/Turbidity (2nd deployment) on its deep profiler vehicle (RS01SBPD-DP01A-04-FLNTUA104) |
| `RS01SBPD-DP01A-05-OPTAAC102` | Oregon Slope Base Deep Profiler Spectrophotometer (AC-S) on its deep profiler vehicle (RS01SBPD-DP01A-05-OPTAAC102) |
| `RS01SBPD-DP01A-06-DOSTAD104` | Oregon Slope Base Deep Profiler Dissolved Oxygen on its deep profiler vehicle (RS01SBPD-DP01A-06-DOSTAD104) |
| `RS01SBPS-PC01A-4A-DOSTAD103` | Oregon Slope Base Shallow Profiler Dissolved Oxygen on its 200 m platform (RS01SBPS-PC01A-4A-DOSTAD103) |
| `RS01SBPS-PC01A-4B-PHSENA102` | Oregon Slope Base Shallow Profiler pH Sensor on its 200 m platform (RS01SBPS-PC01A-4B-PHSENA102) |
| `RS01SBPS-PC01A-4C-FLORDD103` | Oregon Slope Base Shallow Profiler Fluorometer/Backscatter on its 200 m platform (RS01SBPS-PC01A-4C-FLORDD103) |
| `RS01SBPS-SF01A-2A-DOFSTA102` | Oregon Slope Base Shallow Profiler Dissolved Oxygen on its shallow profiler vehicle (RS01SBPS-SF01A-2A-DOFSTA102) |
| `RS01SBPS-SF01A-2D-PHSENA101` | Oregon Slope Base Shallow Profiler pH Sensor on its shallow profiler vehicle (RS01SBPS-SF01A-2D-PHSENA101) |
| `RS01SBPS-SF01A-3A-FLORTD101` | Oregon Slope Base Shallow Profiler Fluorometer on its shallow profiler vehicle (RS01SBPS-SF01A-3A-FLORTD101) |
| `RS01SBPS-SF01A-3B-OPTAAD101` | Oregon Slope Base Shallow Profiler Spectrophotometer (AC-S) on its shallow profiler vehicle (RS01SBPS-SF01A-3B-OPTAAD101) |
| `RS01SBPS-SF01A-3C-PARADA101` | Oregon Slope Base Shallow Profiler PAR Sensor on its shallow profiler vehicle (RS01SBPS-SF01A-3C-PARADA101) |
| `RS01SBPS-SF01A-3D-SPKIRA101` | Oregon Slope Base Shallow Profiler Spectral Irradiance on its shallow profiler vehicle (RS01SBPS-SF01A-3D-SPKIRA101) |
| `RS01SBPS-SF01A-4A-NUTNRA101` | Oregon Slope Base Shallow Profiler Nitrate Sensor on its shallow profiler vehicle (RS01SBPS-SF01A-4A-NUTNRA101) |
| `RS01SBPS-SF01A-4F-PCO2WA101` | Oregon Slope Base Shallow Profiler pCO2 Sensor on its shallow profiler vehicle (RS01SBPS-SF01A-4F-PCO2WA101) |
| `RS01SLBS-LJ01A-11-OPTAAC103` | Oregon Slope Base Seafloor Spectrophotometer (AC-S) (RS01SLBS-LJ01A-11-OPTAAC103) |
| `RS01SLBS-LJ01A-12-DOSTAD101` | Oregon Slope Base Seafloor Dissolved Oxygen (RS01SLBS-LJ01A-12-DOSTAD101) |
| `RS01SUM2-MJ01B-00-FLOBNC101` | Southern Hydrate Ridge Benthic CDOM Fluorometer (RS01SUM2-MJ01B-00-FLOBNC101) |
| `RS01SUM2-MJ01B-00-FLOBNM101` | Southern Hydrate Ridge Benthic Fluorometer (Multi-parameter) (RS01SUM2-MJ01B-00-FLOBNM101) |
