import type WritableTrackingBuffer from '../tracking-buffer/writable-tracking-buffer';
import { type ParameterData } from '../data-type';

export function getTemporal(): typeof Temporal {
  if (typeof globalThis.Temporal === 'undefined') {
    throw new TypeError('Temporal is required for SQL date/time values. Use Node.js 26+ or load temporal-polyfill/global before using temporal types.');
  }
  return globalThis.Temporal;
}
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
 */
export function writeTimeOfDay(buffer: WritableTrackingBuffer, value: TemporalValue, scale: number, useUTC: boolean): void {
  let timestamp = useUTC ?
    ((value.getUTCHours() * 60 + value.getUTCMinutes()) * 60 + value.getUTCSeconds()) * 1000 + value.getUTCMilliseconds() :
    ((value.getHours() * 60 + value.getMinutes()) * 60 + value.getSeconds()) * 1000 + value.getMilliseconds();

  timestamp = timestamp * Math.pow(10, scale - 3);
  timestamp += (value.nanosecondDelta != null ? value.nanosecondDelta : 0) * Math.pow(10, scale);
  timestamp = Math.round(timestamp);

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
}

export type TemporalType = 'Date' | 'Time' | 'DateTime2' | 'DateTimeOffset';
export type LegacyTemporalType = 'DateTime' | 'SmallDateTime';
type TemporalObject = Temporal.PlainDate | Temporal.PlainTime | Temporal.PlainDateTime | Temporal.ZonedDateTime;
const LAST_DAY = 3652058;

export function isTemporalType(name: string): boolean {
  return ['Date', 'Time', 'DateTime2', 'DateTimeOffset', 'DateTime', 'SmallDateTime', 'DateTimeN'].includes(name);
}

export function assertTemporalTdsVersion(tdsVersion: string): void {
  if (tdsVersion < '7_3_A') {
    throw new TypeError('Exact temporal values require TDS 7.3.A or later.');
  }
}

export function hasTemporalColumns(value: unknown): value is { columns: unknown[] } {
  if (typeof value !== 'object' || value === null || !('columns' in value) || !Array.isArray(value.columns)) {
    return false;
  }
  return value.columns.some((column: unknown) => {
    if (typeof column !== 'object' || column === null || !('type' in column)) {
      return false;
    }
    const type = column.type;
    return typeof type === 'object' && type !== null && 'name' in type &&
      typeof type.name === 'string' && isTemporalType(type.name);
  });
}

export function validateTemporalScale(scale: unknown): number {
  if (typeof scale !== 'number' || !Number.isInteger(scale) || scale < 0 || scale > 7) {
    throw new RangeError('Temporal scale must be an integer from 0 through 7.');
  }
  return scale;
}

function nanosecondsOfDay(value: Temporal.PlainTime | Temporal.PlainDateTime): number {
  return ((value.hour * 60 + value.minute) * 60 + value.second) * 1e9 +
    value.millisecond * 1e6 + value.microsecond * 1e3 + value.nanosecond;
}

function validateOffsetMinutes(minutes: number): void {
  if (!Number.isInteger(minutes) || minutes < -840 || minutes > 840) {
    throw new RangeError('Temporal offset must be whole minutes between -14:00 and +14:00.');
  }
}

export function resolveTemporal(name: string, value: unknown, scale?: number): ParameterData<TemporalObject | null> {
  if (name === 'DateTimeN') {
    throw new TypeError('DateTimeN is a result metadata type, not a supported temporal parameter type.');
  }
  if (name === 'DateTime' || name === 'SmallDateTime') {
    const parts = legacyTemporalParts(name, value);
    return { value: parts === null ? null : parts.value };
  }
  const Temporal = getTemporal();
  const resolvedScale = name === 'Date' ? undefined : validateTemporalScale(scale == null ? 7 : scale);
  if (value == null) {
    return name === 'Date' ? { value: null } : { value: null, scale: resolvedScale };
  }

  const constructor = name === 'Date' ? Temporal.PlainDate :
    name === 'Time' ? Temporal.PlainTime :
      name === 'DateTimeOffset' ? Temporal.ZonedDateTime : Temporal.PlainDateTime;
  if (!(value instanceof constructor)) {
    throw new TypeError(`${name} requires an instance of globalThis.Temporal.${constructor.name}, or null.`);
  }

  if (value instanceof Temporal.ZonedDateTime) {
    if (value.timeZoneId !== 'UTC' && !/^[+-]\d{2}:\d{2}$/.test(value.timeZoneId)) {
      throw new TypeError('DateTimeOffset requires a fixed-offset time zone, not a named zone.');
    }
    validateOffsetMinutes(value.offsetNanoseconds / 6e10);
    const utcYear = value.withTimeZone('UTC').withCalendar('iso8601').year;
    if (utcYear < 1 || utcYear > 9999) {
      throw new RangeError('Temporal UTC date must be between 0001-01-01 and 9999-12-31.');
    }
  }

  const local = value instanceof Temporal.ZonedDateTime ? value.toPlainDateTime() : value;
  if (local instanceof Temporal.PlainDate || local instanceof Temporal.PlainDateTime) {
    const year = local.withCalendar('iso8601').year;
    if (year < 1 || year > 9999) {
      throw new RangeError('Temporal date must be between 0001-01-01 and 9999-12-31.');
    }
  }

  if (local instanceof Temporal.PlainTime || local instanceof Temporal.PlainDateTime) {
    if (nanosecondsOfDay(local) % (10 ** (9 - resolvedScale!)) !== 0) {
      throw new RangeError('Temporal value has more fractional precision than its scale.');
    }
  }

  return name === 'Date' ? { value } : { value, scale: resolvedScale };
}

