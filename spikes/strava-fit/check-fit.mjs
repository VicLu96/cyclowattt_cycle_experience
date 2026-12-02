// Spike 4: decode FIT files with an independent MIT parser (strict CRC check) and print what Strava will read.
// Usage: node strava-fit/check-fit.mjs file1.fit [file2.fit ...]
import { readFileSync } from 'node:fs';
import FitParser from 'fit-file-parser';

for (const file of process.argv.slice(2)) {
  const parser = new FitParser({ force: false, mode: 'list', speedUnit: 'km/h', lengthUnit: 'km', elapsedRecordField: true });
  try {
    const data = await parser.parseAsync(readFileSync(file));
    const s = data.sessions?.[0] ?? {};
    const recs = data.records ?? [];
    const withPos = recs.filter((r) => r.position_lat != null).length;
    console.log(`${file}: OK`);
    console.log(`  file_id: ${JSON.stringify(data.file_ids?.[0] ?? data.file_id ?? {})}`);
    console.log(`  session: sport=${s.sport} sub_sport=${s.sub_sport} distance=${s.total_distance} km time=${s.total_timer_time} s avg_power=${s.avg_power} W avg_hr=${s.avg_heart_rate} avg_cad=${s.avg_cadence}`);
    console.log(`  records: ${recs.length}, with position: ${withPos}, laps: ${data.laps?.length}, activity: ${data.activity ? 'yes' : 'no'}`);
    const r = recs[Math.floor(recs.length / 2)] ?? {};
    console.log(`  middle record: speed=${r.speed} km/h power=${r.power} W cadence=${r.cadence} hr=${r.heart_rate} alt=${r.altitude} lat=${r.position_lat} lon=${r.position_long}`);
  } catch (e) {
    console.log(`${file}: FAILED — ${e.message ?? e}`);
    process.exitCode = 1;
  }
}
