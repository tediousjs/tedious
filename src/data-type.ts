import Null from './data-types/null';
import TinyInt from './data-types/tinyint';
import Bit from './data-types/bit';
import SmallInt from './data-types/smallint';
import Int from './data-types/int';
import SmallDateTime from './data-types/smalldatetime';
import Real from './data-types/real';
import Money from './data-types/money';
import DateTime from './data-types/datetime';
import Float from './data-types/float';
import Decimal from './data-types/decimal';
import Numeric from './data-types/numeric';
import SmallMoney from './data-types/smallmoney';
import BigInt from './data-types/bigint';
import Image from './data-types/image';
import Text from './data-types/text';
import UniqueIdentifier from './data-types/uniqueidentifier';
import IntN from './data-types/intn';
import NText from './data-types/ntext';
import BitN from './data-types/bitn';
import DecimalN from './data-types/decimaln';
import NumericN from './data-types/numericn';
import FloatN from './data-types/floatn';
import MoneyN from './data-types/moneyn';
import DateTimeN from './data-types/datetimen';
import VarBinary from './data-types/varbinary';
import VarChar from './data-types/varchar';
import Binary from './data-types/binary';
import Char from './data-types/char';
import NVarChar from './data-types/nvarchar';
import NChar from './data-types/nchar';
import Xml from './data-types/xml';
import Time from './data-types/time';
import Date from './data-types/date';
import DateTime2 from './data-types/datetime2';
import DateTimeOffset from './data-types/datetimeoffset';
import UDT from './data-types/udt';
import TVP from './data-types/tvp';
import Variant from './data-types/sql-variant';
import { Vector, type VectorBaseType } from './data-types/vector';
import { type CryptoMetadata } from './always-encrypted/types';

import { type InternalConnectionOptions } from './connection';
import { Collation } from './collation';
import WritableTrackingBuffer from './tracking-buffer/writable-tracking-buffer';
import { isTemporalType, resolveTemporal } from './data-types/temporal';

export interface Parameter {
  type: DataType;
  name: string;

  value: unknown;

  output: boolean;
  length?: number | undefined;
  precision?: number | undefined;
  scale?: number | undefined;
  // For `TYPES.Vector`: the base type of its elements.
  baseType?: VectorBaseType | undefined;

  nullable?: boolean | undefined;

  forceEncrypt?: boolean | undefined;
  cryptoMetadata?: CryptoMetadata | undefined;
  encryptedVal?: Buffer | undefined;
}


export interface ParameterData<T = any> {
  length?: number | undefined;
  scale?: number | undefined;
  precision?: number | undefined;
  // For `TYPES.Vector`: the base type of its elements.
  baseType?: VectorBaseType | undefined;

  collation?: Collation | undefined;

  value: T;
}

export interface DataType {
  id: number;
  type: string;
  name: string;

  declaration(parameter: Parameter): string;
  validate(value: any, collation: Collation | undefined, options?: InternalConnectionOptions): any; // TODO: Refactor 'any' and replace with more specific type.

  hasTableName?: boolean;

  resolveLength?: (parameter: Parameter) => number;
  resolvePrecision?: (parameter: Parameter) => number;
  resolveScale?: (parameter: Parameter) => number;

  // The serialization contract below splits a parameter's handling into two
  // phases: `resolve` validates the value and determines the declaration
  // facts (length, precision, scale, collation) once, and `writeTypeInfo` /
  // `writeValue` serialize the resolved parameter into a buffer. A type
  // that does not implement `resolve` is adapted from its `validate` /
  // `resolve*` methods by `resolveParameter` below.

  /**
   * Validates the parameter's value and resolves its declaration facts
   * (length, precision, scale, collation) into a single struct that all
   * serialization is derived from.
   */
  resolve?(parameter: Parameter, collation: Collation | undefined, options: InternalConnectionOptions): ParameterData;

  /**
   * Writes the TYPE_INFO of a resolved parameter.
   */
  writeTypeInfo(buffer: WritableTrackingBuffer, parameter: ParameterData, options: InternalConnectionOptions): void;

  /**
   * Writes the value of a resolved parameter (length prefix and data).
   *
   * A value that is fully in memory is written before this returns. A value
   * that is read from a source while the request is written (an async
   * iterable, accepted by the `max` types and by a TVP's rows) returns the
   * rest of the write instead: an async iterable that yields whenever
   * `buffer` holds a chunk's worth (`WritableTrackingBuffer.CHUNK_SIZE`) or
   * more, so that the caller can hand those bytes on before the rest of the
   * value is read. Nothing of that rest runs before its first `next()`.
   */
  writeValue(buffer: WritableTrackingBuffer, parameter: ParameterData, options: InternalConnectionOptions): void | AsyncIterable<void>;
}

