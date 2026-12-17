# Synthetic imaging studies

Sam Example (DICOM MRN SEXAMPLE01) has four studies. Robin is the authorized empty case. All pixels, findings and people are fictional. The anatomy and acquisition models are illustrative, especially the skull base, small airways and projection geometry. Use these files for software testing only.

| Accession | Study | Series and representative images | Instances |
| --- | --- | --- | --- |
| SYNSAM2024 | Noncontrast chest CT | Right lung nodule on axial 21 and coronal 9 | 31 + 11 |
| SYNMR2025 | Noncontrast brain MRI | Matching T1 and T2 planes, including axial 12 | 21 + 21 |
| SYNSAM2025 | Chest radiograph, May 6 | PA projection with right pleural effusion | 1 |
| SYNXR202506 | Chest radiograph, June 10 | PA follow-up showing resolution | 1 |

The first three presets release all four studies to Sam and the approved service. Mixed serves CT and MRI on the primary imaging server and both radiographs on the secondary server. The guardian sees CT only. The old 2021 study is withheld. The public archive example has its own identifiers and uses a representative CT slice.

Each clinical DiagnosticReport uses the corresponding ImagingStudy acquisition date, accession identifier with its assigning system, and Study Instance UID. The report's presentedForm contains UTF-8 plain text. App users need patient/DiagnosticReport.rs to search reports. The backend imaging grant does not include reports.

## Rebuild

Run `python scripts/render_samples.py` from the project root with NumPy, SciPy and Pillow installed. The server uses the checked-in pixel stacks directly. No Python packages are required at runtime. Changing image content requires new study IDs for regenerated DICOM UIDs.

- The CT samples a 3D thorax with branching vessels and airways. Both planes share the same 1 mm source volume. The 380 × 380 axial slices are sampled every 9 mm. Coronal planes are sampled every 10 mm. Stored values use a rescale intercept of −1024 HU.
- The MRI samples a deformed tissue model at 320 × 320 with 0.75 mm in-plane pixels and 7 mm spacing. The pulse sequence controls tissue contrast.
- The 1024 × 1024 chest radiographs use procedural attenuation layers and a projected vessel tree. Each image covers a 360 mm field.

[fixtures.ts](../src/fixtures.ts) wraps each plane as an Explicit VR Little Endian Part 10 file with unsigned 16-bit MONOCHROME2 pixels. The [study catalog](studies.json) supplies the inventory and report narratives. Patient metadata and the DICOM writer derive from the [SMART Imaging proxy demo](https://github.com/jmandel/smart-imaging-proxy/tree/93e68b887588d72496ed7b83940187858180827a) under the included Apache 2.0 license.

## Section Studies

The shared demo includes Art Example (art-example, DICOM MRN AEXAMPLE01). These test patterns come from [Section Studies](https://github.com/jmandel/le3d/tree/b6c99d3). Art has independent accessions, study identifiers and reports. Patient grants distinguish Art and Sam. Demo backend clients may request either. The RGB stack stores 320 interleaved RGB Secondary Capture instances ordered by increasing Z.

The compressed files contain consecutive length-prefixed Part 10 instances in manifest order. Each length is a little-endian 32-bit unsigned integer. To reproduce, check out le3d revision b6c99d3 in ../le3d, run bun install in both projects, then run `bun scripts/art-samples.js` here. The reference server uses only the checked-in fixtures at runtime. Change the study IDs when replacing pixel content so new images get new identifiers.
