import BulkLoad from './bulk-load';
import Connection, { type ConnectionAuthentication, type ConnectionConfiguration, type ConnectionOptions, type VectorTypeSupport } from './connection';
import Request from './request';
import { type ExecutionOptions } from './execution-options';
import { name } from './library';

import { ConnectionError, InputError, RequestError } from './errors';

import { TYPES } from './data-type';
import { type VectorValue } from './data-types/vector';
import { ISOLATION_LEVEL } from './transaction';
import { versions as TDS_VERSION } from './tds-versions';

const library = { name: name };

export function connect(config: ConnectionConfiguration, connectListener?: (err?: Error) => void) {
  const connection = new Connection(config);
  connection.connect(connectListener);
  return connection;
}

export {
  BulkLoad,
  Connection,
  Request,
  library,
  ConnectionError,
  InputError,
  RequestError,
  TYPES,
  ISOLATION_LEVEL,
  TDS_VERSION
};

export type {
  ConnectionAuthentication,
  ConnectionConfiguration,
  ConnectionOptions,
  VectorTypeSupport,
  VectorValue,
  ExecutionOptions
};