/**
 * A parameter whose value has been validated and whose declaration facts
 * have been resolved: everything serialization needs.
 */
export interface ResolvedParameter {
  name: string;
  output: boolean;
  type: DataType;
  data: ParameterData;
}

/**
 * Validates a parameter's value and resolves its declaration facts. This is
 * the single place where a parameter's length, precision, scale and
 * collation are determined.
 */
export function resolveParameter(parameter: Parameter, collation: Collation | undefined, options: InternalConnectionOptions): ResolvedParameter {
  const type = parameter.type;

  if (options.useTemporal && isTemporalType(type.name)) {
    if (options.tdsVersion < '7_3_A') {
      throw new TypeError('Exact temporal parameters require TDS 7.3.A or later.');
    }
    if (parameter.cryptoMetadata || parameter.forceEncrypt || options.columnEncryptionSetting) {
      throw new TypeError('Encrypted temporal parameters are not supported.');
    }
    return { name: parameter.name, output: parameter.output, type, data: resolveTemporal(type.name, parameter.value, parameter.scale) };
  }

  if (type.resolve) {
    return { name: parameter.name, output: parameter.output, type, data: type.resolve(parameter, collation, options) };
  }

  // `validate` is deliberately not given the connection options: no caller
  // ever passed them, so the `useUTC`-dependent range checks in the date and
  // time types have never been active. Enabling them is a behaviour change
  // to make on its own.
  const value = type.validate(parameter.value, collation);
  const validated: Parameter = { ...parameter, value };
  const data: ParameterData = { value };

  // An explicitly specified declaration fact wins, including an explicit
  // zero; otherwise the type resolves it from the value.
  if (parameter.length != null) {
    data.length = parameter.length;
  } else if (type.resolveLength) {
    data.length = type.resolveLength(validated);
  }

  if (parameter.precision != null) {
    data.precision = parameter.precision;
  } else if (type.resolvePrecision) {
    data.precision = type.resolvePrecision(validated);
  }

  if (parameter.scale != null) {
    data.scale = parameter.scale;
  } else if (type.resolveScale) {
    data.scale = type.resolveScale(validated);
  }

  if (collation) {
    data.collation = collation;
  }

  return { name: parameter.name, output: parameter.output, type, data };
}

/**
 * Drives the rest of a write returned by `writeValue`, yielding at each of
 * its yields. An error the rest throws is passed through `wrap` (e.g. to
 * name the parameter it belongs to); an error thrown into this generator by
 * its consumer keeps its identity, and a consumer that stops early closes
 * the rest, and with it the value's source, as `for await` would.
 */
export async function * writeRest(rest: AsyncIterable<void>, wrap: (error: unknown) => Error): AsyncGenerator<void, void> {
  const iterator = rest[Symbol.asyncIterator]();
  let done = false;
  try {
    while (true) {
      let result: IteratorResult<void>;
      try {
        result = await iterator.next();
      } catch (error) {
        // A generator that threw is finished; there is nothing to close.
        done = true;
        const wrapped = wrap(error);
        throw wrapped;
      }

      if (result.done) {
        done = true;
        break;
      }

      yield;
    }
  } catch (error) {
    // An error thrown into this generator at a yield closes the rest. A
    // close that fails must not replace the error that is propagating.
    if (!done && typeof iterator.return === 'function') {
      done = true;
      try {
        await iterator.return();
      } catch {
        // The propagating error is what surfaces.
      }
    }
    throw error;
  } finally {
    // The consumer stopped pulling.
    if (!done && typeof iterator.return === 'function') {
      await iterator.return();
    }
  }
}

