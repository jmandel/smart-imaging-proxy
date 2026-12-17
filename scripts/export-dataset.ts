import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  buildDatasetPackage,
  buildZip,
  DATASET_NAME,
} from "../src/dataset-export";

const args = process.argv.slice(2);
let outRoot = resolve(import.meta.dir, "../dist");
let includeArt = false;

for (let i = 0; i < args.length; i++) {
  if (args[i] === "--include-art") includeArt = true;
  else if (args[i] === "--out" && args[i + 1]) {
    outRoot = resolve(args[++i]);
  } else if (args[i] === "--help" || args[i] === "-h") {
    console.log(
      "Usage: bun run export-dataset [--out <dir>] [--include-art]\n" +
        `Writes unpacked ${DATASET_NAME}/ and ${DATASET_NAME}.zip to <dir> (default: ./dist).`,
    );
    process.exit(0);
  }
}

const pkg = buildDatasetPackage({ includeArt });
const unpackedDir = join(outRoot, DATASET_NAME);
const zipPath = join(outRoot, DATASET_NAME + ".zip");

rmSync(unpackedDir, { recursive: true, force: true });
mkdirSync(outRoot, { recursive: true });

for (const file of pkg.files) {
  const dest = join(outRoot, file.path);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, file.content);
}

const zip = buildZip(pkg.files);
writeFileSync(zipPath, zip);

const dcmCount = pkg.files.filter((f) => f.path.endsWith(".dcm")).length;
const fhirCount = pkg.files.filter((f) => f.path.includes("/fhir/")).length;
console.log(
  JSON.stringify(
    {
      dataset: pkg.name,
      version: pkg.version,
      includeArt,
      unpackedDir,
      zipPath,
      zipBytes: zip.length,
      dicomFiles: dcmCount,
      fhirBundles: fhirCount,
      studies: pkg.manifest.studies.length,
    },
    null,
    2,
  ),
);
