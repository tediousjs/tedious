import Parser, { type ParserOptions } from './token/stream-parser';
import { type Metadata, readCollation } from './metadata-parser';
import { type Collation } from './collation';
import { type DataType, TYPE } from './data-type';
import { dateFromDays, dateTimeOffsetFromUTC, isTemporalType, legacyDateTimeFromUnits, timeFromUnits, timeLength, validateTemporalScale, type TemporalType, type LegacyTemporalType } from './data-types/temporal';
import { decodeVector } from './data-types/vector';

import iconv from 'iconv-lite';
import { bufferToLowerCaseGuid, bufferToUpperCaseGuid } from './guid-parser';
import { NotEnoughDataError, Result, readBigInt64LE, readBigUInt64LE, readDoubleLE, readFloatLE, readInt16LE, readInt32LE, readUInt16LE, readUInt32LE, readUInt8, readUInt24LE, readUInt40LE, readUNumeric64LE, readUNumeric96LE, readUNumeric128LE } from './token/helpers';

const NULL = (1 << 16) - 1;
const MAX = (1 << 16) - 1;
const THREE_AND_A_THIRD = 3 + (1 / 3);
const MONEY_DIVISOR = 10000;
const PLP_NULL = 0xFFFFFFFFFFFFFFFFn;
const UNKNOWN_PLP_LEN = 0xFFFFFFFFFFFFFFFEn;
const DEFAULT_ENCODING = 'utf8';

interface ValueResult extends Result<unknown> {
  variantMetadata?: Metadata['variantMetadata'];
}

function readTinyInt(buf: Buffer, offset: number): Result<number> {
  return readUInt8(buf, offset);
}

function readSmallInt(buf: Buffer, offset: number): Result<number> {
  return readInt16LE(buf, offset);
}

function readInt(buf: Buffer, offset: number): Result<number> {
  return readInt32LE(buf, offset);
}

function readBigInt(buf: Buffer, offset: number): Result<string> {
  let value;
  ({ offset, value } = readBigInt64LE(buf, offset));

  return new Result(value.toString(), offset);
}

function readReal(buf: Buffer, offset: number): Result<number> {
  return readFloatLE(buf, offset);
}

function readFloat(buf: Buffer, offset: number): Result<number> {
  return readDoubleLE(buf, offset);
}

function readSmallMoney(buf: Buffer, offset: number): Result<number> {
  let value;
  ({ offset, value } = readInt32LE(buf, offset));

  return new Result(value / MONEY_DIVISOR, offset);
}

function readMoney(buf: Buffer, offset: number): Result<number> {
  let high;
  ({ offset, value: high } = readInt32LE(buf, offset));

  let low;
  ({ offset, value: low } = readUInt32LE(buf, offset));

  return new Result((low + (0x100000000 * high)) / MONEY_DIVISOR, offset);
}

function readBit(buf: Buffer, offset: number): Result<boolean> {
  let value;
  ({ offset, value } = readUInt8(buf, offset));

  return new Result(!!value, offset);
}

function validateValueMetadata(metadata: Metadata, options: ParserOptions): void {
  if (!options.useTemporal) {
    return;
  }

  const type = metadata.type;
  if (metadata.cryptoMetadata && (isTemporalType(type.name) || isTemporalType(metadata.cryptoMetadata.baseTypeInfo?.type.name ?? ''))) {
    throw new TypeError('Encrypted temporal results are not supported.');
  }
  if (type.name === 'Time' || type.name === 'DateTime2' || type.name === 'DateTimeOffset') {
    validateTemporalScale(metadata.scale);
  } else if (type.name === 'DateTimeN' && metadata.dataLength !== 4 && metadata.dataLength !== 8) {
    throw new RangeError('Invalid DateTimeN metadata length.');
  }
}