export const TYPE = {
  [Null.id]: Null,
  [TinyInt.id]: TinyInt,
  [Bit.id]: Bit,
  [SmallInt.id]: SmallInt,
  [Int.id]: Int,
  [SmallDateTime.id]: SmallDateTime,
  [Real.id]: Real,
  [Money.id]: Money,
  [DateTime.id]: DateTime,
  [Float.id]: Float,
  [Decimal.id]: Decimal,
  [Numeric.id]: Numeric,
  [SmallMoney.id]: SmallMoney,
  [BigInt.id]: BigInt,
  [Image.id]: Image,
  [Text.id]: Text,
  [UniqueIdentifier.id]: UniqueIdentifier,
  [IntN.id]: IntN,
  [NText.id]: NText,
  [BitN.id]: BitN,
  [DecimalN.id]: DecimalN,
  [NumericN.id]: NumericN,
  [FloatN.id]: FloatN,
  [MoneyN.id]: MoneyN,
  [DateTimeN.id]: DateTimeN,
  [VarBinary.id]: VarBinary,
  [VarChar.id]: VarChar,
  [Binary.id]: Binary,
  [Char.id]: Char,
  [NVarChar.id]: NVarChar,
  [NChar.id]: NChar,
  [Xml.id]: Xml,
  [Time.id]: Time,
  [Date.id]: Date,
  [DateTime2.id]: DateTime2,
  [DateTimeOffset.id]: DateTimeOffset,
  [UDT.id]: UDT,
  [TVP.id]: TVP,
  [Variant.id]: Variant,
  [Vector.id]: Vector,
};

