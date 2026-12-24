import { type DataType, type ParameterData } from '../data-type';
import { type InternalConnectionOptions } from '../connection';
import { type Collation } from '../collation';
import { InputError } from '../errors';
import WritableTrackingBuffer from '../tracking-buffer/writable-tracking-buffer';
import { isAsyncIterable } from './plp-stream';
import { assertTemporalTdsVersion, hasTemporalColumns, isTemporalType, resolveTemporal } from './temporal';
import { Vector, validateVectorColumn, type VectorBaseType } from './vector';

const TVP_TYPE_ID = 0xF3;

const TVP_ROW_TOKEN = Buffer.from([0x01]);
const TVP_END_TOKEN = Buffer.from([0x00]);

// A NULL table: no columns, and the end tokens of the column metadata and
// of the rows.
const NULL_TABLE = Buffer.from([0xFF, 0xFF, 0x00, 0x00]);

interface TvpColumn {
  name: string;
  type: DataType;
  length?: number | undefined;
  precision?: number | undefined;
  scale?: number | undefined;
  // For `TYPES.Vector` columns: the base type of their elements.
  baseType?: VectorBaseType | undefined;
}

type TvpRow = unknown[];

interface TvpValue {
  name?: string | undefined;
  schema?: string | undefined;
  columns: TvpColumn[];
  // Rows are validated as they are written, whether they are given as an
  // array or as an async iterable that is read while the request is written.
  rows: TvpRow[] | AsyncIterable<TvpRow>;
}

interface TvpParameterData extends ParameterData<TvpValue | null> {
  columns?: TvpColumn[];
}

function validateTable(value: unknown): TvpValue | null {
  if (value == null) {
    return null;
  }

  if (typeof value !== 'object' || !Array.isArray((value as TvpValue).columns)) {
    throw new TypeError('Invalid table.');
  }

  const rows = (value as TvpValue).rows;
  if (!Array.isArray(rows) && !isAsyncIterable(rows)) {
    throw new TypeError('Invalid table.');
  }

  // A vector column's base type and length are checked up front: the base
  // type determines the vector support version the request needs.
  for (const column of (value as TvpValue).columns) {
    if (column != null && column.type === Vector) {
      try {
        validateVectorColumn(column.baseType, column.length);
      } catch (error: any) {
        throw new TypeError(`Invalid table: TVP column '${column.name}' is invalid. ${error.message}`, { cause: error });
      }
    }
  }

  return value as TvpValue;
}

// One cell per column, reused for every row: a type writes a cell's bytes
// as soon as it is handed the cell and keeps no reference to it.
function cellsFor(columns: TvpColumn[]): ParameterData[] {
  return columns.map((column) => ({ value: undefined, length: column.length, scale: column.scale, precision: column.precision, baseType: column.baseType }));
}

function writeTvpTypeInfo(buffer: WritableTrackingBuffer, value: TvpValue | null) {
  buffer.writeUInt8(TVP_TYPE_ID);
  // DbName
  buffer.writeBVarchar('', 'ucs2');
  // OwningSchema
  buffer.writeBVarchar(value?.schema ?? '', 'ucs2');
  // TypeName
  buffer.writeBVarchar(value?.name ?? '', 'ucs2');
}

// The column metadata after the column count: one entry per column, then
// the end token.
function writeColumns(buffer: WritableTrackingBuffer, columns: TvpColumn[], options: InternalConnectionOptions) {
  for (let i = 0, len = columns.length; i < len; i++) {
    const column = columns[i];

    // UserType
    buffer.writeUInt32LE(0x00000000);
    // Flags
    buffer.writeUInt16LE(0x0000);
    // TYPE_INFO
    column.type.writeTypeInfo(buffer, { value: undefined, length: column.length, precision: column.precision, scale: column.scale, baseType: column.baseType }, options);
    // ColName
    buffer.writeUInt8(0x00);
  }

  buffer.writeBuffer(TVP_END_TOKEN);
}

function writeColumnMetadata(buffer: WritableTrackingBuffer, columns: TvpColumn[], options: InternalConnectionOptions) {
  buffer.writeUInt16LE(columns.length);
  writeColumns(buffer, columns, options);
}