function readValue(buf: Buffer, offset: number, metadata: Metadata, options: ParserOptions): ValueResult {
  validateValueMetadata(metadata, options);
  const type = metadata.type;

  switch (type.name) {
    case 'Null':
      return new Result(null, offset);

    case 'TinyInt': {
      return readTinyInt(buf, offset);
    }

    case 'SmallInt': {
      return readSmallInt(buf, offset);
    }

    case 'Int': {
      return readInt(buf, offset);
    }

    case 'BigInt': {
      return readBigInt(buf, offset);
    }

    case 'IntN': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt8(buf, offset));

      switch (dataLength) {
        case 0:
          return new Result(null, offset);

        case 1:
          return readTinyInt(buf, offset);
        case 2:
          return readSmallInt(buf, offset);
        case 4:
          return readInt(buf, offset);
        case 8:
          return readBigInt(buf, offset);

        default:
          throw new Error('Unsupported dataLength ' + dataLength + ' for IntN');
      }
    }

    case 'Real': {
      return readReal(buf, offset);
    }

    case 'Float': {
      return readFloat(buf, offset);
    }

    case 'FloatN': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt8(buf, offset));

      switch (dataLength) {
        case 0:
          return new Result(null, offset);

        case 4:
          return readReal(buf, offset);
        case 8:
          return readFloat(buf, offset);

        default:
          throw new Error('Unsupported dataLength ' + dataLength + ' for FloatN');
      }
    }

    case 'SmallMoney': {
      return readSmallMoney(buf, offset);
    }

    case 'Money':
      return readMoney(buf, offset);

    case 'MoneyN': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt8(buf, offset));

      switch (dataLength) {
        case 0:
          return new Result(null, offset);

        case 4:
          return readSmallMoney(buf, offset);
        case 8:
          return readMoney(buf, offset);

        default:
          throw new Error('Unsupported dataLength ' + dataLength + ' for MoneyN');
      }
    }

    case 'Bit': {
      return readBit(buf, offset);
    }

    case 'BitN': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt8(buf, offset));

      switch (dataLength) {
        case 0:
          return new Result(null, offset);

        case 1:
          return readBit(buf, offset);

        default:
          throw new Error('Unsupported dataLength ' + dataLength + ' for BitN');
      }
    }

    case 'VarChar':
    case 'Char': {
      const codepage = metadata.collation!.codepage!;

      let dataLength;
      ({ offset, value: dataLength } = readUInt16LE(buf, offset));

      if (dataLength === NULL) {
        return new Result(null, offset);
      }

      return readChars(buf, offset, dataLength, codepage);
    }

    case 'NVarChar':
    case 'NChar': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt16LE(buf, offset));

      if (dataLength === NULL) {
        return new Result(null, offset);
      }

      return readNChars(buf, offset, dataLength);
    }

    case 'VarBinary':
    case 'Binary': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt16LE(buf, offset));

      if (dataLength === NULL) {
        return new Result(null, offset);
      }

      return readBinary(buf, offset, dataLength);
    }

    case 'Text': {
      let textPointerLength;
      ({ offset, value: textPointerLength } = readUInt8(buf, offset));

      if (textPointerLength === 0) {
        return new Result(null, offset);
      }

      // Textpointer
      ({ offset } = readBinary(buf, offset, textPointerLength));

      // Timestamp
      ({ offset } = readBinary(buf, offset, 8));

      let dataLength;
      ({ offset, value: dataLength } = readUInt32LE(buf, offset));

      return readChars(buf, offset, dataLength, metadata.collation!.codepage!);
    }

    case 'NText': {
      let textPointerLength;
      ({ offset, value: textPointerLength } = readUInt8(buf, offset));

      if (textPointerLength === 0) {
        return new Result(null, offset);
      }

      // Textpointer
      ({ offset } = readBinary(buf, offset, textPointerLength));

      // Timestamp
      ({ offset } = readBinary(buf, offset, 8));

      let dataLength;
      ({ offset, value: dataLength } = readUInt32LE(buf, offset));

      return readNChars(buf, offset, dataLength);
    }

    case 'Image': {
      let textPointerLength;
      ({ offset, value: textPointerLength } = readUInt8(buf, offset));

      if (textPointerLength === 0) {
        return new Result(null, offset);
      }

      // Textpointer
      ({ offset } = readBinary(buf, offset, textPointerLength));

      // Timestamp
      ({ offset } = readBinary(buf, offset, 8));

      let dataLength;
      ({ offset, value: dataLength } = readUInt32LE(buf, offset));

      return readBinary(buf, offset, dataLength);
    }

    case 'SmallDateTime': {
      if (options.useTemporal) {
        return readLegacyTemporal(buf, offset, 'SmallDateTime');
      }
      return readSmallDateTime(buf, offset, options.useUTC);
    }

    case 'DateTime': {
      if (options.useTemporal) {
        return readLegacyTemporal(buf, offset, 'DateTime');
      }
      return readDateTime(buf, offset, options.useUTC);
    }

    case 'DateTimeN': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt8(buf, offset));

      if (options.useTemporal) {
        if (dataLength === 0) return new Result(null, offset);
        if (dataLength !== metadata.dataLength) {
          throw new RangeError('DateTimeN value length does not match its metadata.');
        }
        return readLegacyTemporal(buf, offset, dataLength === 4 ? 'SmallDateTime' : 'DateTime');
      }

      switch (dataLength) {
        case 0:
          return new Result(null, offset);

        case 4:
          return readSmallDateTime(buf, offset, options.useUTC);
        case 8:
          return readDateTime(buf, offset, options.useUTC);

        default:
          throw new Error('Unsupported dataLength ' + dataLength + ' for DateTimeN');
      }
    }

    case 'Time': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt8(buf, offset));

      if (options.useTemporal) {
        return readTemporal(buf, offset, dataLength, 'Time', metadata.scale);
      }

      if (dataLength === 0) {
        return new Result(null, offset);
      }

      return readTime(buf, offset, dataLength, metadata.scale!, options.useUTC);
    }

    case 'Date': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt8(buf, offset));

      if (options.useTemporal) {
        return readTemporal(buf, offset, dataLength, 'Date');
      }

      if (dataLength === 0) {
        return new Result(null, offset);
      }

      return readDate(buf, offset, options.useUTC);
    }

    case 'DateTime2': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt8(buf, offset));

      if (options.useTemporal) {
        return readTemporal(buf, offset, dataLength, 'DateTime2', metadata.scale);
      }

      if (dataLength === 0) {
        return new Result(null, offset);
      }

      return readDateTime2(buf, offset, dataLength, metadata.scale!, options.useUTC);
    }

    case 'DateTimeOffset': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt8(buf, offset));

      if (options.useTemporal) {
        return readTemporal(buf, offset, dataLength, 'DateTimeOffset', metadata.scale);
      }

      if (dataLength === 0) {
        return new Result(null, offset);
      }

      return readDateTimeOffset(buf, offset, dataLength, metadata.scale!);
    }
    case 'NumericN':
    case 'DecimalN': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt8(buf, offset));

      if (dataLength === 0) {
        return new Result(null, offset);
      }

      return readNumeric(buf, offset, dataLength, metadata.precision!, metadata.scale!);
    }

    case 'UniqueIdentifier': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt8(buf, offset));

      switch (dataLength) {
        case 0:
          return new Result(null, offset);

        case 0x10:
          return readUniqueIdentifier(buf, offset, options);

        default:
          throw new Error(`Unsupported guid size ${dataLength! - 1}`);
      }
    }

    case 'Variant': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt32LE(buf, offset));

      if (dataLength === 0) {
        return new Result(null, offset);
      }

      if (dataLength > VARIANT_MAX_LENGTH) {
        throw new Error(`Invalid sql_variant value: data length of ${dataLength} bytes exceeds the maximum length of ${VARIANT_MAX_LENGTH} bytes.`);
      }

      return readVariant(buf, offset, options, dataLength);
    }

    case 'Vector': {
      let dataLength;
      ({ offset, value: dataLength } = readUInt16LE(buf, offset));

      if (dataLength === NULL) {
        return new Result(null, offset);
      }

      let data;
      ({ offset, value: data } = readBinary(buf, offset, dataLength));

      if (metadata.baseType === undefined) {
        throw new Error('Invalid vector metadata: the base type is missing');
      }

      return new Result(decodeVector(data, metadata.baseType), offset);
    }

    default: {
      throw new Error('Invalid type!');
    }
  }
}

