import { EventEmitter } from 'events';
import { type Parameter, type DataType, type ResolvedParameter, resolveParameter } from './data-type';
import { Vector, type VectorBaseType } from './data-types/vector';
import { RequestError } from './errors';

import Connection, { type InternalConnectionOptions } from './connection';
import { type Metadata } from './metadata-parser';
import { SQLServerStatementColumnEncryptionSetting } from './always-encrypted/types';
import { type ColumnMetadata } from './token/colmetadata-token-parser';
import { type ColumnInfo } from './token/token';
import { Collation } from './collation';

/**
 * The callback is called when the request has completed, either successfully or with an error.
 * If an error occurs during execution of the statement(s), then `err` will describe the error.
 *
 * As only one request at a time may be executed on a connection, another request should not
 * be initiated until this callback is called.
 *
 * This callback is called before `requestCompleted` is emitted.
 * The same arguments are also passed to `requestCompleted` listeners.
 */
type CompletionCallback =
  /**
   * @param error
   *   If an error occurred, an error object.
   *
   * @param rowCount
   *   The number of rows emitted as result of executing the SQL statement.
   *
   * @param rows
   *   Rows as a result of executing the SQL statement.
   *   Will only be available if {@link ConnectionOptions.rowCollectionOnRequestCompletion} is `true`.
   */
  // TODO: Figure out how to type the `rows` parameter here.
  (error: Error | null | undefined, rowCount?: number, rows?: any) => void;

export interface ParameterOptions {
  output?: boolean;
  length?: number;
  precision?: number;

  /**
   * For Vector, the base type when there is no value to infer it from:
   * `'float32'` (the default) or `'float16'`.
   */
  baseType?: VectorBaseType;

  /**
   * For Numeric and Decimal, the number of digits after the decimal point.
   * Defaults to 0.
   *
   * For Time, DateTime2, and DateTimeOffset, the number of fractional-second
   * digits, which SQL Server documentation calls the *fractional seconds
   * precision* (the `n` in `datetime2(n)`). Defaults to 7 for non-null values
   * and 0 for `null` values.
   */
  scale?: number;
}

interface RequestOptions {
  statementColumnEncryptionSetting?: SQLServerStatementColumnEncryptionSetting;
}

/**
 * ```js
 * const { Request } = require('tedious');
 * const request = new Request("select 42, 'hello world'", (err, rowCount) => {
 *   // Request completion callback...
 * });
 * connection.execSql(request);
 * ```
 */
class Request extends EventEmitter {
  /**
   * @private
   */
  declare sqlTextOrProcedure: string | undefined;
  /**
   * @private
   */
  declare parameters: Parameter[];
  /**
   * @private
   */
  declare parametersByName: { [key: string]: Parameter };
  /**
   * The parameters as resolved by the last call to `validateParameters`.
   *
   * @private
   */
  declare resolvedParameters: ResolvedParameter[];
  /**
   * @private
   */
  declare preparing: boolean;
  /**
   * VECTOR declarations belonging to the pending and successful prepare.
   *
   * @private
   */
  declare preparingVectorParameters: Map<string, Pick<Parameter, 'length' | 'baseType'>> | undefined;
  declare preparedVectorParameters: Map<string, Pick<Parameter, 'length' | 'baseType'>>;
  /**
   * @private
   */
  declare canceled: boolean;
  /**
   * @private
   */
  declare paused: boolean;
  /**
   * @private
   */
  declare userCallback: CompletionCallback | undefined;
  /**
   * @private
   */
  declare handle: number | undefined;
  /**
   * @private
   */
  declare error: Error | undefined;
  /**
   * @private
   */
  declare connection: Connection | undefined;
  /**
   * @private
   */
  declare timeout: number | undefined;

  /**
   * @private
   */
  declare rows?: Array<any>;
  /**
   * @private
   */
  declare rst?: Array<any>;
  /**
   * @private
   */
  declare rowCount?: number;

  /**
   * @private
   */
  declare callback: CompletionCallback;