/**
 * <table>
 * <thead>
 *   <tr>
 *     <th>Type</th>
 *     <th>Constant</th>
 *     <th>JavaScript</th>
 *     <th>Result set</th>
 *     <th>Parameter</th>
 *   </tr>
 * </thead>
 *
 * <tbody>
 *   <tr class="group-heading">
 *     <th colspan="5">Exact numerics</th>
 *   </tr>
 *   <tr>
 *     <td><code>bit</code></td>
 *     <td><code>{@link TYPES.Bit}</code></td>
 *     <td><code>boolean</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 *   <tr>
 *     <td><code>tinyint</code></td>
 *     <td><code>{@link TYPES.TinyInt}</code></td>
 *     <td><code>number</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 *   <tr>
 *     <td><code>smallint</code></td>
 *     <td><code>{@link TYPES.SmallInt}</code></td>
 *     <td><code>number</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 *   <tr>
 *     <td><code>int</code></td>
 *     <td><code>{@link TYPES.Int}</code></td>
 *     <td><code>number</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 *   <tr>
 *     <td><code>bigint</code><sup>1</sup></td>
 *     <td><code>{@link TYPES.BigInt}</code></td>
 *     <td><code>string</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 *   <tr>
 *     <td><code>numeric</code><sup>2</sup></td>
 *     <td><code>{@link TYPES.Numeric}</code></td>
 *     <td><code>number</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 *   <tr>
 *     <td><code>decimal</code><sup>2</sup></td>
 *     <td><code>{@link TYPES.Decimal}</code></td>
 *     <td><code>number</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 *   <tr>
 *     <td><code>smallmoney</code></td>
 *     <td><code>{@link TYPES.SmallMoney}</code></td>
 *     <td><code>number</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 *   <tr>
 *     <td><code>money</code></td>
 *     <td><code>{@link TYPES.Money}</code></td>
 *     <td><code>number</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 * </tbody>
 *
 * <tbody>
 *   <tr class="group-heading">
 *     <th colspan="5">Approximate numerics</th>
 *   </tr>
 *   <tr>
 *     <td><code>float</code></td>
 *     <td><code>{@link TYPES.Float}</code></td>
 *     <td><code>number</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 *   <tr>
 *     <td><code>real</code></td>
 *     <td><code>{@link TYPES.Real}</code></td>
 *     <td><code>number</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 * </tbody>
 *
 * <tbody>
 *   <tr class="group-heading">
 *     <th colspan="5">Date and Time</th>
 *   </tr>
 *   <tr>
 *     <td><code>smalldatetime</code></td>
 *     <td><code>{@link TYPES.SmallDateTime}</code></td>
 *     <td><code>Date</code> or <code>Temporal.PlainDateTime</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 *   <tr>
 *     <td><code>datetime</code></td>
 *     <td><code>{@link TYPES.DateTime}</code></td>
 *     <td><code>Date</code> or <code>Temporal.PlainDateTime</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 *   <tr>
 *     <td><code>datetime2</code></td>
 *     <td><code>{@link TYPES.DateTime2}</code></td>
 *     <td><code>Date</code> or <code>Temporal.PlainDateTime</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 *   <tr>
 *     <td><code>datetimeoffset</code></td>
 *     <td><code>{@link TYPES.DateTimeOffset}</code></td>
 *     <td><code>Date</code> or <code>Temporal.ZonedDateTime</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 *   <tr>
 *     <td><code>time</code></td>
 *     <td><code>{@link TYPES.Time}</code></td>
 *     <td><code>Date</code> or <code>Temporal.PlainTime</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 *   <tr>
 *     <td><code>date</code></td>
 *     <td><code>{@link TYPES.Date}</code></td>
 *     <td><code>Date</code> or <code>Temporal.PlainDate</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 * </tbody>
 *
 * <tbody>
 *   <tr class="group-heading">
 *     <th colspan="5">Character Strings</th>
 *   </tr>
 *   <tr>
 *     <td><code>char</code></td>
 *     <td><code>{@link TYPES.Char}</code></td>
 *     <td><code>string</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 *   <tr>
 *     <td><code>varchar</code><sup>3</sup></td>
 *     <td><code>{@link TYPES.VarChar}</code></td>
 *     <td><code>string</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 *   <tr>
 *     <td><code>text</code></td>
 *     <td><code>{@link TYPES.Text}</code></td>
 *     <td><code>string</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 * </tbody>
 *
 * <tbody>
 *   <tr class="group-heading">
 *     <th colspan="5">Unicode Strings</th>
 *   </tr>
 *   <tr>
 *     <td><code>nchar</code></td>
 *     <td><code>{@link TYPES.NChar}</code></td>
 *     <td><code>string</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 *   <tr>
 *     <td><code>nvarchar</code><sup>3</sup></td>
 *     <td><code>{@link TYPES.NVarChar}</code></td>
 *     <td><code>string</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 *   <tr>
 *     <td><code>ntext</code></td>
 *     <td><code>{@link TYPES.NText}</code></td>
 *     <td><code>string</code></td>
 *     <td>✓</td>
 *     <td>-</td>
 *   </tr>
 * </tbody>
 *
 * <tbody>
 *   <tr class="group-heading">
 *     <th colspan="5">Binary Strings<sup>4</sup></th>
 *   </tr>
 *   <tr>
 *     <td><code>binary</code></td>
 *     <td><code>{@link TYPES.Binary}</code></td>
 *     <td><code>Buffer</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 *   <tr>
 *     <td><code>varbinary</code></td>
 *     <td><code>{@link TYPES.VarBinary}</code></td>
 *     <td><code>Buffer</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 *   <tr>
 *     <td><code>image</code></td>
 *     <td><code>{@link TYPES.Image}</code></td>
 *     <td><code>Buffer</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 * </tbody>
 *
 * <tbody>
 *   <tr class="group-heading">
 *     <th colspan="5">Other Data Types</th>
 *   </tr>
 *   <tr>
 *     <td><code>TVP</code></td>
 *     <td><code>{@link TYPES.TVP}</code></td>
 *     <td><code>Object</code></td>
 *     <td>-</td>
 *     <td>✓</td>
 *   </tr>
 *   <tr>
 *     <td><code>UDT</code></td>
 *     <td><code>{@link TYPES.UDT}</code></td>
 *     <td><code>Buffer</code></td>
 *     <td>✓</td>
 *     <td>-</td>
 *   </tr>
 *   <tr>
 *     <td><code>uniqueidentifier</code><sup>4</sup></td>
 *     <td><code>{@link TYPES.UniqueIdentifier}</code></td>
 *     <td><code>string</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 *   <tr>
 *     <td><code>variant</code></td>
 *     <td><code>{@link TYPES.Variant}</code></td>
 *     <td><code>any</code></td>
 *     <td>✓</td>
 *     <td>-</td>
 *   </tr>
 *   <tr>
 *     <td><code>xml</code></td>
 *     <td><code>{@link TYPES.Xml}</code></td>
 *     <td><code>string</code></td>
 *     <td>✓</td>
 *     <td>-</td>
 *   </tr>
 * </tbody>
 *
 * <tbody>
 *   <tr class="group-heading">
 *     <th colspan="5">Vectors<sup>5</sup></th>
 *   </tr>
 *   <tr>
 *     <td><code>vector(n)</code></td>
 *     <td><code>{@link TYPES.Vector}</code></td>
 *     <td><code>Float32Array</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 *   <tr>
 *     <td><code>vector(n, float16)</code></td>
 *     <td><code>{@link TYPES.Vector}</code></td>
 *     <td><code>Float16Array</code></td>
 *     <td>✓</td>
 *     <td>✓</td>
 *   </tr>
 * </tbody>
 * </table>
 *
 * <ol>
 *   <li>
 *     <h4>BigInt</h4>
 *     <p>
 *       Values are returned as a string. This is because values can exceed 53 bits of significant data, which is greater than a
 *       Javascript <code>number</code> type can represent as an integer.
 *     </p>
 *   </li>
 *   <li>
 *     <h4>Numerical, Decimal</h4>
 *     <p>
 *       For input parameters, default precision is 18 and default scale is 0. Maximum supported precision is 19.
 *     </p>
 *   </li>
 *   <li>
 *     <h4>Date and time types</h4>
 *     <p>
 *       Values are <code>Date</code> objects by default. When the {@link ConnectionOptions.useTemporal} connection
 *       option is enabled, results are returned as, and parameters must be, the listed <code>Temporal</code> type
 *       instead; <code>Date</code> parameter values are rejected. <code>datetimeoffset</code> values use a
 *       fixed-offset <code>Temporal.ZonedDateTime</code>.
 *     </p>
 *   </li>
 *   <li>
 *     <h4>VarChar, NVarChar</h4>
 *     <p>
 *       <code>varchar(max)</code> and <code>nvarchar(max)</code> are also supported.
 *     </p>
 *   </li>
 *   <li>
 *     <h4>UniqueIdentifier</h4>
 *     <p>
 *       Values are returned as a 16 byte hexadecimal string.
 *     </p>
 *     <p>
 *       Note that the order of bytes is not the same as the character representation. See
 *       <a href="http://msdn.microsoft.com/en-us/library/ms190215.aspx">Using uniqueidentifier Data</a>
 *       for an example of the different ordering of bytes.
 *     </p>
 *   </li>
 *   <li>
 *     <h4>Vector</h4>
 *     <p>
 *       Requires SQL Server 2025 (or newer), Azure SQL Database, Azure SQL Managed Instance or SQL database in
 *       Microsoft Fabric, and TDS 7.4. Vectors are sent and received in SQL Server's native binary format once the
 *       server has acknowledged the vector support feature extension at login. This must be enabled with the
 *       {@link ConnectionOptions.vectorTypeSupport} connection option (<code>'v1'</code> or <code>'v2'</code>; the
 *       default is <code>'off'</code>). <code>float16</code> vectors require <code>vectorTypeSupport</code>
 *       <code>'v2'</code>, a server that supports them, and a Node.js version with <code>Float16Array</code>.
 *     </p>
 *     <p>
 *       Values are returned as a <code>Float32Array</code> for <code>vector(n)</code> and as a
 *       <code>Float16Array</code> for <code>vector(n, float16)</code>. The column's metadata holds the dimension count
 *       as <code>dimensions</code> and the base type (<code>'float32'</code> or <code>'float16'</code>) as
 *       <code>baseType</code>.
 *     </p>
 *     <p>
 *       A parameter, bulk load or table-valued parameter value must be a <code>Float32Array</code> or
 *       <code>Float16Array</code> with finite elements. A parameter value determines its base type. The
 *       <code>baseType</code> option is needed for <code>null</code> and output parameters, bulk load columns and
 *       table-valued parameter columns, and must match a value when both are given. The number of dimensions is given
 *       with the <code>length</code> option. It is required for bulk load and table-valued parameter columns and for
 *       <code>null</code> parameter values, and otherwise inferred from the value. A vector has between 1 and 1998
 *       (<code>float32</code>) or 3996 (<code>float16</code>) dimensions.
 *     </p>
 *     <p>
 *       Without native vector support, <code>vector</code> columns are returned as JSON array text, and
 *       <code>TYPES.Vector</code> is rejected. Vectors can still be sent as JSON array text with
 *       {@link TYPES.NVarChar}, wrapped in <code>CAST(@v AS vector(n))</code> where a vector function such as
 *       <code>VECTOR_DISTANCE</code> needs a <code>vector</code> argument.
 *     </p>
 *   </li>
 * </ol>
 */
export const TYPES = {
  TinyInt,
  Bit,
  SmallInt,
  Int,
  SmallDateTime,
  Real,
  Money,
  DateTime,
  Float,
  Decimal,
  Numeric,
  SmallMoney,
  BigInt,
  Image,
  Text,
  UniqueIdentifier,
  NText,
  VarBinary,
  VarChar,
  Binary,
  Char,
  NVarChar,
  NChar,
  Xml,
  Time,
  Date,
  DateTime2,
  DateTimeOffset,
  UDT,
  TVP,
  Variant,
  Vector
};

export const typeByName = TYPES;