function isPLPStream(metadata: Metadata) {
  switch (metadata.type.name) {
    case 'VarChar':
    case 'NVarChar':
    case 'VarBinary': {
      return metadata.dataLength === MAX;
    }

    case 'Xml': {
      return true;
    }

    case 'UDT': {
      return true;
    }
  }
}

function readUniqueIdentifier(buf: Buffer, offset: number, options: ParserOptions): Result<string> {
  let data;
  ({ value: data, offset } = readBinary(buf, offset, 0x10));

  return new Result(options.lowerCaseGuids ? bufferToLowerCaseGuid(data) : bufferToUpperCaseGuid(data), offset);
}

function readNumeric(buf: Buffer, offset: number, dataLength: number, _precision: number, scale: number): Result<number> {
  let sign;
  ({ offset, value: sign } = readUInt8(buf, offset));

  sign = sign === 1 ? 1 : -1;

  let value;
  if (dataLength === 5) {
    ({ offset, value } = readUInt32LE(buf, offset));
  } else if (dataLength === 9) {
    ({ offset, value } = readUNumeric64LE(buf, offset));
  } else if (dataLength === 13) {
    ({ offset, value } = readUNumeric96LE(buf, offset));
  } else if (dataLength === 17) {
    ({ offset, value } = readUNumeric128LE(buf, offset));
  } else {
    throw new Error(`Unsupported numeric dataLength ${dataLength}`);
  }

  return new Result((value * sign) / Math.pow(10, scale), offset);
}