  declare shouldHonorAE?: boolean;
  declare statementColumnEncryptionSetting: SQLServerStatementColumnEncryptionSetting;
  declare cryptoMetadataLoaded: boolean;

  /**
   * This event, describing result set columns, will be emitted before row
   * events are emitted. This event may be emitted multiple times when more
   * than one recordset is produced by the statement.
   *
   * An array like object, where the columns can be accessed either by index
   * or name. Columns with a name that is an integer are not accessible by name,
   * as it would be interpreted as an array index.
   */
  on(
    event: 'columnMetadata',
    listener:
    (columns: ColumnMetadata[] | { [key: string]: ColumnMetadata }) => void
  ): this

  /**
   * The request has been prepared and can be used in subsequent calls to execute and unprepare.
   */
  on(event: 'prepared', listener: () => void): this

  /**
   * The request encountered an error and has not been prepared.
   */
  on(event: 'error', listener: (err: Error) => void): this

  /**
   * A row resulting from execution of the SQL statement.
   */
  on(
    event: 'row',
    listener:
      /**
       * An array or object (depends on {@link ConnectionOptions.useColumnNames}), where the columns can be accessed by index/name.
       * Each column has two properties, `metadata` and `value`:
       *
       * * `metadata`
       *
       *    The same data that is exposed in the `columnMetadata` event.
       *
       * * `value`
       *
       *    The column's value. It will be `null` for a `NULL`.
       *    If there are multiple columns with the same name, then this will be an array of the values.
       */
      (columns: any) => void
  ): this

  /**
   * All rows from a result set have been provided (through `row` events).
   *
   * This token is used to indicate the completion of a SQL statement.
   * As multiple SQL statements can be sent to the server in a single SQL batch, multiple `done` can be generated.
   * An `done` event is emitted for each SQL statement in the SQL batch except variable declarations.
   * For execution of SQL statements within stored procedures, `doneProc` and `doneInProc` events are used in place of `done`.
   *
   * If you are using {@link Connection.execSql} then SQL server may treat the multiple calls with the same query as a stored procedure.
   * When this occurs, the `doneProc` and `doneInProc` events may be emitted instead. You must handle both events to ensure complete coverage.
   */
  on(
    event: 'done',
    listener:
      /**
       * @param rowCount
       *   The number of result rows. May be `undefined` if not available.
       *
       * @param more
       *   If there are more results to come (probably because multiple statements are being executed), then `true`.
       *
       * @param rst
       *   Rows as a result of executing the SQL statement.
       *   Will only be available if Connection's {@link ConnectionOptions.rowCollectionOnDone} is `true`.
       */
      (rowCount: number | undefined, more: boolean, rst?: any[]) => void
  ): this

  /**
   * `request.on('doneInProc', function (rowCount, more, rows) { });`
   *
   * Indicates the completion status of a SQL statement within a stored procedure. All rows from a statement
   * in a stored procedure have been provided (through `row` events).
   *
   * This event may also occur when executing multiple calls with the same query using {@link Connection.execSql}.
   */
  on(
    event: 'doneInProc',
    listener:
      /**
       * @param rowCount
       *   The number of result rows. May be `undefined` if not available.
       *
       * @param more
       *   If there are more results to come (probably because multiple statements are being executed), then `true`.
       *
       * @param rst
       *   Rows as a result of executing the SQL statement.
       *   Will only be available if Connection's {@link ConnectionOptions.rowCollectionOnDone} is `true`.
       */
      (rowCount: number | undefined, more: boolean, rst?: any[]) => void
  ): this

  /**
   * Indicates the completion status of a stored procedure. This is also generated for stored procedures
   * executed through SQL statements.\
   * This event may also occur when executing multiple calls with the same query using {@link Connection.execSql}.
   */
  on(
    event: 'doneProc',
    listener:
      /**
       * @param rowCount
       *   The number of result rows. May be `undefined` if not available.
       *
       * @param more
       *   If there are more results to come (probably because multiple statements are being executed), then `true`.
       *
       * @param rst
       *   Rows as a result of executing the SQL statement.
       *   Will only be available if Connection's {@link ConnectionOptions.rowCollectionOnDone} is `true`.
       */
      (rowCount: number | undefined, more: boolean, procReturnStatusValue: number, rst?: any[]) => void
  ): this

