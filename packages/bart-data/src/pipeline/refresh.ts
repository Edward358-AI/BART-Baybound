/**
 * GTFS refresh pipeline: download (or read) BART's static GTFS zip, transform
 * it, validate every output against the schemas, and write generated/*.json.
 *
 *   pnpm --filter @baybound/bart-data refresh              # download from BART
 *   pnpm --filter @baybound/bart-data refresh -- --from-file path/to/google_transit_<dates>_v<NN>.zip
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  fareTableSchema,
  lineSchema,
  metaSchema,
  shapesSchema,
  stationSchema,
  timetableSchema,
  transferRuleSchema,
} from "../schemas";
import { readGtfsZip } from "./gtfs";
import { transformGtfs } from "./transform";

const GTFS_URL = "https://www.bart.gov/dev/schedules/google_transit.zip";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const fromFile = argValue(args, "--from-file");
  const url = argValue(args, "--url") ?? GTFS_URL;
  const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const outDir = argValue(args, "--out") ?? join(packageRoot, "generated");

  let zipBytes: Uint8Array;
  let sourceUrl: string;
  // BART's permalink redirects to a dated file such as google_transit_20260810-20270108_v04.zip.
  // That name is the only thing that tells revisions apart, so keep the local copy's name too.
  let sourceFile: string;
  if (fromFile) {
    zipBytes = new Uint8Array(readFileSync(fromFile));
    sourceUrl = url; // data still originates from BART's feed
    sourceFile = basename(fromFile);
    console.log(`Read ${zipBytes.length.toLocaleString()} bytes from ${fromFile}`);
  } else {
    console.log(`Downloading ${url} ...`);
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Download failed: HTTP ${response.status}`);
    }
    zipBytes = new Uint8Array(await response.arrayBuffer());
    sourceUrl = url;
    sourceFile = basename(new URL(response.url).pathname);
    console.log(`Downloaded ${zipBytes.length.toLocaleString()} bytes`);
  }

  const zipSha256 = createHash("sha256").update(zipBytes).digest("hex");
  const feed = readGtfsZip(zipBytes);
  const data = transformGtfs(feed, {
    fetchedAt: new Date().toISOString(),
    sourceUrl,
    sourceFile,
    zipSha256,
  });

  // Validate before writing so a broken feed can never land in generated/.
  stationSchema.array().parse(data.stations);
  lineSchema.array().parse(data.lines);
  timetableSchema.parse(data.timetable);
  fareTableSchema.parse(data.fares);
  shapesSchema.parse(data.shapes);
  transferRuleSchema.array().parse(data.transfers);
  metaSchema.parse(data.meta);

  mkdirSync(outDir, { recursive: true });
  // Human-reviewed files get indentation; the two bulk files stay minified.
  write(outDir, "stations.json", data.stations, 2);
  write(outDir, "lines.json", data.lines, 2);
  write(outDir, "fares.json", data.fares, 2);
  write(outDir, "transfers.json", data.transfers, 2);
  write(outDir, "meta.json", data.meta, 2);
  write(outDir, "timetable.json", data.timetable);
  write(outDir, "shapes.json", data.shapes);

  const c = data.meta.counts;
  console.log(
    [
      "",
      `${data.meta.sourceFile} (service ${data.meta.calendarStartDate}–${data.meta.calendarEndDate})`,
      `  stations     ${c.stations} (${c.platforms} platforms, ${c.entrances} entrances)`,
      `  lines        ${c.lines}`,
      `  services     ${c.services}`,
      `  trips        ${c.trips} (${c.stopTimes.toLocaleString()} stop times)`,
      `  shape points ${c.shapePoints.toLocaleString()}`,
      `  fare pairs   ${c.fareOdPairs}`,
      `  transfers    ${c.transfers}`,
      "",
      `Wrote generated data to ${outDir}`,
    ].join("\n"),
  );
}

function argValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index === -1) return undefined;
  const value = args[index + 1];
  if (!value) throw new Error(`${flag} requires a value`);
  return value;
}

function write(dir: string, name: string, value: unknown, indent?: number): void {
  const json = JSON.stringify(value, null, indent) + "\n";
  writeFileSync(join(dir, name), json, "utf8");
  console.log(`  ${name.padEnd(16)} ${(json.length / 1024).toFixed(0).padStart(6)} KB`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