// The maximum length of a `sql_variant` value, including its base type and
// properties.
const VARIANT_MAX_LENGTH = 8016;

interface VariantProperties {
  precision?: number;
  scale?: number;
  collation?: Collation;
}

function readVariant(buf: Buffer, offset: number, options: ParserOptions, dataLength: number): ValueResult {
  // Every value starts with its base type and property byte count.
  if (dataLength < 2) {
    throw new Error(`Invalid sql_variant value: data length of ${dataLength} bytes is too short.`);
  }

  // The value must end exactly where its length prefix says it does,
  // otherwise the parser would get out of sync with the data stream.
  const end = offset + dataLength;

  let baseType;
  ({ value: baseType, offset } = readUInt8(buf, offset));

  const type = TYPE[baseType];
  if (type === undefined) {
    throw new Error(`Invalid sql_variant value: unsupported base type 0x${baseType.toString(16)}.`);
  }

  let propBytes;
  ({ value: propBytes, offset } = readUInt8(buf, offset));

  if (offset + propBytes > end) {
    throw new Error(`Invalid sql_variant value: ${propBytes} property bytes exceed the data length of ${dataLength} bytes.`);
  }

  let props;
  ({ value: props, offset } = readVariantProperties(buf, offset, type, propBytes));

  const result: ValueResult = readVariantValue(buf, offset, end - offset, type, props, options);
  if (result.offset !== end) {
    throw new Error(`Invalid sql_variant value: the ${type.name} value does not match its data length of ${dataLength} bytes.`);
  }

  if (options.useTemporal && isTemporalType(type.name)) {
    result.variantMetadata = { type, scale: props.scale };
  }

  return result;
}

/**
 * Reads the type-specific properties that precede a `sql_variant` value.
 */