  /**
   * A value for an output parameter (that was added to the request with {@link addOutputParameter}).
   * See also `Using Parameters`.
   */
  on(
    event: 'returnValue',
    listener:
      /**
       * @param parameterName
       *   The parameter name. (Does not start with '@'.)
       *
       * @param value
       *   The parameter's output value.
       *
       * @param metadata
       *   The same data that is exposed in the `columnMetadata` event.
       */
      (parameterName: string, value: unknown, metadata: Metadata) => void
  ): this

  /**
   * This event gives the columns by which data is ordered, if `ORDER BY` clause is executed in SQL Server.
   */
  on(
    event: 'order',
    listener:
      /**
       * @param orderColumns
       *   An array of column numbers in the result set by which data is ordered.
       */
      (orderColumns: number[]) => void
  ): this

  /**
   * This event gives the names of the base tables of the result set, if the query was
   * executed in browse mode (e.g. with a `FOR BROWSE` clause or `SET NO_BROWSETABLE ON`).
   */
  on(
    event: 'tabName',
    listener:
      /**
       * @param tableNames
       *   The names of the base tables referenced in the query, in the order the
       *   `colInfo` event's `tableNum` values refer to them. Each name is given
       *   as its individual parts (e.g. `['dbo', 'employees']`).
       */
      (tableNames: string[][]) => void
  ): this

  /**
   * This event describes how the columns of the result set map back to the base tables
   * given in the `tabName` event, if the query was executed in browse mode (e.g. with a
   * `FOR BROWSE` clause or `SET NO_BROWSETABLE ON`).
   */
  on(
    event: 'colInfo',
    listener:
      /**
       * @param columns
       *   One entry for each column in the result set, describing the base table
       *   the column was derived from.
       */
      (columns: ColumnInfo[]) => void
  ): this

  /**
   * This event is emitted when the request has completed, either successfully or with an error.
   * It is emitted after the completion callback passed to the constructor has been called,
   * and receives the same arguments as that callback.
   */
  on(
    event: 'requestCompleted',
    listener:
      /**
       * @param error
       *   If an error occurred, an error object.
       *
       * @param rowCount
       *   The number of rows emitted as result of executing the SQL statement.
       *
       * @param rows
       *   Rows as a result of executing the SQL statement.
       *   Will only be available if [[ConnectionOptions.rowCollectionOnRequestCompletion]] is `true`.
       */
      (error: Error | null | undefined, rowCount?: number, rows?: any) => void
  ): this

  on(event: 'cancel', listener: () => void): this

  on(event: 'pause', listener: () => void): this

  on(event: 'resume', listener: () => void): this

  on(event: string | symbol, listener: (...args: any[]) => void) {
    return super.on(event, listener);
  }

  /**
   * @private
   */
  emit(event: 'columnMetadata', columns: ColumnMetadata[] | { [key: string]: ColumnMetadata }): boolean
  /**
   * @private
   */
  emit(event: 'prepared'): boolean
  /**
   * @private
   */
  emit(event: 'error', err: Error): boolean
  /**
   * @private
   */
  emit(event: 'row', columns: any): boolean
  /**
   * @private
   */
  emit(event: 'done', rowCount: number | undefined, more: boolean, rst?: any[]): boolean
  /**
   * @private
   */
  emit(event: 'doneInProc', rowCount: number | undefined, more: boolean, rst?: any[]): boolean
  /**
   * @private
   */
  emit(event: 'doneProc', rowCount: number | undefined, more: boolean, procReturnStatusValue: number, rst?: any[]): boolean
  /**
   * @private
   */
  emit(event: 'returnValue', parameterName: string, value: unknown, metadata: Metadata): boolean
  /**
   * @private
   */
  emit(event: 'requestCompleted', error: Error | null | undefined, rowCount?: number, rows?: any): boolean
  /**
   * @private
   */
  emit(event: 'cancel'): boolean
  /**
   * @private
   */
  emit(event: 'pause'): boolean
  /**
   * @private
   */
  emit(event: 'resume'): boolean
  /**
   * @private
   */
  emit(event: 'order', orderColumns: number[]): boolean
  /**
   * @private
   */
  emit(event: 'tabName', tableNames: string[][]): boolean
  /**
   * @private
   */
  emit(event: 'colInfo', columns: ColumnInfo[]): boolean
  emit(event: string | symbol, ...args: any[]) {
    return super.emit(event, ...args);
  }