// Validates and writes a row cell by cell. A cell that fails validation
// leaves the row half written, which does not matter: the request is
// abandoned with the error and the buffer never reaches the wire.
function writeRow(buffer: WritableTrackingBuffer, columns: TvpColumn[], cells: ParameterData[], row: TvpRow, rowIndex: number, collation: Collation | undefined, options: InternalConnectionOptions) {
  if (!Array.isArray(row)) {
    throw new InputError(`TVP row at index ${rowIndex} is not an array`);
  }

  // Every declared column must have a value: the row metadata covers all
  // columns, so a shorter or longer row would desync the server's parse.
  if (row.length !== columns.length) {
    throw new InputError(`TVP row at index ${rowIndex} has ${row.length} value(s), but ${columns.length} column(s) are declared`);
  }

  buffer.writeBuffer(TVP_ROW_TOKEN);

  for (let k = 0, len = row.length; k < len; k++) {
    const column = columns[k];
    const cell = cells[k];
    // Temporal values are validated as they are written: the legacy
    // `validate` would convert them to `Date`.
    const temporal = options.useTemporal && isTemporalType(column.type.name);

    try {
      cell.value = temporal ? row[k] : column.type.validate(row[k], collation);
    } catch (error) {
      throw new InputError(`TVP column '${column.name}' has invalid data at row index ${rowIndex}`, { cause: error });
    }

    try {
      column.type.writeValue(buffer, cell, options);
    } catch (error) {
      if (column.type !== Vector && !temporal) {
        throw error;
      }
      throw new InputError(`TVP column '${column.name}' has invalid data at row index ${rowIndex}`, { cause: error });
    }
  }
}

// Rows given as an array are written in a synchronous loop, so the only
// asynchrony is the yield for every chunk's worth of rows.
async function * writeRows(buffer: WritableTrackingBuffer, columns: TvpColumn[], rows: TvpRow[], collation: Collation | undefined, options: InternalConnectionOptions): AsyncGenerator<void, void> {
  writeColumnMetadata(buffer, columns, options);
  const cells = cellsFor(columns);

  for (let i = 0, len = rows.length; i < len; i++) {
    writeRow(buffer, columns, cells, rows[i], i, collation, options);

    if (buffer.length >= WritableTrackingBuffer.CHUNK_SIZE) {
      yield;
    }
  }

  buffer.writeBuffer(TVP_END_TOKEN);
}

async function * writeRowsFrom(buffer: WritableTrackingBuffer, columns: TvpColumn[], rows: AsyncIterable<TvpRow>, collation: Collation | undefined, options: InternalConnectionOptions): AsyncGenerator<void, void> {
  writeColumnMetadata(buffer, columns, options);
  const cells = cellsFor(columns);

  let rowIndex = 0;
  for await (const row of rows) {
    writeRow(buffer, columns, cells, row, rowIndex++, collation, options);

    if (buffer.length >= WritableTrackingBuffer.CHUNK_SIZE) {
      yield;
    }
  }

  buffer.writeBuffer(TVP_END_TOKEN);
}

const TVP: DataType = {
  id: TVP_TYPE_ID,
  type: 'TVPTYPE',
  name: 'TVP',

  declaration: function(parameter) {
    const value = parameter.value as any; // Temporary solution. Remove 'any' later.
    const schema = value.schema ? value.schema + '.' : '';
    return schema + value.name + ' readonly';
  },

  validate(value) {
    return validateTable(value);
  },

  resolve(parameter, collation, options) {
    // A TVP's `writeValue` always returns the rest of the write, whether
    // its rows are an array or an async iterable.
    const data: TvpParameterData = { value: validateTable(parameter.value) };
    if (options.useTemporal && data.value !== null && hasTemporalColumns(data.value)) {
      assertTemporalTdsVersion(options.tdsVersion);
      // Keep the original table as the request value for subsequent executions.
      data.columns = data.value.columns.map((column) => (isTemporalType(column.type.name) ? {
        name: column.name,
        type: column.type,
        length: column.length,
        precision: column.precision,
        scale: resolveTemporal(column.type.name, null, column.scale).scale,
        baseType: column.baseType
      } : column));
    }
    if (collation) {
      data.collation = collation;
    }

    return data;
  },

  writeTypeInfo(buffer, parameter) {
    writeTvpTypeInfo(buffer, parameter.value as TvpValue | null);
  },

  async * writeValue(buffer, parameter: ParameterData & Pick<TvpParameterData, 'columns'>, options) {
    const value = parameter.value as TvpValue | null;

    if (value == null) {
      buffer.writeBuffer(NULL_TABLE);
      return;
    }

    const columns = parameter.columns ?? value.columns;
    const rows = value.rows;
    if (Array.isArray(rows)) {
      yield * writeRows(buffer, columns, rows, parameter.collation, options);
      return;
    }

    yield * writeRowsFrom(buffer, columns, rows, parameter.collation, options);
  }
};

export default TVP;
module.exports = TVP;