function readVariantProperties(buf: Buffer, offset: number, type: DataType, propBytes: number): Result<VariantProperties> {
  switch (type.name) {
    case 'Time':
    case 'DateTime2':
    case 'DateTimeOffset': {
      if (propBytes !== 1) {
        throw new Error(`Invalid sql_variant value: property byte count of ${propBytes} does not match the 1 expected for base type ${type.name}.`);
      }

      let scale;
      ({ value: scale, offset } = readUInt8(buf, offset));

      return new Result({ scale }, offset);
    }

    case 'NumericN':
    case 'DecimalN': {
      if (propBytes !== 2) {
        throw new Error(`Invalid sql_variant value: property byte count of ${propBytes} does not match the 2 expected for base type ${type.name}.`);
      }

      let precision;
      ({ value: precision, offset } = readUInt8(buf, offset));

      let scale;
      ({ value: scale, offset } = readUInt8(buf, offset));

      return new Result({ precision, scale }, offset);
    }

    case 'VarBinary':
    case 'Binary': {
      if (propBytes !== 2) {
        throw new Error(`Invalid sql_variant value: property byte count of ${propBytes} does not match the 2 expected for base type ${type.name}.`);
      }

      // The maximum length of the original column, not needed to read the value.
      ({ offset } = readUInt16LE(buf, offset));

      return new Result({}, offset);
    }

    case 'VarChar':
    case 'Char':
    case 'NVarChar':
    case 'NChar': {
      if (propBytes !== 7) {
        throw new Error(`Invalid sql_variant value: property byte count of ${propBytes} does not match the 7 expected for base type ${type.name}.`);
      }

      // The maximum length of the original column, not needed to read the value.
      ({ offset } = readUInt16LE(buf, offset));

      let collation;
      ({ value: collation, offset } = readCollation(buf, offset));

      return new Result({ collation }, offset);
    }

    default:
      if (propBytes !== 0) {
        throw new Error(`Invalid sql_variant value: property byte count of ${propBytes} does not match the 0 expected for base type ${type.name}.`);
      }

      return new Result({}, offset);
  }
}

function readVariantValue(buf: Buffer, offset: number, dataLength: number, type: DataType, props: VariantProperties, options: ParserOptions): Result<unknown> {
  switch (type.name) {
    case 'UniqueIdentifier':
      return readUniqueIdentifier(buf, offset, options);

    case 'Bit':
      return readBit(buf, offset);

    case 'TinyInt':
      return readTinyInt(buf, offset);

    case 'SmallInt':
      return readSmallInt(buf, offset);

    case 'Int':
      return readInt(buf, offset);

    case 'BigInt':
      return readBigInt(buf, offset);

    case 'SmallDateTime':
      return options.useTemporal ? readLegacyTemporal(buf, offset, 'SmallDateTime') : readSmallDateTime(buf, offset, options.useUTC);

    case 'DateTime':
      return options.useTemporal ? readLegacyTemporal(buf, offset, 'DateTime') : readDateTime(buf, offset, options.useUTC);

    case 'Real':
      return readReal(buf, offset);

    case 'Float':
      return readFloat(buf, offset);

    case 'SmallMoney':
      return readSmallMoney(buf, offset);

    case 'Money':
      return readMoney(buf, offset);

    case 'Date':
    case 'Time':
    case 'DateTime2':
    case 'DateTimeOffset':
      if (options.useTemporal) {
        if (dataLength === 0) {
          throw new Error(`Invalid sql_variant value: the ${type.name} value is empty.`);
        }
        return readTemporal(buf, offset, dataLength, type.name, props.scale);
      }

      switch (type.name) {
        case 'Date':
          return readDate(buf, offset, options.useUTC);
        case 'Time':
          return readTime(buf, offset, dataLength, props.scale!, options.useUTC);
        case 'DateTime2':
          return readDateTime2(buf, offset, dataLength, props.scale!, options.useUTC);
        default:
          return readDateTimeOffset(buf, offset, dataLength, props.scale!);
      }

    case 'VarBinary':
    case 'Binary':
      return readBinary(buf, offset, dataLength);

    case 'NumericN':
    case 'DecimalN':
      return readNumeric(buf, offset, dataLength, props.precision!, props.scale!);

    case 'VarChar':
    case 'Char':
      return readChars(buf, offset, dataLength, props.collation!.codepage!);

    case 'NVarChar':
    case 'NChar':
      return readNChars(buf, offset, dataLength);

    default:
      throw new Error(`Invalid sql_variant value: unsupported base type ${type.name}.`);
  }
}

