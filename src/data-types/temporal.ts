import type WritableTrackingBuffer from '../tracking-buffer/writable-tracking-buffer';

const MILLISECONDS_PER_DAY = 86_400_000;

/**
 * The number of days from 1970-01-01 to the given date in the proleptic
 * Gregorian calendar. `month` is 1-based.
 *
 * Uses `setUTCFullYear` rather than `Date.UTC`, because `Date.UTC` maps
 * years 0-99 to 1900-1999.
 */
export function epochDay(year: number, month: number, day: number): number {
  const date = new Date(0);
  const time = date.setUTCFullYear(year, month - 1, day);
  if (Number.isNaN(time)) {
    throw new TypeError('Invalid date.');
  }
  return time / MILLISECONDS_PER_DAY;
}

const YEAR_ONE = epochDay(1, 1, 1);

/**
 * A `Date` that may carry the sub-millisecond part of a `time`, `datetime2`
 * or `datetimeoffset` value, as the value parser produces it.
 */
export interface TemporalValue extends Date {
  nanosecondDelta?: number;
}

/**
 * The number of days from 0001-01-01 to the calendar date of `value`.
 */
export function daysSinceYearOne(value: Date, useUTC: boolean): number {
  const days = useUTC ?
    epochDay(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate()) :
    epochDay(value.getFullYear(), value.getMonth() + 1, value.getDate());

  return days - YEAR_ONE;
}

/**
 * The length in bytes of a `time` value at `scale`, as it prefixes the
 * value and pads out the lengths of `datetime2` and `datetimeoffset`.
 */
export function timeLength(scale: number | undefined): number {
  switch (scale) {
    case 0:
    case 1:
    case 2:
      return 3;
    case 3:
    case 4:
      return 4;
    case 5:
    case 6:
    case 7:
      return 5;
    default:
      throw new Error('invalid scale');
  }
}

/**
 * Writes the time of day of `value` as the number of 10^-scale second
 * intervals since midnight, in `timeLength(scale)` bytes.
 *
 * Rounding can push a value just before midnight up to exactly 24:00:00,
 * which is not a valid time of day. When `clampToDay` is set (for `time`,
 * which has no date to carry into) the result is clamped to the last
 * interval of the day, matching how SQL Server casts such a value.
 * Otherwise 00:00:00 is written and the caller must add the returned
 * number of days to the date part.
 */
export function writeTimeOfDay(buffer: WritableTrackingBuffer, value: TemporalValue, scale: number, useUTC: boolean, clampToDay = false): number {
  let timestamp = useUTC ?
    ((value.getUTCHours() * 60 + value.getUTCMinutes()) * 60 + value.getUTCSeconds()) * 1000 + value.getUTCMilliseconds() :
    ((value.getHours() * 60 + value.getMinutes()) * 60 + value.getSeconds()) * 1000 + value.getMilliseconds();

  timestamp = timestamp * Math.pow(10, scale - 3);
  timestamp += (value.nanosecondDelta != null ? value.nanosecondDelta : 0) * Math.pow(10, scale);
  timestamp = Math.round(timestamp);

  const intervalsPerDay = 86_400 * Math.pow(10, scale);
  let dayOffset = 0;
  if (timestamp >= intervalsPerDay) {
    if (clampToDay) {
      timestamp = intervalsPerDay - 1;
    } else {
      dayOffset = Math.floor(timestamp / intervalsPerDay);
      timestamp -= dayOffset * intervalsPerDay;
    }
  }

  switch (scale) {
    case 0:
    case 1:
    case 2:
      buffer.writeUInt24LE(timestamp);
      break;
    case 3:
    case 4:
      buffer.writeUInt32LE(timestamp);
      break;
    case 5:
    case 6:
    case 7:
      buffer.writeUInt40LE(timestamp);
  }

  return dayOffset;
}