  /**
   * @param sqlTextOrProcedure
   *   The SQL statement to be executed
   *
   * @param callback
   *   The callback to execute once the request has been fully completed.
   */
  constructor(sqlTextOrProcedure: string | undefined, callback?: CompletionCallback, options?: RequestOptions) {
    super();

    this.sqlTextOrProcedure = sqlTextOrProcedure;
    this.parameters = [];
    this.parametersByName = {};
    this.preparing = false;
    this.preparingVectorParameters = undefined;
    this.preparedVectorParameters = new Map();
    this.handle = undefined;
    this.canceled = false;
    this.paused = false;
    this.error = undefined;
    this.connection = undefined;
    this.timeout = undefined;
    this.userCallback = callback;
    this.statementColumnEncryptionSetting = (options && options.statementColumnEncryptionSetting) || SQLServerStatementColumnEncryptionSetting.UseConnectionSetting;
    this.cryptoMetadataLoaded = false;
    this.callback = function(err: Error | undefined | null, rowCount?: number, rows?: any) {
      // A cancellation only applies to the execution it was made for, so it
      // must not fail later executions of the request - including ones that
      // are started from the callback or event listeners below.
      this.canceled = false;

      if (this.preparing) {
        this.preparing = false;
        const vectorParameters = this.preparingVectorParameters;
        this.preparingVectorParameters = undefined;
        if (err) {
          this.emit('error', err);
        } else {
          if (vectorParameters) {
            this.preparedVectorParameters = vectorParameters;
          }
          this.emit('prepared');
        }
      } else {
        this.userCallback?.(err, rowCount, rows);
        this.emit('requestCompleted', err, rowCount, rows);
      }
    };
  }

  /**
   * @param name
   *   The parameter name. This should correspond to a parameter in the SQL,
   *   or a parameter that a called procedure expects. The name should not start with `@`.
   *
   * @param type
   *   One of the supported data types.
   *
   * @param value
   *   The value that the parameter is to be given. The Javascript type of the
   *   argument should match that documented for data types.
   *
   *   A `varchar(max)`, `nvarchar(max)` or `varbinary(max)` value, or the rows
   *   of a table-valued parameter, can also be given as an async iterable
   *   (e.g. a `Readable`) of chunks, or of rows. The source is read while the
   *   request is being sent, so it does not have to fit in memory, and a
   *   request that carries one can be executed only once.
   *
   *   String chunks may split UTF-16 surrogate pairs; the pairs are preserved
   *   across chunk boundaries, including empty chunks. An unpaired surrogate
   *   is handled by the type's encoding as it is for an in-memory value.
   *   A `Buffer` chunk of 8 KB or more is sent by
   *   reference, as `socket.write` would send it, so a source must not reuse
   *   or modify a buffer it has yielded until the request has completed.
   *
   * @param options
   *   Additional type options. For example, set `scale` to control the
   *   fractional-second precision of a DateTime2 parameter:
   *   `request.addParameter('createdAt', TYPES.DateTime2, date, { scale: 3 })`
   *   sends the value with three fractional-second digits. For DateTime2
   *   parameters, the default is 7 for non-null values and 0 for `null` values.
   *
   *   For `TYPES.Vector`, the value must be a `Float32Array` or
   *   `Float16Array`, which determines the base type. `length` is the number
   *   of dimensions. It is inferred from the value, and required when the
   *   value is `null` or `undefined`, e.g. for an output parameter. Set
   *   `baseType` to `'float16'` when there is no value.
   */
  // TODO: `type` must be a valid TDS value type
  addParameter(name: string, type: DataType, value?: unknown, options?: Readonly<ParameterOptions> | null) {
    const { output = false, length, precision, scale, baseType } = options ?? {};

    const parameter: Parameter = {
      type: type,
      name: name,
      value: value,
      output: output,
      length: length,
      precision: precision,
      scale: scale,
      baseType: baseType
    };

    this.parameters.push(parameter);
    this.parametersByName[name] = parameter;
  }