function readBinary(buf: Buffer, offset: number, dataLength: number): Result<Buffer> {
  if (buf.length < offset + dataLength) {
    throw new NotEnoughDataError(offset + dataLength);
  }

  return new Result(buf.slice(offset, offset + dataLength), offset + dataLength);
}

function readChars(buf: Buffer, offset: number, dataLength: number, codepage: string): Result<string> {
  if (buf.length < offset + dataLength) {
    throw new NotEnoughDataError(offset + dataLength);
  }

  return new Result(iconv.decode(buf.slice(offset, offset + dataLength), codepage ?? DEFAULT_ENCODING), offset + dataLength);
}

function readNChars(buf: Buffer, offset: number, dataLength: number): Result<string> {
  if (buf.length < offset + dataLength) {
    throw new NotEnoughDataError(offset + dataLength);
  }

  return new Result(buf.toString('ucs2', offset, offset + dataLength), offset + dataLength);
}

/**
 * Reads a PLP (partially length-prefixed) value.
 *
 * PLP values can be arbitrarily large and span many chunks of incoming data,
 * so they are read incrementally: whatever part of the value is available is
 * consumed right away, and the reader's progress is kept across calls. If the
 * available data runs out, `NotEnoughDataError` is thrown and `read` can be
 * called again once more data has arrived.
 */
class PLPReader {
  declare metadata: Metadata;

  // The value's total length as announced by the server, or `undefined`
  // while it has not been read yet.
  declare expectedLength: bigint | undefined;

  declare chunks: Buffer[];
  declare length: number;

  // Number of bytes of the current PLP chunk that have not been read yet.
  declare chunkRemaining: number;

  constructor(metadata: Metadata) {
    this.metadata = metadata;
    this.expectedLength = undefined;
    this.chunks = [];
    this.length = 0;
    this.chunkRemaining = 0;
  }

  read(parser: Parser): unknown {
    if (this.expectedLength === undefined) {
      const { value, offset } = readBigUInt64LE(parser.buffer, parser.position);
      parser.position = offset;
      this.expectedLength = value;
    }

    if (this.expectedLength === PLP_NULL) {
      return null;
    }

    while (true) {
      if (this.chunkRemaining === 0) {
        const { value: chunkLength, offset } = readUInt32LE(parser.buffer, parser.position);
        parser.position = offset;

        if (chunkLength === 0) {
          break;
        }

        this.chunkRemaining = chunkLength;
      }

      const buf = parser.buffer;
      const start = parser.position;
      const end = Math.min(start + this.chunkRemaining, buf.length);
      if (start === end) {
        throw new NotEnoughDataError(start + 1);
      }

      this.chunks.push(buf.subarray(start, end));
      this.length += end - start;
      this.chunkRemaining -= end - start;
      parser.position = end;
    }

    if (this.expectedLength !== UNKNOWN_PLP_LEN && this.length !== Number(this.expectedLength)) {
      throw new Error('Partially Length-prefixed Bytes unmatched lengths : expected ' + this.expectedLength + ', but got ' + this.length + ' bytes');
    }

    // `Buffer.concat` always copies, so the value never keeps the (possibly
    // much larger) incoming data buffers alive.
    const data = Buffer.concat(this.chunks, this.length);

    switch (this.metadata.type.name) {
      case 'NVarChar':
      case 'Xml':
        return data.toString('ucs2');

      case 'VarChar':
        return iconv.decode(data, this.metadata.collation?.codepage ?? DEFAULT_ENCODING);

      default:
        return data;
    }
  }
}