function legacyTemporalParts(name: LegacyTemporalType, value: unknown) {
  const Temporal = getTemporal();
  if (value == null) {
    return null;
  }
  if (!(value instanceof Temporal.PlainDateTime)) {
    throw new TypeError(`${name} requires an instance of globalThis.Temporal.PlainDateTime, or null.`);
  }
  let days = new Temporal.PlainDate(1900, 1, 1).until(value.toPlainDate().withCalendar('iso8601'), { largestUnit: 'day' }).days;
  // Round nanoseconds to 1/300 s with exact rational half-up arithmetic.
  const ticks = Number((BigInt(nanosecondsOfDay(value)) * 3n + 5_000_000n) / 10_000_000n);
  // Native smalldatetime conversion rounds datetime ticks to the nearest minute.
  let units = name === 'DateTime' ? ticks : Math.floor((ticks + 9000) / 18000);
  const unitsPerDay = name === 'DateTime' ? 25920000 : 1440;
  if (units === unitsPerDay) {
    days++;
    units = 0;
  }
  validateLegacyDays(name, days);
  return { value, days, units };
}

function validateLegacyDays(name: LegacyTemporalType, days: number): void {
  if (days < (name === 'DateTime' ? -53690 : 0) || days > (name === 'DateTime' ? 2958463 : 65535)) {
    throw new RangeError(`${name} is out of range after rounding.`);
  }
}

export function writeLegacyTemporal(buffer: WritableTrackingBuffer, parameter: ParameterData, name: LegacyTemporalType): void {
  const parts = legacyTemporalParts(name, parameter.value);
  if (parts === null) {
    buffer.writeUInt8(0);
    return;
  }
  if (name === 'DateTime') {
    buffer.writeUInt8(8);
    buffer.writeInt32LE(parts.days);
    buffer.writeUInt32LE(parts.units);
  } else {
    buffer.writeUInt8(4);
    buffer.writeUInt16LE(parts.days);
    buffer.writeUInt16LE(parts.units);
  }
}

export function legacyDateTimeFromUnits(name: LegacyTemporalType, days: number, units: number): Temporal.PlainDateTime {
  validateLegacyDays(name, days);
  if (units >= (name === 'DateTime' ? 25920000 : 1440)) {
    throw new RangeError(`Invalid ${name} time of day.`);
  }
  // Convert 1/300-second ticks to the nearest 100 ns for rebinding as datetime2(7).
  const time = name === 'DateTime' ? timeFromUnits(Math.round(units * 100000 / 3), 7) : timeFromUnits(units * 60, 0);
  const Temporal = getTemporal();
  return new Temporal.PlainDate(1900, 1, 1).add({ days }).toPlainDateTime(time);
}

export function writeTemporal(buffer: WritableTrackingBuffer, parameter: ParameterData, name: TemporalType): void {
  const { value, scale } = resolveTemporal(name, parameter.value, parameter.scale);
  if (value === null) {
    buffer.writeUInt8(0);
    return;
  }

  const timeBytes = name === 'Date' ? 0 : timeLength(scale);
  const data = Buffer.alloc(timeBytes + (name === 'Time' ? 0 : 3) + (name === 'DateTimeOffset' ? 2 : 0));
  // TDS carries the UTC fields followed by the signed, stored offset.
  const fields = value instanceof Temporal.ZonedDateTime ? value.withTimeZone('UTC').toPlainDateTime() : value;
  if (fields instanceof Temporal.PlainTime || fields instanceof Temporal.PlainDateTime) {
    data.writeUIntLE(nanosecondsOfDay(fields) / (10 ** (9 - scale!)), 0, timeBytes);
  }
  if (fields instanceof Temporal.PlainDate || fields instanceof Temporal.PlainDateTime) {
    const date = fields instanceof Temporal.PlainDateTime ? fields.toPlainDate() : fields;
    data.writeUIntLE(new Temporal.PlainDate(1, 1, 1).until(date.withCalendar('iso8601'), { largestUnit: 'day' }).days, timeBytes, 3);
  }
  if (value instanceof Temporal.ZonedDateTime) {
    data.writeInt16LE(value.offsetNanoseconds / 6e10, timeBytes + 3);
  }

  buffer.writeUInt8(data.length);
  buffer.writeBuffer(data);
}

export function dateFromDays(days: number): Temporal.PlainDate {
  if (!Number.isInteger(days) || days < 0 || days > LAST_DAY) {
    throw new RangeError('Invalid temporal day count.');
  }
  const Temporal = getTemporal();
  return new Temporal.PlainDate(1, 1, 1).add({ days });
}

export function timeFromUnits(units: number, scale: number): Temporal.PlainTime {
  if (!Number.isSafeInteger(units) || units < 0 || units >= 86400 * (10 ** scale)) {
    throw new RangeError('Invalid temporal time of day.');
  }
  let nanos = units * (10 ** (9 - scale));
  const hour = Math.floor(nanos / 3.6e12);
  nanos %= 3.6e12;
  const minute = Math.floor(nanos / 6e10);
  nanos %= 6e10;
  const second = Math.floor(nanos / 1e9);
  nanos %= 1e9;
  const Temporal = getTemporal();
  return new Temporal.PlainTime(hour, minute, second, Math.floor(nanos / 1e6), Math.floor(nanos / 1e3) % 1000, nanos % 1000);
}

export function dateTimeOffsetFromUTC(utc: Temporal.PlainDateTime, minutes: number, scale: number): Temporal.ZonedDateTime {
  validateOffsetMinutes(minutes);
  const absolute = Math.abs(minutes);
  const zone = `${minutes < 0 ? '-' : '+'}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}`;
  const value = utc.toZonedDateTime('UTC').withTimeZone(zone);
  resolveTemporal('DateTimeOffset', value, scale);
  return value;
}