  /**
   * @param name
   *   The parameter name. This should correspond to a parameter in the SQL,
   *   or a parameter that a called procedure expects.
   *
   * @param type
   *   One of the supported data types.
   *
   * @param value
   *   The value that the parameter is to be given. The Javascript type of the
   *   argument should match that documented for data types
   *
   * @param options
   *   Additional type options. Optional.
   */
  addOutputParameter(name: string, type: DataType, value?: unknown, options?: Readonly<ParameterOptions> | null) {
    this.addParameter(name, type, value, { ...options, output: true });
  }

  /**
   * @private
   */
  makeParamsParameter(parameters: Parameter[]): string;
  makeParamsParameter(parameters: Parameter[], onVectorError: (error: RequestError) => void): string | undefined;
  makeParamsParameter(parameters: Parameter[], onVectorError?: (error: RequestError) => void) {
    let paramsParameter = '';
    for (let i = 0, len = parameters.length; i < len; i++) {
      const parameter = parameters[i];
      if (paramsParameter.length > 0) {
        paramsParameter += ', ';
      }
      paramsParameter += '@' + parameter.name + ' ';
      try {
        paramsParameter += parameter.type.declaration(parameter);
      } catch (error: any) {
        if (parameter.type !== Vector) {
          throw error;
        }
        const requestError = new RequestError('Validation failed for parameter \'' + parameter.name + '\'. ' + error.message, 'EPARAM', { cause: error });
        if (onVectorError) {
          onVectorError(requestError);
          return;
        }
        throw requestError;
      }
      if (parameter.output) {
        paramsParameter += ' OUTPUT';
      }
    }
    return paramsParameter;
  }

  /**
   * @private
   */
  validateParameters(collation: Collation | undefined, options: InternalConnectionOptions) {
    const resolvedParameters: ResolvedParameter[] = [];

    for (let i = 0, len = this.parameters.length; i < len; i++) {
      const parameter = this.parameters[i];

      let resolved;
      try {
        resolved = resolveParameter(parameter, collation, options);
      } catch (error: any) {
        throw new RequestError('Validation failed for parameter \'' + parameter.name + '\'. ' + error.message, 'EPARAM', { cause: error });
      }

      parameter.value = resolved.data.value;
      resolvedParameters.push(resolved);
    }

    this.resolvedParameters = resolvedParameters;
  }

  /**
   * Temporarily suspends the flow of data from the database. No more `row` events will be emitted until {@link resume} is called.
   * If this request is already in a paused state, calling {@link pause} has no effect.
   */
  pause() {
    if (this.paused) {
      return;
    }
    this.emit('pause');
    this.paused = true;
  }

  /**
   * Resumes the flow of data from the database.
   * If this request is not in a paused state, calling {@link resume} has no effect.
   */
  resume() {
    if (!this.paused) {
      return;
    }
    this.paused = false;
    this.emit('resume');
  }

  /**
   * Cancels a request while waiting for a server response.
   */
  cancel() {
    if (this.canceled) {
      return;
    }

    this.canceled = true;
    this.emit('cancel');
  }

  /**
   * Sets a timeout for this request.
   *
   * @param timeout
   *   The number of milliseconds before the request is considered failed,
   *   or `0` for no timeout. When no timeout is set for the request,
   *   the {@link ConnectionOptions.requestTimeout} of the {@link Connection} is used.
   */
  setTimeout(timeout?: number) {
    this.timeout = timeout;
  }
}

export default Request;
module.exports = Request;