// Epoch offsets for building UTC `Date` values via plain arithmetic, which
// avoids the (comparatively slow) `Date.UTC` calendar calculations.
//
// Note that the day constants in the UTC and local time branches below differ
// by one, even though both branches describe the same date: `days` arrives as
// the wire-format day count since 0001-01-01 (e.g. 2000-01-01 is 730119). The
// local time branches pass `days - 730118` as the *1-based* day-of-month
// argument of `new Date(2000, 0, ...)`, while the UTC branches multiply
// `days - 730119` as a *0-based* day offset from `UTC_EPOCH_2000`.
const UTC_EPOCH_1900 = Date.UTC(1900, 0, 1);
const UTC_EPOCH_2000 = Date.UTC(2000, 0, 1);
const MILLISECONDS_PER_DAY = 86400000;

function readSmallDateTime(buf: Buffer, offset: number, useUTC: boolean): Result<Date> {
  let days;
  ({ offset, value: days } = readUInt16LE(buf, offset));

  let minutes;
  ({ offset, value: minutes } = readUInt16LE(buf, offset));

  let value;
  if (useUTC) {
    value = new Date(UTC_EPOCH_1900 + days * MILLISECONDS_PER_DAY + minutes * 60000);
  } else {
    value = new Date(1900, 0, 1 + days, 0, minutes);
  }

  return new Result(value, offset);
}

function readDateTime(buf: Buffer, offset: number, useUTC: boolean): Result<Date> {
  let days;
  ({ offset, value: days } = readInt32LE(buf, offset));

  let threeHundredthsOfSecond;
  ({ offset, value: threeHundredthsOfSecond } = readInt32LE(buf, offset));

  const milliseconds = Math.round(threeHundredthsOfSecond * THREE_AND_A_THIRD);

  let value;
  if (useUTC) {
    value = new Date(UTC_EPOCH_1900 + days * MILLISECONDS_PER_DAY + milliseconds);
  } else {
    value = new Date(1900, 0, 1 + days, 0, 0, 0, milliseconds);
  }

  return new Result(value, offset);
}

interface DateWithNanosecondsDelta extends Date {
  nanosecondsDelta: number;
}

// Reads a `time` value, returned in units of 100 nanoseconds since midnight.
function readTimeValue(buf: Buffer, offset: number, dataLength: number, scale: number): Result<number> {
  let value;

  switch (dataLength) {
    case 3: {
      ({ value, offset } = readUInt24LE(buf, offset));
      break;
    }

    case 4: {
      ({ value, offset } = readUInt32LE(buf, offset));
      break;
    }

    case 5: {
      ({ value, offset } = readUInt40LE(buf, offset));
      break;
    }

    default: {
      throw new Error('unreachable');
    }
  }

  if (scale < 7) {
    for (let i = scale; i < 7; i++) {
      value *= 10;
    }
  }

  return new Result(value, offset);
}

function readTime(buf: Buffer, offset: number, dataLength: number, scale: number, useUTC: boolean): Result<DateWithNanosecondsDelta> {
  let value;
  ({ offset, value } = readTimeValue(buf, offset, dataLength, scale));

  let date;
  if (useUTC) {
    date = new Date(value / 10000) as DateWithNanosecondsDelta;
  } else {
    date = new Date(1970, 0, 1, 0, 0, 0, value / 10000) as DateWithNanosecondsDelta;
  }
  Object.defineProperty(date, 'nanosecondsDelta', {
    enumerable: false,
    value: (value % 10000) / 1e7
  });

  return new Result(date, offset);
}

function readDate(buf: Buffer, offset: number, useUTC: boolean): Result<Date> {
  let days;
  ({ offset, value: days } = readUInt24LE(buf, offset));

  if (useUTC) {
    return new Result(new Date(UTC_EPOCH_2000 + (days - 730119) * MILLISECONDS_PER_DAY), offset);
  } else {
    return new Result(new Date(2000, 0, days - 730118), offset);
  }
}

function readDateTime2(buf: Buffer, offset: number, dataLength: number, scale: number, useUTC: boolean): Result<DateWithNanosecondsDelta> {
  let time;
  ({ offset, value: time } = readTimeValue(buf, offset, dataLength - 3, scale));

  let days;
  ({ offset, value: days } = readUInt24LE(buf, offset));

  let date;
  if (useUTC) {
    date = new Date(UTC_EPOCH_2000 + (days - 730119) * MILLISECONDS_PER_DAY + Math.trunc(time / 10000)) as DateWithNanosecondsDelta;
  } else {
    date = new Date(2000, 0, days - 730118, 0, 0, 0, time / 10000) as DateWithNanosecondsDelta;
  }
  Object.defineProperty(date, 'nanosecondsDelta', {
    enumerable: false,
    value: (time % 10000) / 1e7
  });

  return new Result(date, offset);
}

function readDateTimeOffset(buf: Buffer, offset: number, dataLength: number, scale: number): Result<DateWithNanosecondsDelta> {
  let time;
  ({ offset, value: time } = readTimeValue(buf, offset, dataLength - 5, scale));

  let days;
  ({ offset, value: days } = readUInt24LE(buf, offset));

  // time offset?
  ({ offset } = readUInt16LE(buf, offset));

  const date = new Date(UTC_EPOCH_2000 + (days - 730119) * MILLISECONDS_PER_DAY + Math.trunc(time / 10000)) as DateWithNanosecondsDelta;
  Object.defineProperty(date, 'nanosecondsDelta', {
    enumerable: false,
    value: (time % 10000) / 1e7
  });
  return new Result(date, offset);
}

function readLegacyTemporal(buf: Buffer, offset: number, name: LegacyTemporalType): Result<unknown> {
  const dataLength = name === 'DateTime' ? 8 : 4;
  if (buf.length < offset + dataLength) {
    throw new NotEnoughDataError(offset + dataLength);
  }
  const days = name === 'DateTime' ? buf.readInt32LE(offset) : buf.readUInt16LE(offset);
  const units = name === 'DateTime' ? buf.readUInt32LE(offset + 4) : buf.readUInt16LE(offset + 2);
  return new Result(legacyDateTimeFromUnits(name, days, units), offset + dataLength);
}

function readTemporal(buf: Buffer, offset: number, dataLength: number, name: TemporalType, scale?: number): Result<unknown> {
  const resolvedScale = name === 'Date' ? 0 : validateTemporalScale(scale);
  const timeBytes = name === 'Date' ? 0 : timeLength(resolvedScale);
  const expectedLength = timeBytes + (name === 'Time' ? 0 : 3) + (name === 'DateTimeOffset' ? 2 : 0);
  if (dataLength !== 0 && dataLength !== expectedLength) {
    throw new RangeError(`Invalid ${name} data length ${dataLength}.`);
  }
  if (dataLength === 0) {
    return new Result(null, offset);
  }
  if (buf.length < offset + dataLength) {
    throw new NotEnoughDataError(offset + dataLength);
  }

  if (name === 'Date') {
    return new Result(dateFromDays(buf.readUIntLE(offset, 3)), offset + dataLength);
  }

  const time = timeFromUnits(buf.readUIntLE(offset, timeBytes), resolvedScale);
  if (name === 'Time') {
    return new Result(time, offset + dataLength);
  }
  const dateTime = dateFromDays(buf.readUIntLE(offset + timeBytes, 3)).toPlainDateTime(time);
  const value = name === 'DateTimeOffset' ?
    dateTimeOffsetFromUTC(dateTime, buf.readInt16LE(offset + timeBytes + 3), resolvedScale) : dateTime;
  return new Result(value, offset + dataLength);
}

module.exports.readValue = readValue;
module.exports.isPLPStream = isPLPStream;
module.exports.PLPReader = PLPReader;

export { readValue, validateValueMetadata, isPLPStream, PLPReader };
